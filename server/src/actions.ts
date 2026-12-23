// A股量化选股 pipeline:
//   same-day Eastmoney fast news + web search recap
//   -> inference proposes next-day concept themes + tightly-related candidates
//   -> every candidate verified & scored from live Tencent quotes/K-lines and
//      Eastmoney financials (deterministic scoring, no invented numbers)
//   -> snapshot saved as one run row; a failed refresh keeps the last snapshot.

import {
  defineAction,
  refreshData,
  refreshStatus,
  refreshStatusSchema,
  z,
  type ActionsModule,
  type Ctx,
} from "@hatch/space-sdk";
import { desc, eq, lt } from "drizzle-orm";
import * as schema from "./schema";

const REFRESH_KEY = "pick";
const UA = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" };

// Pipeline stages with calibrated expected durations (measured runs land
// around 60-90s; model prediction is the long pole). cumEndPct is where the
// progress bar sits when the stage completes; the client interpolates
// within the current stage and derives the ETA from these weights, widening
// the estimate when a stage overruns instead of pretending it is on time.
const STAGES = [
  { id: "gather", label: "读快讯与盘面复盘", expectedSec: 12, cumEndPct: 16 },
  { id: "predict", label: "模型预测目标日概念主题", expectedSec: 38, cumEndPct: 66 },
  { id: "quotes", label: "行情校验候选股", expectedSec: 6, cumEndPct: 74 },
  { id: "enrich", label: "拉财报与K线逐只打分", expectedSec: 16, cumEndPct: 95 },
  { id: "save", label: "打分落库", expectedSec: 3, cumEndPct: 100 },
] as const;
type StageId = (typeof STAGES)[number]["id"] | "done";
const DEFAULT_EXPECTED_TOTAL_SEC = STAGES.reduce(
  (a, s) => a + s.expectedSec,
  0,
);

const progressSchema = z
  .object({
    stage: z.string(),
    detail: z.string(),
    subDone: z.number(),
    subTotal: z.number(),
    expectedTotalSec: z.number(),
    startedAt: z.string(),
    stageStartedAt: z.string(),
    stages: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        expectedSec: z.number(),
        cumEndPct: z.number(),
      }),
    ),
  })
  .nullable();

interface ProgressState {
  startedAt: string;
  expectedTotalSec: number;
  currentStage: StageId;
}

// Failure categories shown to the user, so a failed run says what kind of
// problem it was instead of a bare "没跑成":
//   network = connection dropped / timed out reaching a source
//   source  = a data source (news/quotes/financials) answered with an error
//             or no usable data
//   model   = the inference call failed / timed out / returned bad structure
//   code    = anything else (a bug on our side)
type FailureCategory = "network" | "source" | "model" | "code";
const CATEGORY_LABEL: Record<FailureCategory, string> = {
  network: "网络超时",
  source: "数据源接口问题",
  model: "模型接口问题",
  code: "程序内部错误",
};

class PipelineError extends Error {
  category: FailureCategory;
  constructor(category: FailureCategory, message: string) {
    super(message);
    this.category = category;
  }
}

function classifyError(stage: StageId, error: unknown): { category: FailureCategory; message: string } {
  if (error instanceof PipelineError) {
    return { category: error.category, message: error.message };
  }
  const raw = error instanceof Error ? error.message : String(error);
  const stageLabel =
    STAGES.find((x) => x.id === stage)?.label ?? "选股";
  if (/timeout|timed out|超时|abort/i.test(raw)) {
    return {
      category: stage === "predict" ? "model" : "network",
      message: `${stageLabel}超时（${stage === "predict" ? "模型" : "数据源"}长时间无响应）`,
    };
  }
  if (/fetch failed|network|ECONN|ENOTFOUND|socket|connection/i.test(raw)) {
    return { category: "network", message: `${stageLabel}时网络连接失败` };
  }
  if (stage === "predict") {
    return { category: "model", message: `模型预测失败：${raw.slice(0, 160)}` };
  }
  if (/接口|无数据|校验.*失败|未能生成/.test(raw)) {
    return { category: "source", message: raw.slice(0, 200) };
  }
  return { category: "code", message: `${stageLabel}出错：${raw.slice(0, 160)}` };
}

async function reportProgress(
  ctx: Ctx,
  state: ProgressState,
  stage: StageId,
  detail = "",
  subDone = 0,
  subTotal = 0,
): Promise<void> {
  state.currentStage = stage;
  const nowIso = new Date().toISOString();
  const db = ctx.db<typeof schema>();
  const row = {
    key: REFRESH_KEY,
    stage,
    detail,
    subDone,
    subTotal,
    expectedTotalSec: state.expectedTotalSec,
    startedAt: state.startedAt,
    stageStartedAt: nowIso,
    updatedAt: nowIso,
  };
  await db
    .insert(schema.runProgress)
    .values(row)
    .onConflictDoUpdate({ target: schema.runProgress.key, set: row });
}

// Sub-progress within a stage (enrich: candidates done) must not reset
// stageStartedAt, or the client's within-stage interpolation restarts.
async function reportSubProgress(
  ctx: Ctx,
  detail: string,
  subDone: number,
  subTotal: number,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db
    .update(schema.runProgress)
    .set({ detail, subDone, subTotal, updatedAt: new Date().toISOString() })
    .where(eq(schema.runProgress.key, REFRESH_KEY));
}

// Per-source deadlines. Without these, one hung upstream (Eastmoney/Tencent
// occasionally stall a connection) blocks the whole pipeline until the
// overall refresh timeout — the page just looks frozen on "选股中".
function deadline(parent: AbortSignal, ms: number): AbortSignal {
  const controller = new AbortController();
  if (parent.aborted) controller.abort(parent.reason);
  else
    parent.addEventListener("abort", () => controller.abort(parent.reason), {
      once: true,
    });
  setTimeout(() => controller.abort(new Error("source timeout")), ms);
  return controller.signal;
}

