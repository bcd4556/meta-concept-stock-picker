import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import { GithubPanel } from "./GithubPanel";

type Dashboard = ApiResponse<typeof api, "getDashboard">;
type Payload = NonNullable<Dashboard["run"]>["payload"];
type Candidate = Payload["candidates"][number];

const fmt = (v: number | null, digits = 2) =>
  v === null ? "—" : v.toFixed(digits);
const pct = (v: number | null) =>
  v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
const colorOf = (v: number | null) =>
  v === null || v === 0
    ? "text-[var(--dim)]"
    : v > 0
      ? "text-[var(--up)]"
      : "text-[var(--down)]";

function ScoreBar({ label, value, max }: { label: string; value: number; max: number }) {
  const ratio = Math.max(0, Math.min(1, value / max));
  const tone = ratio >= 0.75 ? "var(--up)" : ratio >= 0.5 ? "var(--gold)" : "var(--dim)";
  return (
    <div className="flex items-center gap-2">
      <span className="w-14 shrink-0 text-xs text-[var(--dim)]">{label}</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface2)]">
        <div
          className="h-full rounded-full"
          style={{ width: `${ratio * 100}%`, background: tone }}
        />
      </div>
      <span className="num w-12 shrink-0 text-right text-xs text-[var(--text)]">
        {value}/{max}
      </span>
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg bg-[var(--surface2)] px-2.5 py-2">
      <div className="text-[11px] text-[var(--dim)]">{label}</div>
      <div className={`num text-sm font-medium ${tone ?? "text-[var(--text)]"}`}>{value}</div>
    </div>
  );
}