// For calls that take no AbortSignal (web_search): give up waiting after ms
// and let the pipeline continue without that source.
async function orNullAfter<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([p.catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Bounded-concurrency map: firing ~48 quote/financial requests at once gets
// throttled by the upstreams and makes the tail slower, not faster.
async function mapLimited<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      const item = items[index] as T;
      results[index] = await fn(item);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

// ---------- shared payload shapes (also the client contract) ----------

const num = z.number().nullable();
const themeSchema = z.object({
  name: z.string(),
  catalyst: z.string(),
  rotation: z.string(),
  falsification: z.string(),
  confidence: z.number(),
  catalystType: z.enum(["hard", "soft"]),
});
const candidateSchema = z.object({
  code: z.string(),
  name: z.string(),
  theme: z.string(),
  tightness: z.enum(["core", "related"]),
  rationale: z.string(),
  price: num,
  changePct: num,
  pe: num,
  pb: num,
  marketCapYi: num,
  turnoverPct: num,
  amountYi: num,
  volumeRatio: num,
  reportName: z.string().nullable(),
  roe: num,
  grossMargin: num,
  netMargin: num,
  revGrowth: num,
  profitGrowth: num,
  debtRatio: num,
  distFromHighPct: num,
  ret5dPct: num,
  scores: z.object({
    tightness: z.number(),
    valuation: z.number(),
    quality: z.number(),
    growth: z.number(),
    tape: z.number(),
    total: z.number(),
  }),
  flags: z.array(z.string()),
  entry: z.string(),
  noBuy: z.string(),
  invalidation: z.string(),
  tier: z.string(),
  shortlisted: z.boolean(),
});
const payloadSchema = z.object({
  dataDate: z.string(),
  targetDate: z.string(),
  generatedAt: z.string(),
  marketMood: z.string(),
  indices: z.array(
    z.object({ name: z.string(), price: num, changePct: num }),
  ),
  themes: z.array(themeSchema),
  candidates: z.array(candidateSchema),
  news: z.array(
    z.object({ time: z.string(), title: z.string(), summary: z.string() }),
  ),
  sources: z.array(z.object({ title: z.string(), url: z.string() })),
});
type Payload = z.infer<typeof payloadSchema>;
type Candidate = z.infer<typeof candidateSchema>;

// ---------- actions ----------

export const Actions = {
  getDashboard: defineAction({
    description:
      "Returns the latest stock-picking run (themes, scored candidates, news) plus run history and refresh status.",
    request: z.object({ runId: z.number().int().positive().optional() }),
    response: z.object({
      run: z
        .object({
          id: z.number(),
          createdAt: z.string(),
          payload: payloadSchema,
        })
        .nullable(),
      history: z.array(
        z.object({
          id: z.number(),
          dataDate: z.string(),
          targetDate: z.string(),
          createdAt: z.string(),
        }),
      ),
      status: refreshStatusSchema,
      // Server clock at response time. The client derives run elapsed from
      // serverNow - status.attemptedAt on every poll, so the elapsed display
      // keeps advancing even when the shell webview throttles page timers
      // (setInterval / visibility-gated polling can freeze in an iframe).
      serverNow: z.string(),
      progress: progressSchema,
      // Most recent failed run's stage/category/reason, kept even after a
      // later run succeeds (status.error is cleared on success).
      lastFailure: z
        .object({
          stageLabel: z.string(),
          category: z.string(),
          categoryLabel: z.string(),
          message: z.string(),
          at: z.string(),
        })
        .nullable(),
      // Whether the displayed (latest) run is behind the most recent
      // completed close — e.g. the post-close refresh failed and the page
      // is still showing yesterday's list. The client banners this so an
      // old list is never mistaken for the new target day's picks.
      freshness: z.object({
        stale: z.boolean(),
        effectiveDataDate: z.string().nullable(),
        expectedDataDate: z.string(),
        expectedTargetDate: z.string(),
      }),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.runs)
        .orderBy(desc(schema.runs.id))
        .limit(30);
      const chosen =
        (args.runId ? rows.find((r) => r.id === args.runId) : undefined) ??
        rows[0];
      let run: { id: number; createdAt: string; payload: Payload } | null =
        null;
      if (chosen) {
        const parsed = payloadSchema.safeParse(JSON.parse(chosen.payload));
        if (parsed.success) {
          run = {
            id: chosen.id,
            createdAt: chosen.createdAt.toISOString(),
            payload: {
              ...parsed.data,
              ...correctedDates(
                parsed.data.dataDate,
                parsed.data.targetDate,
                parsed.data.generatedAt,
              ),
            },
          };
        }
      }
      const status = await refreshStatus(ctx, REFRESH_KEY);
      // Live stage progress, only while a run is actually in flight and the
      // progress row belongs to that run (started near its attemptedAt);
      // a stale row from a previous run must not pose as current progress.
      let progress: z.infer<typeof progressSchema> = null;
      const rowsP = await db
        .select()
        .from(schema.runProgress)
        .where(eq(schema.runProgress.key, REFRESH_KEY))
        .limit(1);
      const progressRow = rowsP[0];
      const lastFailure =
        progressRow?.lastError && progressRow.lastErrorAt
          ? {
              stageLabel:
                STAGES.find((x) => x.id === progressRow.lastErrorStage)
                  ?.label ?? "选股",
              category: progressRow.lastErrorCategory ?? "code",
              categoryLabel:
                CATEGORY_LABEL[
                  (progressRow.lastErrorCategory as FailureCategory) ??
                    "code"
                ] ?? "程序内部错误",
              message: progressRow.lastError,
              at: progressRow.lastErrorAt,
            }
          : null;
      if (status.running) {
        const p = progressRow;
        const attemptedMs = status.attemptedAt
          ? Date.parse(status.attemptedAt)
          : null;
        if (
          p &&
          p.stage !== "done" &&
          (attemptedMs === null ||
            Math.abs(Date.parse(p.startedAt) - attemptedMs) < 15_000)
        ) {
          progress = {
            stage: p.stage,
            detail: p.detail,
            subDone: p.subDone,
            subTotal: p.subTotal,
            expectedTotalSec: p.expectedTotalSec,
            startedAt: p.startedAt,
            stageStartedAt: p.stageStartedAt,
            stages: STAGES.map((s) => ({ ...s })),
          };
        }
      }
      return {
        run,
        history: rows.map((r) => ({
          id: r.id,
          ...correctedDates(
            r.dataDate,
            r.targetDate,
            r.createdAt.toISOString(),
          ),
          createdAt: r.createdAt.toISOString(),
        })),
        status,
        serverNow: new Date().toISOString(),
        progress,
        lastFailure,
        // Only the latest run can be "stale"; a history run the user picked
        // on purpose is old by definition and gets no banner.
        freshness: freshnessOf(
          run?.payload ?? null,
          !!run && !!rows[0] && run.id === rows[0].id,
        ),
      };
    },
  }),

  runPick: defineAction({
    description:
      "Runs the full picking pipeline now: reads today's financial news, predicts next trading day's concept themes, scores tightly-related candidates on valuation/quality/growth/tape, and saves the snapshot.",
    request: z.object({}),
    response: z.object({ status: refreshStatusSchema }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      // One pipeline at a time: a second click (or the scheduled run landing
      // while a manual run is going) must not start a competing pipeline —
      // two concurrent runs double the inference/search load and both crawl.
      // The caller polls getDashboard and picks up the running run's result.
      const current = await refreshStatus(ctx, REFRESH_KEY);
      if (current.running) return { status: current };
      // Calibrate the ETA from the last completed run's measured duration
      // (clamped so one pathological run doesn't poison the estimate).
      let expectedTotalSec = DEFAULT_EXPECTED_TOTAL_SEC;
      const prevRows = await db
        .select()
        .from(schema.runProgress)
        .where(eq(schema.runProgress.key, REFRESH_KEY))
        .limit(1);
      const prev = prevRows[0];
      if (prev && prev.stage === "done") {
        const lastSec =
          (Date.parse(prev.updatedAt) - Date.parse(prev.startedAt)) / 1000;
        if (Number.isFinite(lastSec) && lastSec > 0) {
          expectedTotalSec = Math.round(
            Math.max(55, Math.min(120, lastSec)),
          );
        }
      }
      const progressState: ProgressState = {
        startedAt: new Date().toISOString(),
        expectedTotalSec,
        currentStage: "gather",
      };
      let status;
      try {
        status = await refreshData(ctx, REFRESH_KEY, {
        label: "选股结果",
        // Hard cap for the whole pipeline. Per-stage deadlines below keep a
        // normal run at ~1-2 min; this only bounds a pathological one so the
        // page never sits on "选股中" for ten minutes.
        timeoutMs: 240_000,
        fetch: async (signal) => {
          try {
            return await buildPayload(ctx, signal, progressState);
          } catch (first) {
            const elapsedSec =
              (Date.now() - Date.parse(progressState.startedAt)) / 1000;
            if (signal.aborted || elapsedSec > 100) throw first;
            await reportProgress(
              ctx,
              progressState,
              "gather",
              "上一轮中途失败，自动整轮重试一次",
            ).catch(() => undefined);
            return buildPayload(ctx, signal, progressState);
          }
        },
        save: async (payload) => {
          await db.insert(schema.runs).values({
            dataDate: payload.dataDate,
            targetDate: payload.targetDate,
            payload: JSON.stringify(payload),
          });
          const rows = await db
            .select({ id: schema.runs.id })
            .from(schema.runs)
            .orderBy(desc(schema.runs.id))
            .limit(31);
          const cutoff = rows[30];
          if (cutoff) {
            await db
              .delete(schema.runs)
              .where(lt(schema.runs.id, cutoff.id + 1));
          }
          await reportProgress(ctx, progressState, "done");
        },
        });
      } catch (error) {
        // refreshData already recorded the failure in refresh status and
        // kept the previous snapshot. Persist stage + category + reason so
        // the page can say exactly what failed (and it stays answerable
        // after a later run succeeds), then return the status instead of
        // throwing — a thrown long request looks like a network drop to
        // the page and used to surface as a generic "没跑成".
        const { category, message } = classifyError(
          progressState.currentStage,
          error,
        );
        const nowIso = new Date().toISOString();
        await db
          .insert(schema.runProgress)
          .values({
            key: REFRESH_KEY,
            stage: "failed",
            detail: message,
            expectedTotalSec,
            startedAt: progressState.startedAt,
            stageStartedAt: nowIso,
            updatedAt: nowIso,
            lastErrorStage: progressState.currentStage,
            lastError: message,
            lastErrorAt: nowIso,
            lastErrorCategory: category,
          })
          .onConflictDoUpdate({
            target: schema.runProgress.key,
            set: {
              stage: "failed",
              detail: message,
              updatedAt: nowIso,
              lastErrorStage: progressState.currentStage,
              lastError: message,
              lastErrorAt: nowIso,
              lastErrorCategory: category,
            },
          })
          .catch(() => undefined);
        status = await refreshStatus(ctx, REFRESH_KEY);
      }
      ctx.invalidateQueries();
      return { status };
    },
  }),
} satisfies ActionsModule;

// ---------- date helpers (Asia/Shanghai) ----------
//
// The run's dataDate is the trading day the market data actually belongs
// to, NOT the calendar day the pipeline happens to run on. A run at 00:05
// or before the open reads the previous close, so its target is that same
// calendar day; labeling it with the calendar date pushed the target one
// day too far (observed 2026-12-23: a 00:05 run on Dec 22 data was labeled
// target Dec 24). The quote timestamp is the ground truth; the clock
// heuristic only backs it up when quotes are unreachable.

interface ShanghaiParts {
  date: string; // YYYY-MM-DD
  minutes: number; // minutes since Shanghai midnight
  weekday: number; // 0 = Sunday
}

function shanghaiParts(at: Date = new Date()): ShanghaiParts {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    weekday: "short",
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const weekdayMap: Record<string, number> = {
    Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
  };
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: (Number(get("hour")) % 24) * 60 + Number(get("minute")),
    weekday: weekdayMap[get("weekday")] ?? 1,
  };
}

function shanghaiToday(): string {
  return shanghaiParts().date;
}

// Pure calendar arithmetic on the YYYY-MM-DD string (UTC-anchored so the
// server's own timezone can never shift the weekday).
function shiftWeekday(dateStr: string, dir: 1 | -1): string {
  const [y = 1970, m = 1, d = 1] = dateStr.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  do {
    date.setUTCDate(date.getUTCDate() + dir);
  } while (date.getUTCDay() === 0 || date.getUTCDay() === 6);
  return date.toISOString().slice(0, 10);
}

const nextWeekday = (dateStr: string) => shiftWeekday(dateStr, 1);
const prevWeekday = (dateStr: string) => shiftWeekday(dateStr, -1);

const OPEN_MINUTES = 9 * 60 + 30;
const CLOSE_MINUTES = 15 * 60;

// Most recent completed close as of now (weekday approximation; holidays
// still read as their weekday, which the UI hedges with 遇假期顺延).
function expectedDataDate(now: Date = new Date()): string {
  const { date, minutes, weekday } = shanghaiParts(now);
  if (weekday === 0 || weekday === 6) return prevWeekday(date);
  if (minutes >= CLOSE_MINUTES) return date;
  return prevWeekday(date);
}

// Resolve the trading day this run's data belongs to. quoteDate is the
// date inside the index quote timestamp; before the open a refreshed
// timestamp still carries the previous close, so clamp that case back.
function resolveDataDate(quoteDate: string | null, now: Date = new Date()): string {
  const { date: today, minutes } = shanghaiParts(now);
  if (quoteDate && quoteDate <= today) {
    if (quoteDate === today && minutes < OPEN_MINUTES) return prevWeekday(today);
    return quoteDate;
  }
  return expectedDataDate(now);
}

// Runs saved before the date fix labeled pre-open data with the calendar
// date; a run generated before the open on its claimed dataDate actually
// read the previous close. Correct the displayed dates for such rows so
// the header, history and stale banner all tell the same story (the stored
// row itself is left untouched).
function correctedDates(
  dataDate: string,
  targetDate: string,
  generatedAtIso: string,
): { dataDate: string; targetDate: string } {
  const gen = shanghaiParts(new Date(generatedAtIso));
  const mislabeled =
    gen.date < dataDate ||
    (gen.date === dataDate && gen.minutes < OPEN_MINUTES);
  if (!mislabeled) return { dataDate, targetDate };
  const effective = prevWeekday(dataDate);
  return { dataDate: effective, targetDate: nextWeekday(effective) };
}

function freshnessOf(payload: Payload | null, isLatest: boolean) {
  const expected = expectedDataDate();
  const base = {
    stale: false,
    effectiveDataDate: null as string | null,
    expectedDataDate: expected,
    expectedTargetDate: nextWeekday(expected),
  };
  if (!payload || !isLatest) return base;
  const effective = correctedDates(
    payload.dataDate,
    payload.targetDate,
    payload.generatedAt,
  ).dataDate;
  return { ...base, effectiveDataDate: effective, stale: effective < expected };
}

// ---------- data fetching ----------

interface NewsItem {
  time: string;
  title: string;
  summary: string;
}

// News from the data date onward: a pre-open / early-morning run needs the
// previous evening's post-close catalysts plus overnight news, not just
// items stamped with the calendar date.
async function fetchNews(
  signal: AbortSignal,
  sinceDate: string,
): Promise<NewsItem[]> {
  const url =
    "https://np-listapi.eastmoney.com/comm/web/getFastNewsList?client=web&biz=web_724&fastColumn=102&sortEnd=&pageSize=80&req_trace=1";
  const res = await fetch(url, { headers: UA, signal: deadline(signal, 15_000) });
  if (!res.ok) throw new Error(`快讯接口 ${res.status}`);
  const json = (await res.json()) as {
    data?: {
      fastNewsList?: Array<{
        showTime?: string;
        title?: string;
        summary?: string;
      }>;
    };
  };
  const prefixDate = sinceDate !== shanghaiToday();
  const seen = new Set<string>();
  const items: NewsItem[] = [];
  for (const n of json.data?.fastNewsList ?? []) {
    const title = (n.title ?? "").trim();
    const time = n.showTime ?? "";
    if (!title || seen.has(title)) continue;
    if (time.slice(0, 10) < sinceDate) continue;
    seen.add(title);
    items.push({
      time: prefixDate
        ? `${time.slice(5, 10)} ${time.slice(11, 16)}`
        : time.slice(11, 16),
      title,
      summary: (n.summary ?? "").replace(/^【[^】]*】/, "").slice(0, 160),
    });
  }
  return items;
}

function prefixOf(code: string): string {
  if (/^(6|9)/.test(code) && !code.startsWith("920")) return "sh";
  if (/^(4|8|920)/.test(code)) return "bj";
  return "sz";
}

interface Quote {
  name: string;
  price: number | null;
  changePct: number | null;
  high: number | null;
  low: number | null;
  amountYi: number | null;
  turnoverPct: number | null;
  pe: number | null;
  marketCapYi: number | null;
  pb: number | null;
  volumeRatio: number | null;
}

const fnum = (s: string | undefined): number | null => {
  if (s === undefined || s === "" || s === "-") return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
};

// Tencent quotes on two hosts, raced: qt.gtimg.cn intermittently accepts
// the connection and then never responds (observed 2026-12-22 night, >12s
// with 0 bytes), which used to stall the whole pipeline. web.sqt.gtimg.cn
// serves the identical payload; whichever answers first wins.
async function fetchQuoteText(
  query: string,
  signal: AbortSignal,
): Promise<string> {
  const hosts = ["https://qt.gtimg.cn", "https://web.sqt.gtimg.cn"];
  const attempts = hosts.map(async (host) => {
    const res = await fetch(`${host}/q=${query}`, {
      headers: UA,
      signal: deadline(signal, 12_000),
    });
    if (!res.ok) throw new Error(`行情接口 ${res.status}`);
    const text = new TextDecoder("gbk").decode(await res.arrayBuffer());
    if (!text.includes('="')) throw new Error("行情接口无数据");
    return text;
  });
  try {
    return await Promise.any(attempts);
  } catch {
    throw new Error("行情接口超时或无响应");
  }
}

async function fetchQuotes(
  codes: string[],
  signal: AbortSignal,
): Promise<Map<string, Quote>> {
  const q = codes.map((c) => prefixOf(c) + c).join(",");
  const text = await fetchQuoteText(q, signal);
  const map = new Map<string, Quote>();
  for (const line of text.split(";")) {
    const m = line.match(/v_(?:sh|sz|bj)(\d+)="([^"]*)"/);
    if (!m || !m[1] || !m[2]) continue;
    const p = m[2].split("~");
    map.set(m[1], {
      name: p[1] ?? "",
      price: fnum(p[3]),
      changePct: fnum(p[32]),
      high: fnum(p[33]),
      low: fnum(p[34]),
      amountYi: fnum(p[37]) !== null ? (fnum(p[37]) ?? 0) / 10000 : null,
      turnoverPct: fnum(p[38]),
      pe: fnum(p[39]),
      marketCapYi: fnum(p[45]),
      pb: fnum(p[46]),
      volumeRatio: fnum(p[49]),
    });
  }
  return map;
}

async function fetchIndexQuotes(signal: AbortSignal) {
  const defs: Array<[string, string]> = [
    ["sh000001", "上证指数"],
    ["sz399001", "深证成指"],
    ["sz399006", "创业板指"],
    ["sh000688", "科创50"],
  ];
  let text: string;
  try {
    text = await fetchQuoteText(defs.map((d) => d[0]).join(","), signal);
  } catch {
    // Index strip is decoration; never let it stall or fail the run.
    return {
      indices: defs.map((d) => ({ name: d[1], price: null, changePct: null })),
      quoteDate: null as string | null,
    };
  }
  // Field 30 is the quote timestamp (YYYYMMDDHHmmss) — the trading day the
  // data belongs to, which anchors dataDate/targetDate for the whole run.
  let quoteDate: string | null = null;
  const indices = defs.map(([sym, name]) => {
    const m = text.match(new RegExp(`v_${sym}="([^"]*)"`));
    const p = m?.[1]?.split("~") ?? [];
    const ts = p[30] ?? "";
    if (!quoteDate && /^\d{8}/.test(ts)) {
      quoteDate = `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}`;
    }
    return { name, price: fnum(p[3]), changePct: fnum(p[32]) };
  });
  return { indices, quoteDate };
}

interface Tape {
  distFromHighPct: number | null;
  ret5dPct: number | null;
  volExpansion: number | null;
}