function CandidateCard({ c, rank }: { c: Candidate; rank: number }) {
  const [open, setOpen] = useState(rank <= 2);
  return (
    <article className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="num text-sm text-[var(--dim)]">#{rank}</span>
            <h3 className="text-lg font-semibold text-[var(--text)]">{c.name}</h3>
            <span className="num text-xs text-[var(--dim)]">{c.code}</span>
            {c.shortlisted && (
              <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-[11px] font-medium text-[var(--on-accent)]">
                精选
              </span>
            )}
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                c.tightness === "core"
                  ? "bg-[var(--up)]/15 text-[var(--up)]"
                  : "bg-[var(--gold)]/15 text-[var(--gold)]"
              }`}
            >
              {c.tightness === "core" ? "核心相关" : "真实相关"}
            </span>
          </div>
          <p className="mt-1 text-sm text-[var(--dim)]">
            <span className="text-[var(--text)]">{c.theme}</span> · {c.rationale}
          </p>
          <p className="num mt-1.5 text-sm">
            <span className="text-[var(--text)]">{fmt(c.price)}</span>{" "}
            <span className={colorOf(c.changePct)}>{pct(c.changePct)}</span>
            <span className="text-[var(--dim)]">
              {" "}· PE {c.pe !== null && c.pe > 0 ? fmt(c.pe, 1) : "—"} · 市值{" "}
              {c.marketCapYi === null ? "—" : `${c.marketCapYi}亿`} · 换手 {fmt(c.turnoverPct)}%
            </span>
          </p>
        </div>
        <div className="shrink-0 text-right">
          <div className="num text-3xl font-bold leading-none text-[var(--gold)]">
            {c.scores.total}
          </div>
          <div className="mt-1 text-[11px] text-[var(--dim)]">总分 / 100</div>
          <div className="mt-1 text-[11px] font-medium text-[var(--text)]">{c.tier}</div>
        </div>
      </div>

      <div className="mt-3 space-y-1.5">
        <ScoreBar label="相关性" value={c.scores.tightness} max={25} />
        <ScoreBar label="估值" value={c.scores.valuation} max={15} />
        <ScoreBar label="盈利质量" value={c.scores.quality} max={20} />
        <ScoreBar label="成长性" value={c.scores.growth} max={20} />
        <ScoreBar label="交易盘面" value={c.scores.tape} max={20} />
      </div>

      {c.flags.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {c.flags.map((f) => (
            <span
              key={f}
              className="rounded-md bg-[var(--up)]/10 px-2 py-1 text-[11px] text-[var(--up)]"
            >
              ⚠ {f}
            </span>
          ))}
        </div>
      )}

      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="mt-3 w-full rounded-lg bg-[var(--surface2)] px-3 py-2 text-sm font-medium text-[var(--text)]"
      >
        {open ? "收起指标与操作条件" : "看指标与操作条件"}
      </button>

      {open && (
        <div className="mt-3">
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            <Metric label="PE(TTM)" value={c.pe !== null && c.pe > 0 ? fmt(c.pe, 1) : "亏损/无"} />
            <Metric label="PB" value={fmt(c.pb)} />
            <Metric label="成交额" value={c.amountYi === null ? "—" : `${c.amountYi}亿`} />
            <Metric label="量比" value={fmt(c.volumeRatio)} />
            <Metric label={`ROE${c.reportName ? `·${c.reportName}` : ""}`} value={c.roe === null ? "—" : `${c.roe}%`} />
            <Metric label="毛利率" value={c.grossMargin === null ? "—" : `${c.grossMargin}%`} />
            <Metric label="净利率" value={c.netMargin === null ? "—" : `${c.netMargin}%`} />
            <Metric label="资产负债率" value={c.debtRatio === null ? "—" : `${c.debtRatio}%`} />
            <Metric label="营收增速" value={pct(c.revGrowth)} tone={colorOf(c.revGrowth)} />
            <Metric label="净利增速" value={pct(c.profitGrowth)} tone={colorOf(c.profitGrowth)} />
            <Metric label="距30日高点" value={pct(c.distFromHighPct)} tone={colorOf(c.distFromHighPct)} />
            <Metric label="近5日涨幅" value={pct(c.ret5dPct)} tone={colorOf(c.ret5dPct)} />
          </div>
          <dl className="mt-3 space-y-2 text-sm leading-relaxed">
            <div>
              <dt className="font-medium text-[var(--down)]">买入条件</dt>
              <dd className="text-[var(--text)]">{c.entry}</dd>
            </div>
            <div>
              <dt className="font-medium text-[var(--up)]">不买条件</dt>
              <dd className="text-[var(--text)]">{c.noBuy}</dd>
            </div>
            <div>
              <dt className="font-medium text-[var(--gold)]">失效信号</dt>
              <dd className="text-[var(--text)]">{c.invalidation}</dd>
            </div>
          </dl>
        </div>
      )}
    </article>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [runId, setRunId] = useState<number | undefined>(undefined);
  const [themeFilter, setThemeFilter] = useState<string>("全部");
  const [onlyShortlist, setOnlyShortlist] = useState(false);
  const [showNews, setShowNews] = useState(false);
  const [view, setView] = useState<"dashboard" | "github">("dashboard");

  const [runNotice, setRunNotice] = useState<string | null>(null);
  const [localStartedAt, setLocalStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const refresh = useMutation({
    mutationFn: () => api.runPick({}),
    onSuccess: () => setRunNotice(null),
    // A dropped long request does NOT mean the run failed — the server
    // pipeline usually keeps going and the poll picks up its result (or
    // its recorded failure reason). Only say we're confirming; the
    // specific failure (stage + category) comes from the server status.
    onError: () =>
      setRunNotice("和页面的连接中断了，正在确认选股结果（服务端可能还在跑）…"),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
  });
  const dash = useQuery({
    queryKey: ["dashboard", runId ?? null],
    queryFn: () => api.getDashboard(runId ? { runId } : {}),
    // While a run is going (this tab's click, a reopened page, or the
    // scheduled run), poll so the fresh result swaps in on its own and the
    // button unlocks even if the original request connection dropped.
    // refetchIntervalInBackground is load-bearing: inside the shell iframe
    // document.visibilityState can report "hidden" while the user is looking
    // at the page, and TanStack then skips interval refetches entirely —
    // the poll heartbeat dies and the elapsed display freezes at 0:00.
    refetchInterval: (query) =>
      refresh.isPending || query.state.data?.status.running ? 2000 : false,
    refetchIntervalInBackground: true,
  });

  const serverRunning = dash.data?.status.running ?? false;
  const running = refresh.isPending || serverRunning;
  const attemptedAt = dash.data?.status.attemptedAt;
  const attemptedMs =
    serverRunning && attemptedAt ? Date.parse(attemptedAt) : null;
  // Anchor on the earliest known start so switching from the local click
  // time to the server's attemptedAt never resets the display to 0. Ignore
  // a server anchor implausibly in the future (clock skew) — the local
  // click anchor still drives the clock then.
  const anchors = [
    localStartedAt,
    attemptedMs !== null && attemptedMs <= now + 5000 ? attemptedMs : null,
  ].filter((v): v is number => v !== null && Number.isFinite(v));
  const startedAt = anchors.length > 0 ? Math.min(...anchors) : null;
  // Two independent heartbeats advance the clock: the local interval timer
  // (below) and each poll response, whose serverNow - attemptedAt is the
  // true elapsed even if page timers are throttled in the webview.
  const effectiveNow = Math.max(now, dash.dataUpdatedAt || 0);
  const localElapsed =
    running && startedAt
      ? Math.max(0, Math.floor((effectiveNow - startedAt) / 1000))
      : 0;
  const serverElapsed =
    running && attemptedMs !== null && dash.data?.serverNow
      ? Math.max(
          0,
          Math.floor((Date.parse(dash.data.serverNow) - attemptedMs) / 1000),
        )
      : 0;
  // Monotonic within a run: whichever heartbeat fires, the number only
  // moves forward, never back to 0 mid-run.
  const shownElapsedRef = useRef(0);
  if (!running) shownElapsedRef.current = 0;
  const elapsedSec = running
    ? Math.max(localElapsed, serverElapsed, shownElapsedRef.current)
    : 0;
  shownElapsedRef.current = elapsedSec;
  const elapsedText = `${Math.floor(elapsedSec / 60)}分${String(elapsedSec % 60).padStart(2, "0")}秒`;

  // Real stage progress from the server pipeline (gather → predict → quotes
  // → enrich → save), interpolated within the current stage so the bar and
  // ETA move every second instead of jumping only at stage boundaries.
  const progress = dash.data?.progress ?? null;
  const stageIdx = progress
    ? progress.stages.findIndex((s) => s.id === progress.stage)
    : -1;
  const stage = stageIdx >= 0 ? progress?.stages[stageIdx] : undefined;
  const expectedTotalSec = progress?.expectedTotalSec ?? 75;
  let progressPct = 0;
  let etaSec = Math.max(5, expectedTotalSec - elapsedSec);
  if (progress && stage) {
    const prevCum =
      stageIdx === 0 ? 0 : (progress.stages[stageIdx - 1]?.cumEndPct ?? 0);
    const span = stage.cumEndPct - prevCum;
    const stageElapsed = Math.max(
      0,
      elapsedSec -
        (Date.parse(progress.stageStartedAt) -
          Date.parse(progress.startedAt)) /
          1000,
    );
    // Within-stage fraction: linear to 92% at the stage's expected duration,
    // then a slow creep — the bar never claims a stage is done before the
    // server says so, and never sits perfectly still during an overrun.
    let frac =
      stageElapsed <= stage.expectedSec
        ? 0.92 * (stageElapsed / stage.expectedSec)
        : 0.92 +
          0.07 * (1 - Math.exp(-(stageElapsed - stage.expectedSec) / 30));
    if (progress.subTotal > 0) {
      frac = Math.max(frac, Math.min(0.98, progress.subDone / progress.subTotal));
    }
    progressPct = Math.min(99, prevCum + span * frac);
    const laterSec = progress.stages
      .slice(stageIdx + 1)
      .reduce((a, s) => a + s.expectedSec, 0);
    // Stage remaining: expected share left, but if the stage is already
    // overrunning, widen the estimate the longer it drags (a slow source
    // shouldn't keep promising "5 seconds" for a minute).
    const stageRemaining =
      stageElapsed <= stage.expectedSec
        ? stage.expectedSec * (1 - frac)
        : Math.min(
            60,
            stage.expectedSec * 0.2 + (stageElapsed - stage.expectedSec) * 0.4,
          );
    etaSec = (stageRemaining + laterSec) * (expectedTotalSec / 75);
    if (elapsedSec > expectedTotalSec) {
      etaSec = Math.max(
        etaSec,
        Math.min(60, 15 + (elapsedSec - expectedTotalSec) * 0.3),
      );
    }
  } else if (running) {
    // No server progress yet (first poll after click): time-based estimate
    // against the calibrated total, capped so it never claims near-done.
    progressPct = Math.min(92, (elapsedSec / expectedTotalSec) * 100);
  }
  // Hard cap: the pipeline aborts at 240s, so the ETA never promises beyond it.
  etaSec = Math.max(5, Math.min(etaSec, Math.max(5, 240 - elapsedSec)));
  const etaRounded = Math.max(5, Math.round(etaSec / 5) * 5);
  const etaText =
    etaRounded >= 60
      ? `约 ${Math.floor(etaRounded / 60)} 分 ${String(etaRounded % 60).padStart(2, "0")} 秒`
      : `约 ${etaRounded} 秒`;
  // Bar only moves forward within a run.
  const shownPctRef = useRef(0);
  if (!running) shownPctRef.current = 0;
  const shownPct = running
    ? Math.max(progressPct, shownPctRef.current)
    : progressPct;
  shownPctRef.current = shownPct;

  useEffect(() => {
    if (!running) return;
    const tick = () => setNow(Date.now());
    tick();
    const t = setInterval(tick, 500);
    // Webviews throttle/suspend timers in iframes they consider hidden;
    // wake the clock on every visibility/focus transition too, so returning
    // to the page immediately shows the true elapsed instead of a frozen 0.
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    window.addEventListener("pageshow", tick);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
      window.removeEventListener("pageshow", tick);
    };
  }, [running]);

  // Drop the click anchor once the run ends; otherwise the next scheduled
  // run (no click) would anchor on this stale time and show a huge elapsed.
  useEffect(() => {
    if (!running && localStartedAt !== null) setLocalStartedAt(null);
  }, [running, localStartedAt]);

  // Specific failure from the server: which stage, which category
  // (网络超时 / 数据源接口 / 模型接口 / 程序内部错误), and the reason.
  // Only shown when the latest attempt actually failed (status.error);
  // lastFailure alone may be an older failure a later run already fixed.
  const lf = dash.data?.lastFailure;
  const statusError =
    !running && dash.data?.status.error
      ? lf
        ? `上次选股在「${lf.stageLabel}」失败（${lf.categoryLabel}）：${lf.message}。已保留上一份结果，再点「重新选股」重试即可`
        : `上次选股没跑成：${dash.data.status.error.replace(/^Couldn't refresh [^:]+:\s*/, "").replace(/\. The data shown is from the last successful refresh\.?$/, "")}。已保留上一份结果，再点「重新选股」重试即可`
      : null;
  // The connection-drop notice is only meaningful while we don't yet know
  // the outcome; once the server reports success (no error, not running)
  // it must not linger as a false failure.
  const notice =
    statusError ??
    (running || dash.data?.status.error ? runNotice : null);

  const payload = dash.data?.run?.payload;
  const freshness = dash.data?.freshness;
  const candidates = useMemo(() => {
    if (!payload) return [];
    return payload.candidates.filter(
      (c) =>
        (themeFilter === "全部" || c.theme === themeFilter) &&
        (!onlyShortlist || c.shortlisted),
    );
  }, [payload, themeFilter, onlyShortlist]);

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto max-w-3xl px-4 pb-10">
        <nav aria-label="视图切换" className="flex gap-2 pt-4">
          <button
            type="button"
            aria-pressed={view === "dashboard"}
            onClick={() => setView("dashboard")}
            className={`flex-1 rounded-lg px-4 py-2 text-sm font-semibold ${
              view === "dashboard"
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "bg-[var(--surface)] text-[var(--dim)] border border-[var(--border)]"
            }`}
          >
            选股仪表盘
          </button>
          <button
            type="button"
            aria-pressed={view === "github"}
            onClick={() => setView("github")}
            className={`flex-1 rounded-lg px-4 py-2 text-sm font-semibold ${
              view === "github"
                ? "bg-[var(--accent)] text-[var(--on-accent)]"
                : "bg-[var(--surface)] text-[var(--dim)] border border-[var(--border)]"
            }`}
          >
            GitHub 发布包
          </button>
        </nav>
        {view === "github" ? (
          <GithubPanel />
        ) : (
          <>
        {/* 指数条 */}
        {payload && (
          <section aria-label="主要指数" className="grid grid-cols-4 gap-2 pt-4">
            {payload.indices.map((i) => (
              <div
                key={i.name}
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2.5 text-center"
              >
                <div className="text-[11px] text-[var(--dim)]">{i.name}</div>
                <div className="num whitespace-nowrap text-[13px] font-semibold sm:text-base">{fmt(i.price)}</div>
                <div className={`num text-xs ${colorOf(i.changePct)}`}>{pct(i.changePct)}</div>
              </div>
            ))}
          </section>
        )}

        {/* 控制条 */}
        <section className="mt-4 flex flex-wrap items-center gap-2">
          <div className="min-w-0 w-full sm:w-auto sm:flex-1">
            {payload ? (
              <p className="text-sm text-[var(--dim)]">
                基于 <span className="num text-[var(--text)]">{payload.dataDate}</span> 新闻与盘面 ·
                目标交易日 <span className="num font-medium text-[var(--text)]">{payload.targetDate}</span>
                <span className="text-xs">（遇假期顺延）</span>
              </p>
            ) : (
              <p className="text-sm text-[var(--dim)]">收盘后读新闻、预测下一交易日概念、量化打分选股</p>
            )}
            <p
              role="status"
              className={`text-xs ${!running && notice ? "text-[var(--up)]" : "text-[var(--dim)]"}`}
            >
              {running
                ? `正在选股 · ${Math.floor(shownPct)}% · 已用时 ${elapsedText} · 预计还需${etaText}`
                : notice
                  ? notice
                  : payload
                    ? `北京时间 ${new Intl.DateTimeFormat("zh-CN", {
                        timeZone: "Asia/Shanghai",
                        month: "numeric",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                        hour12: false,
                      }).format(new Date(payload.generatedAt))} 生成 · 每个交易日收盘后自动更新`
                    : "每个交易日收盘后自动更新"}
            </p>
          </div>
          {(dash.data?.history.length ?? 0) > 1 && (
            <label className="flex items-center gap-1 text-xs text-[var(--dim)]">
              历史
              <select
                aria-label="选择历史选股结果"
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-sm text-[var(--text)]"
                value={runId ?? dash.data?.run?.id ?? ""}
                onChange={(e) => {
                  setRunId(Number(e.target.value));
                  setThemeFilter("全部");
                }}
              >
                {dash.data?.history.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.dataDate} → {h.targetDate}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            onClick={() => {
              setRunId(undefined);
              setThemeFilter("全部");
              setRunNotice(null);
              setLocalStartedAt(Date.now());
              refresh.mutate();
            }}
            disabled={running}
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50"
          >
            {running
              ? `选股中 ${elapsedText}`
              : payload
                ? "重新选股"
                : "立即选股"}
          </button>
          {running && (
            <div className="w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
              <div className="flex items-baseline gap-2">
                <span className="num text-2xl font-bold leading-none text-[var(--gold)]">
                  {Math.floor(shownPct)}%
                </span>
                <span className="min-w-0 flex-1 text-sm font-medium leading-snug text-[var(--text)]">
                  {stage ? stage.label : "正在启动选股"}
                  {progress?.detail ? (
                    <span className="font-normal text-[var(--dim)]">
                      {" "}· {progress.detail}
                    </span>
                  ) : null}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="选股进度"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.floor(shownPct)}
                className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface2)]"
              >
                <div
                  className="h-full rounded-full bg-[var(--gold)] transition-[width] duration-500"
                  style={{ width: `${shownPct}%` }}
                />
              </div>
              <p className="num mt-2 text-sm text-[var(--text)]">
                已用时 {elapsedText} · 预计还需{etaText}
                <span className="text-xs text-[var(--dim)]">
                  {" "}（按历史约 {expectedTotalSec} 秒一轮估算，数据源慢时会自动放宽，最长 4 分钟）
                </span>
              </p>
              {progress && (
                <ol className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                  {progress.stages.map((s, i) => (
                    <li
                      key={s.id}
                      className={
                        i < stageIdx
                          ? "text-[var(--down)]"
                          : i === stageIdx
                            ? "font-semibold text-[var(--gold)]"
                            : "text-[var(--dim)]"
                      }
                    >
                      {i < stageIdx ? "✓ " : i === stageIdx ? "● " : "○ "}
                      {s.label}
                    </li>
                  ))}
                </ol>
              )}
              <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
                下面先看上一份结果，跑完会自动换成新的；关掉页面再回来也不会重复跑。
              </p>
            </div>
          )}
        </section>

        {payload && freshness?.stale && (
          <p
            role="alert"
            className="mt-4 rounded-[var(--radius)] border border-[var(--up)]/40 bg-[var(--up)]/10 px-4 py-3 text-sm leading-relaxed"
          >
            <span className="font-semibold text-[var(--up)]">这份结果已过期 · </span>
            它基于 <span className="num">{freshness.effectiveDataDate}</span> 的盘面，
            不是 <span className="num">{freshness.expectedDataDate}</span> 收盘后的新名单
            （目标交易日应为 <span className="num">{freshness.expectedTargetDate}</span>，遇假期顺延）。
            {running
              ? "新一轮正在跑，跑完会自动换上；在此之前不要把下面名单当作新一轮名单用。"
              : "点上方「重新选股」更新；在此之前不要把下面名单当作新一轮名单用。"}
          </p>
        )}

        {dash.isPending && <p className="py-16 text-center text-sm text-[var(--dim)]">加载中…</p>}
        {dash.error && (
          <p className="py-16 text-center text-sm text-[var(--up)]">
            加载失败，请稍后重试
          </p>
        )}

        {!dash.isPending && !payload && (
          <section className="mt-6 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5">
            <h2 className="text-lg font-semibold">还没有选股结果</h2>
            <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-[var(--dim)]">
              <li>读取当天实时财经快讯（盘后消息权重最高）和盘面资金流向复盘</li>
              <li>预测下一个交易日机构最可能炒作的 3-5 个概念主题，写清催化与证伪条件</li>
              <li>每个主题只留主营或真实业务紧密相关的候选股，蹭概念的边缘股剔除</li>
              <li>按相关性 25 / 估值 15 / 盈利质量 20 / 成长性 20 / 交易盘面 20 打分</li>
              <li>输出最多 5 只精选，带买入条件、不买条件和失效信号</li>
            </ol>
            <p className="mt-3 text-sm text-[var(--dim)]">
              点上方「立即选股」跑第一次；之后每个交易日收盘后自动更新。
            </p>
          </section>
        )}

        {payload && (
          <>
            <p className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm leading-relaxed">
              <span className="font-medium text-[var(--gold)]">
                <span className="num">{payload.dataDate}</span> 盘面 ·{" "}
              </span>
              {payload.marketMood}
            </p>

            {/* 目标日概念榜 */}
            <h2 className="mt-6 text-base font-semibold">
              概念预测
              <span className="ml-2 text-sm font-normal text-[var(--dim)]">
                目标交易日 <span className="num">{payload.targetDate}</span>
              </span>
            </h2>
            <section aria-label="目标日概念主题" className="mt-2 space-y-2">
              {payload.themes.map((t, i) => {
                const active = themeFilter === t.name;
                return (
                  <button
                    key={t.name}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setThemeFilter(active ? "全部" : t.name)}
                    className={`block w-full rounded-[var(--radius)] border p-4 text-left ${
                      active
                        ? "border-[var(--accent)] bg-[var(--surface)]"
                        : "border-[var(--border)] bg-[var(--surface)]"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="num text-sm text-[var(--dim)]">{i + 1}</span>
                      <span className="text-lg font-semibold">{t.name}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          t.catalystType === "hard"
                            ? "bg-[var(--up)]/15 text-[var(--up)]"
                            : "bg-[var(--surface2)] text-[var(--dim)]"
                        }`}
                      >
                        {t.catalystType === "hard" ? "硬催化" : "软消息"}
                      </span>
                      <span className="ml-auto text-right">
                        <span className="num text-xl font-bold text-[var(--gold)]">{t.confidence}</span>
                        <span className="text-[11px] text-[var(--dim)]"> 置信度</span>
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--surface2)]">
                      <div
                        className="h-full rounded-full bg-[var(--gold)]"
                        style={{ width: `${t.confidence}%` }}
                      />
                    </div>
                    <p className="mt-2.5 text-sm leading-relaxed">
                      <span className="text-[var(--dim)]">催化 · </span>
                      {t.catalyst}
                    </p>
                    <p className="mt-1 text-sm leading-relaxed">
                      <span className="text-[var(--dim)]">轮动逻辑 · </span>
                      {t.rotation}
                    </p>
                    <p className="mt-1 text-sm leading-relaxed">
                      <span className="text-[var(--dim)]">证伪 · </span>
                      {t.falsification}
                    </p>
                    <p className="mt-2 text-xs text-[var(--dim)]">
                      {active ? "正在只看这个主题的候选股，点此看全部" : "点此只看这个主题的候选股"}
                    </p>
                  </button>
                );
              })}
            </section>

            {/* 候选股 */}
            <div className="mt-6 flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold">
                候选股排名
                <span className="ml-2 text-sm font-normal text-[var(--dim)]">
                  {themeFilter === "全部" ? "全部主题" : themeFilter} · {candidates.length} 只
                </span>
              </h2>
              <label className="ml-auto flex cursor-pointer items-center gap-2 text-sm text-[var(--dim)]">
                <input
                  type="checkbox"
                  checked={onlyShortlist}
                  onChange={(e) => setOnlyShortlist(e.target.checked)}
                  className="h-5 w-5 accent-[var(--accent)]"
                />
                只看精选 5 只
              </label>
            </div>
            <section aria-label="候选股" className="mt-2 space-y-3">
              {candidates.map((c) => (
                <CandidateCard
                  key={c.code}
                  c={c}
                  rank={payload.candidates.indexOf(c) + 1}
                />
              ))}
              {candidates.length === 0 && (
                <p className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 text-sm text-[var(--dim)]">
                  这个筛选下没有候选股，换个主题看看。
                </p>
              )}
            </section>

            {/* 快讯依据 */}
            <button
              type="button"
              aria-expanded={showNews}
              onClick={() => setShowNews(!showNews)}
              className="mt-6 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-left text-sm font-medium"
            >
              {showNews ? "收起" : "查看"}选股依据 · {payload.dataDate} 财经快讯（{payload.news.length} 条）
            </button>
            {showNews && (
              <section aria-label="财经快讯" className="mt-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-2">
                <ul className="divide-y divide-[var(--border)]">
                  {payload.news.map((n, i) => (
                    <li key={`${n.time}-${i}`} className="py-2.5">
                      <p className="text-sm">
                        <span className="num mr-2 text-xs text-[var(--gold)]">{n.time}</span>
                        <span className="font-medium">{n.title}</span>
                      </p>
                      {n.summary && (
                        <p className="mt-0.5 text-sm leading-relaxed text-[var(--dim)]">{n.summary}</p>
                      )}
                    </li>
                  ))}
                </ul>
                {payload.sources.length > 0 && (
                  <p className="py-3 text-xs leading-relaxed text-[var(--dim)]">
                    盘面复盘来源：
                    {payload.sources.map((s, i) => (
                      <span key={s.url}>
                        {i > 0 && " · "}
                        <a
                          href={s.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[var(--gold)] underline"
                        >
                          {s.title.slice(0, 28)}
                        </a>
                      </span>
                    ))}
                  </p>
                )}
              </section>
            )}
          </>
        )}

        <footer className="mt-8 space-y-2 text-xs leading-relaxed text-[var(--dim)]">
          <p>
            打分权重固定：相关性 25 · 估值 15（PE/PB/市值）· 盈利质量 20（ROE/利润率/负债/现金流）·
            成长性 20（营收与净利增速）· 交易盘面 20（涨幅/量能/换手/位置，涨停与大涨拥挤扣分）。
            行情与K线来自腾讯行情，财报指标来自东方财富，快讯来自东方财富。
          </p>
          <p>
            概念炒作翻脸很快，这份名单是概率排序的观察清单，不是收益保证。A股 T+1（当日买入次日才能卖），
            主板涨跌停 ±10%、创业板/科创板 ±20%。开盘竞价（9:25）主题不确认，计划作废，不要摊低成本。
            最终交易决策由你自己做。
          </p>
        </footer>
          </>
        )}
      </main>
    </div>
  );
}