async function fetchTape(code: string, signal: AbortSignal): Promise<Tape> {
  const sym = prefixOf(code) + code;
  for (let attempt = 0; attempt < 2; attempt++) {
  try {
    const res = await fetch(
      `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${sym},day,,,35,qfq`,
      { headers: UA, signal: deadline(signal, 8_000) },
    );
    if (!res.ok) throw new Error(`K线接口 ${res.status}`);
    const json = (await res.json()) as {
      data?: Record<string, { qfqday?: string[][]; day?: string[][] }>;
    };
    const rows = json.data?.[sym]?.qfqday ?? json.data?.[sym]?.day ?? [];
    if (rows.length < 6) return { distFromHighPct: null, ret5dPct: null, volExpansion: null };
    const closes = rows.map((r) => Number(r[2]));
    const highs = rows.map((r) => Number(r[3]));
    const vols = rows.map((r) => Number(r[5]));
    const last = closes[closes.length - 1] ?? 0;
    const hi = Math.max(...highs.slice(-30));
    const c5 = closes[closes.length - 6] ?? last;
    const prevVols = vols.slice(-21, -1).filter((v) => v > 0);
    const avgVol = prevVols.length
      ? prevVols.reduce((a, b) => a + b, 0) / prevVols.length
      : 0;
    const lastVol = vols[vols.length - 1] ?? 0;
    return {
      distFromHighPct: hi > 0 ? ((last - hi) / hi) * 100 : null,
      ret5dPct: c5 > 0 ? ((last - c5) / c5) * 100 : null,
      volExpansion: avgVol > 0 ? lastVol / avgVol : null,
    };
  } catch {
    if (attempt === 1 || signal.aborted)
      return { distFromHighPct: null, ret5dPct: null, volExpansion: null };
    await new Promise((r) => setTimeout(r, 800));
  }
  }
  return { distFromHighPct: null, ret5dPct: null, volExpansion: null };
}

interface Financials {
  reportName: string | null;
  roe: number | null;
  grossMargin: number | null;
  netMargin: number | null;
  revGrowth: number | null;
  profitGrowth: number | null;
  debtRatio: number | null;
  ocfPerShare: number | null;
}

async function fetchFinancials(
  code: string,
  signal: AbortSignal,
): Promise<Financials> {
  const empty: Financials = {
    reportName: null, roe: null, grossMargin: null, netMargin: null,
    revGrowth: null, profitGrowth: null, debtRatio: null, ocfPerShare: null,
  };
  const suffix = prefixOf(code) === "sh" ? "SH" : prefixOf(code) === "bj" ? "BJ" : "SZ";
  const filter = encodeURIComponent(`(SECUCODE="${code}.${suffix}")`);
  for (let attempt = 0; attempt < 2; attempt++) {
  try {
    const res = await fetch(
      `https://datacenter.eastmoney.com/securities/api/data/get?type=RPT_F10_FINANCE_MAINFINADATA&sty=APP_F10_MAINFINADATA&filter=${filter}&p=1&ps=1&sr=-1&st=REPORT_DATE&source=HSF10&client=PC`,
      { headers: UA, signal: deadline(signal, 8_000) },
    );
    if (!res.ok) throw new Error(`财报接口 ${res.status}`);
    const json = (await res.json()) as {
      result?: { data?: Array<Record<string, unknown>> };
    };
    const r = json.result?.data?.[0];
    if (!r) return empty;
    const g = (k: string): number | null =>
      typeof r[k] === "number" ? (r[k] as number) : null;
    return {
      reportName:
        typeof r["REPORT_DATE_NAME"] === "string"
          ? (r["REPORT_DATE_NAME"] as string)
          : null,
      roe: g("ROEJQ"),
      grossMargin: g("XSMLL"),
      netMargin: g("XSJLL"),
      revGrowth: g("TOTALOPERATEREVETZ"),
      profitGrowth: g("PARENTNETPROFITTZ"),
      debtRatio: g("ZCFZL"),
      ocfPerShare: g("MGJYXJJE"),
    };
  } catch {
    if (attempt === 1 || signal.aborted) return empty;
    await new Promise((r) => setTimeout(r, 800));
  }
  }
  return empty;
}

// ---------- scoring (fixed weights, comparable across days) ----------

const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, v));
const r1 = (v: number) => Math.round(v * 10) / 10;

function valuationScore(q: Quote): number {
  let s: number;
  const pe = q.pe;
  if (pe === null || pe <= 0) s = 3;
  else if (pe < 15) s = 13;
  else if (pe < 25) s = 11;
  else if (pe < 40) s = 9;
  else if (pe < 60) s = 6.5;
  else if (pe < 100) s = 4;
  else s = 2;
  if (q.pb !== null) {
    if (q.pb > 8) s -= 2;
    else if (q.pb > 5) s -= 1;
    else if (q.pb > 0 && q.pb < 1.5) s += 1;
  }
  if (q.marketCapYi !== null) {
    if (q.marketCapYi >= 50 && q.marketCapYi <= 800) s += 1;
    else if (q.marketCapYi > 3000) s -= 1.5;
    else if (q.marketCapYi < 30) s -= 2;
  }
  return clamp(s, 0, 15);
}

function qualityScore(f: Financials): number {
  let s = 0;
  const roe = f.roe;
  s += roe === null ? 2 : roe >= 20 ? 8 : roe >= 15 ? 7 : roe >= 10 ? 5.5 : roe >= 5 ? 4 : roe > 0 ? 2.5 : 0.5;
  const nm = f.netMargin;
  s += nm === null ? 1.5 : nm >= 20 ? 5 : nm >= 10 ? 4 : nm >= 5 ? 3 : nm > 0 ? 1.5 : 0;
  const dr = f.debtRatio;
  s += dr === null ? 2 : dr < 40 ? 4 : dr < 60 ? 3 : dr < 75 ? 1.5 : 0.5;
  s += f.ocfPerShare === null ? 1.5 : f.ocfPerShare > 0 ? 3 : 0.5;
  return clamp(s, 0, 20);
}

function growthScore(f: Financials): number {
  let s = 0;
  const rg = f.revGrowth;
  s += rg === null ? 1.5 : rg >= 30 ? 7 : rg >= 15 ? 5.5 : rg >= 5 ? 4 : rg >= 0 ? 2.5 : rg >= -10 ? 1 : 0;
  const pg = f.profitGrowth;
  s += pg === null ? 1.5 : pg >= 50 ? 8 : pg >= 25 ? 6.5 : pg >= 10 ? 5 : pg >= 0 ? 3 : pg >= -20 ? 1.5 : 0.5;
  if (rg !== null && pg !== null) {
    if (rg > 10 && pg > 10) s += 3;
    else if (rg > 0 && pg > 0) s += 1.5;
  }
  return clamp(s, 0, 20);
}

function limitPct(code: string): number {
  if (/^(300|301|688)/.test(code)) return 20;
  if (/^(4|8|920)/.test(code)) return 30;
  return 10;
}

function tapeScore(code: string, q: Quote, t: Tape): number {
  let s = 0;
  const chg = q.changePct ?? 0;
  const lim = limitPct(code);
  if (chg >= lim - 0.3) s += 1.5; // limit-up: crowded, may be unbuyable
  else if (chg >= 2 && chg <= 7) s += 5;
  else if (chg >= 0 && chg < 2) s += 4;
  else if (chg > 7) s += 3;
  else if (chg > -3) s += 2.5;
  else s += 1;
  const ve = t.volExpansion;
  s += ve === null ? 2.5 : ve >= 1.2 && ve <= 2.5 ? 5 : ve >= 0.8 && ve < 1.2 ? 3.5 : ve > 2.5 && ve <= 4 ? 3 : ve > 4 ? 1.5 : 2;
  const to = q.turnoverPct;
  s += to === null ? 2 : to >= 2 && to <= 10 ? 4 : (to >= 1 && to < 2) || (to > 10 && to <= 15) ? 2.5 : to > 15 ? 1 : 1.5;
  const d = t.distFromHighPct;
  s += d === null ? 2 : d <= -3 && d >= -15 ? 3.5 : d > -3 ? 2 : d >= -30 ? 2.5 : 1.5;
  const r5 = t.ret5dPct;
  s += r5 === null ? 1.5 : r5 >= 0 && r5 <= 10 ? 2.5 : r5 > 10 && r5 <= 20 ? 1.5 : r5 > 20 ? 0 : r5 >= -10 ? 2 : 1;
  return clamp(s, 0, 20);
}

// ---------- pipeline ----------

const proposalSchema = z.object({
  marketMood: z.string().describe("一句话概括数据日期盘面情绪与资金方向"),
  themes: z
    .array(
      z.object({
        name: z.string().describe("概念主题名，如 机器人/低空经济"),
        catalyst: z.string().describe("催化事件一句话，注明是盘后还是盘中消息"),
        rotation: z.string().describe("机构在目标交易日为何可能轮动到这个主题，一句话"),
        falsification: z.string().describe("什么情况说明这个判断错了，一句话"),
        confidence: z
          .number()
          .transform((v) =>
            Math.max(0, Math.min(100, Math.round(v <= 1 ? v * 100 : v))),
          ),
        catalystType: z
          .enum(["hard", "soft"])
          .catch("soft")
          .describe("hard=政策文件/订单/业绩等硬催化，soft=会议表态/研报/热度"),
        candidates: z
          .array(
            z.object({
              code: z.string().describe("6位A股代码"),
              name: z.string(),
              tightness: z
                .enum(["core", "related"])
                .catch("related")
                .describe("core=主营直接相关，related=有真实子公司/订单/产能"),
              rationale: z.string().describe("相关性依据一句话"),
            }),
          )
          .min(2)
          .max(8),
      }),
    )
    .min(2)
    .max(5),
});

// One automatic retry for the model call: a transient inference timeout or
// malformed structured output shouldn't cost the whole run (and the user a
// manual re-click). The retry is announced in the progress detail.
async function predictWithRetry(
  ctx: Ctx,
  signal: AbortSignal,
  progress: ProgressState,
  promptParts: string[],
) {
  const prompt = promptParts.join("\n");
  // 95s per attempt: two attempts plus gather/enrich stay inside the 240s
  // whole-run cap, so a slow first model call still leaves room to retry
  // instead of dying at the cap (the 2026-12-23 15:35 failure mode).
  try {
    return await ctx.inference.complete(prompt, {
      schema: proposalSchema,
      timeout_secs: 95,
    });
  } catch (first) {
    if (signal.aborted) throw first;
    await reportProgress(
      ctx,
      progress,
      "predict",
      "模型第一次没返回可用结果，自动重试一次",
    ).catch(() => undefined);
    return ctx.inference.complete(prompt, {
      schema: proposalSchema,
      timeout_secs: 95,
    });
  }
}

async function buildPayload(
  ctx: Ctx,
  signal: AbortSignal,
  progress: ProgressState,
): Promise<Payload> {
  const today = shanghaiToday();
  await reportProgress(ctx, progress, "gather");
  // Index quotes first: their timestamp fixes the trading day this run's
  // data belongs to (previous close for pre-open/early-morning runs), and
  // every other source keys off that date instead of the calendar date.
  const { indices, quoteDate } = await fetchIndexQuotes(signal);
  const dataDate = resolveDataDate(quoteDate);
  const targetDate = nextWeekday(dataDate);
  const [news, searchA, searchB] = await Promise.all([
    // A stalled news endpoint degrades to search-only instead of failing
    // (or hanging) the whole run.
    fetchNews(signal, dataDate)
      .catch(async () => {
        await new Promise((r) => setTimeout(r, 1500));
        return fetchNews(signal, dataDate);
      })
      .catch(() => [] as NewsItem[]),
    orNullAfter(
      ctx.tool.web_search(`A股 ${dataDate} 收盘 概念板块 涨停 资金流向 复盘`, {
        language_code: "zh",
      }),
      30_000,
    ),
    orNullAfter(
      ctx.tool.web_search(`财经新闻 ${today} 政策 产业 利好 A股 概念`, {
        language_code: "zh",
      }),
      30_000,
    ),
  ]);
  let searchFallback = searchA ?? searchB;
  if (!searchFallback && !signal.aborted) {
    searchFallback = await orNullAfter(
      ctx.tool.web_search(`A股 ${dataDate} 收盘 复盘 概念板块`, {
        language_code: "zh",
      }),
      25_000,
    );
  }
  if (signal.aborted)
    throw new PipelineError("network", "读快讯与盘面复盘超时（数据源长时间无响应）");
  if (news.length === 0 && !searchA && !searchB && !searchFallback) {
    throw new PipelineError(
      "source",
      "东方财富快讯和盘面搜索都没拿到数据（数据源接口问题）",
    );
  }

  const snippets: string[] = [];
  const sources: Array<{ title: string; url: string }> = [];
  for (const s of [searchA, searchB, searchA || searchB ? null : searchFallback]) {
    const results =
      (s?.content as
        | { results?: Array<{ title: string; url: string | null; snippet: string | null }> }
        | null
        | undefined)?.results ?? [];
    for (const r of results) {
      if (r.snippet) snippets.push(`【${r.title}】${r.snippet.slice(0, 900)}`);
      if (r.url && sources.length < 6) sources.push({ title: r.title, url: r.url });
    }
  }
  const newsText = news
    .slice(0, 50)
    .map((n) => `${n.time} ${n.title} ${n.summary}`)
    .join("\n");

  await reportProgress(
    ctx,
    progress,
    "predict",
    `已读快讯 ${news.length} 条，模型分析中（这步最耗时）`,
  );
  const proposal = await predictWithRetry(ctx, signal, progress, [
      `现在是 ${today}（Asia/Shanghai）。本轮盘面数据日期是 ${dataDate}${dataDate === today ? "（今日盘面）" : "（最近一个交易日收盘）"}，目标交易日是 ${targetDate}。请基于下面的财经快讯和 ${dataDate} 盘面复盘，预测目标交易日 ${targetDate} 机构资金最可能炒作的 3-5 个A股概念主题，并为每个主题挑 3-6 只紧密相关的候选股。`,
      `要求：`,
      `- ${dataDate} 15:00 之后（盘后）及此后到现在的消息权重最高，因为还没被定价；${dataDate} 盘中已经全板块涨停的主题在目标交易日更可能是兑现风险，除非有新的盘后催化，否则降级或不选。`,
      `- 硬催化（政策文件带资金、签约订单、业绩预增、涨价/扩产带数字）优先于软消息（会议表态、研报、社交热度）。`,
      `- 候选股只选主营直接相关（core）或有真实子公司/订单/产能（related）的，禁止仅靠名字沾边或参股蹭概念的边缘股；优先主板、流动性好的中盘股；禁止 ST 股、停牌股。`,
      `- 代码必须是真实存在的6位A股代码，名字与代码必须对应，不确定的不要写。`,
      ``,
      `## 财经快讯（${dataDate} 起，时间 标题 摘要）`,
      newsText || "（快讯为空）",
      ``,
      `## 盘面复盘与资金流向（搜索摘要）`,
      snippets.join("\n\n").slice(0, 6000) || "（无）",
  ]);

  // Dedupe candidates across themes, keep the tighter grade.
  const byCode = new Map<
    string,
    { theme: string; tightness: "core" | "related"; rationale: string }
  >();
  for (const theme of proposal.themes) {
    for (const c of theme.candidates) {
      const code = c.code.replace(/\D/g, "");
      if (!/^\d{6}$/.test(code)) continue;
      const prev = byCode.get(code);
      if (!prev || (prev.tightness === "related" && c.tightness === "core")) {
        byCode.set(code, {
          theme: theme.name,
          tightness: c.tightness,
          rationale: c.rationale,
        });
      }
    }
  }
  const codes = [...byCode.keys()].slice(0, 24);
  if (codes.length === 0)
    throw new PipelineError("model", "模型没给出有效的6位股票代码");

  await reportProgress(
    ctx,
    progress,
    "quotes",
    `${proposal.themes.length} 个主题 · ${codes.length} 只候选待校验`,
  );
  let quotes: Map<string, Quote>;
  try {
    quotes = await fetchQuotes(codes, signal);
  } catch {
    // Tencent quote hosts stall intermittently; one retry after a breath.
    if (signal.aborted) throw new PipelineError("network", "行情校验超时（腾讯行情无响应）");
    await new Promise((r) => setTimeout(r, 2000));
    quotes = await fetchQuotes(codes, signal).catch(() => {
      throw new PipelineError(
        "source",
        "腾讯行情接口两次都没响应（数据源接口问题）",
      );
    });
  }
  const valid = codes.filter((code) => {
    const q = quotes.get(code);
    return q && q.price !== null && q.price > 0 && !/ST/i.test(q.name);
  });
  if (valid.length === 0)
    throw new PipelineError("source", "候选股行情校验全部失败（腾讯行情无有效报价）");

  await reportProgress(
    ctx,
    progress,
    "enrich",
    `0/${valid.length} 只`,
    0,
    valid.length,
  );
  let enrichedDone = 0;
  const enriched = await mapLimited(valid, 6, async (code) => {
    if (signal.aborted)
      throw new PipelineError("network", "拉财报与K线超时（数据源长时间无响应）");
    const [fin, tape] = await Promise.all([
      fetchFinancials(code, signal),
      fetchTape(code, signal),
    ]);
    enrichedDone += 1;
    await reportSubProgress(
      ctx,
      `${enrichedDone}/${valid.length} 只`,
      enrichedDone,
      valid.length,
    ).catch(() => undefined);
    return { code, fin, tape };
  });
  await reportProgress(ctx, progress, "save", `${valid.length} 只打分完成`);

  const candidates: Candidate[] = enriched.map(({ code, fin, tape }) => {
    const q = quotes.get(code) as Quote;
    const meta = byCode.get(code) as {
      theme: string;
      tightness: "core" | "related";
      rationale: string;
    };
    const tightness = meta.tightness === "core" ? 25 : 16;
    const valuation = r1(valuationScore(q));
    const quality = r1(qualityScore(fin));
    const growth = r1(growthScore(fin));
    const tapeS = r1(tapeScore(code, q, tape));
    const total = r1(tightness + valuation + quality + growth + tapeS);
    const lim = limitPct(code);
    const chg = q.changePct ?? 0;
    const limitUp = chg >= lim - 0.3;

    const targetLabel = targetDate === today ? "今日" : "明日";
    const flags: string[] = [];
    if (limitUp)
      flags.push(
        `${dataDate === today ? "今日" : "上一交易日"}涨停，${targetLabel}可能买不进/高开兑现`,
      );
    if (q.pe === null || q.pe <= 0) flags.push("PE为负或无盈利，估值无锚");
    else if (q.pe > 80) flags.push(`PE ${r1(q.pe)} 倍偏高`);
    if ((q.turnoverPct ?? 0) > 15) flags.push("换手过高，筹码松动");
    if ((tape.ret5dPct ?? 0) > 20) flags.push("近5日涨幅过大，拥挤");
    if ((q.marketCapYi ?? 0) > 3000) flags.push("市值过大，弹性有限");
    if ((q.marketCapYi ?? 999) < 30) flags.push("市值过小，易被操纵");
    if ((fin.profitGrowth ?? 0) < 0) flags.push("最新报告期净利润同比下滑");
    if ((q.amountYi ?? 0) < 1) flags.push("成交额不足1亿，流动性弱");

    const entry = limitUp
      ? `${targetLabel}只看集合竞价：高开≤3%且量能跟上才考虑，秒板/一字板不追`
      : `${targetLabel}高开≤3%且站稳分时均线（VWAP）上方再考虑；回踩${dataDate === today ? "今日" : "上一交易日"}收盘价附近不破可低吸`;
    const noBuy = `高开>${lim === 10 ? 5 : 8}%、主题龙头大幅低开或跌停、板块成交额明显萎缩时不买`;
    const invalidation = `跌破${dataDate === today ? "今日" : "上一交易日"}低点${q.low !== null ? ` ${q.low}` : ""}，或主题催化被证伪/龙头走弱，即失效离场（T+1，次日处理）`;
    const tier =
      total >= 75
        ? "重点盯 · 单票≤2成"
        : total >= 65
          ? "观察 · 单票≤1成"
          : "备选 · 小仓位试错";

    return {
      code,
      name: q.name,
      theme: meta.theme,
      tightness: meta.tightness,
      rationale: meta.rationale,
      price: q.price,
      changePct: q.changePct,
      pe: q.pe !== null && q.pe > 0 ? r1(q.pe) : q.pe,
      pb: q.pb !== null ? r1(q.pb) : null,
      marketCapYi: q.marketCapYi !== null ? Math.round(q.marketCapYi) : null,
      turnoverPct: q.turnoverPct,
      amountYi: q.amountYi !== null ? r1(q.amountYi) : null,
      volumeRatio: q.volumeRatio,
      reportName: fin.reportName,
      roe: fin.roe !== null ? r1(fin.roe) : null,
      grossMargin: fin.grossMargin !== null ? r1(fin.grossMargin) : null,
      netMargin: fin.netMargin !== null ? r1(fin.netMargin) : null,
      revGrowth: fin.revGrowth !== null ? r1(fin.revGrowth) : null,
      profitGrowth: fin.profitGrowth !== null ? r1(fin.profitGrowth) : null,
      debtRatio: fin.debtRatio !== null ? r1(fin.debtRatio) : null,
      distFromHighPct:
        tape.distFromHighPct !== null ? r1(tape.distFromHighPct) : null,
      ret5dPct: tape.ret5dPct !== null ? r1(tape.ret5dPct) : null,
      scores: { tightness, valuation, quality, growth, tape: tapeS, total },
      flags,
      entry,
      noBuy,
      invalidation,
      tier,
      shortlisted: false,
    };
  });

  candidates.sort((a, b) => b.scores.total - a.scores.total);
  candidates.slice(0, 5).forEach((c) => {
    c.shortlisted = true;
  });

  const themes = [...proposal.themes]
    .sort((a, b) => b.confidence - a.confidence)
    .map(({ candidates: _c, ...t }) => t);

  return {
    dataDate,
    targetDate,
    generatedAt: new Date().toISOString(),
    marketMood: proposal.marketMood,
    indices,
    themes,
    candidates,
    news: news.slice(0, 30),
    sources,
  };
}
