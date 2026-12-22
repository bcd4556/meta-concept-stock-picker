import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One row per stock-picking run; payload is the full JSON snapshot
// (themes, scored candidates, news, indices) shown by the dashboard.
export const runs = sqliteTable("runs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  dataDate: text("data_date").notNull(),
  targetDate: text("target_date").notNull(),
  payload: text("payload").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Live pipeline progress for the in-flight run (one row, key = refresh key).
// The pipeline writes its current stage here as it goes; the dashboard polls
// it to show a real percentage / stage name / ETA instead of a blind wait.
// After a run finishes the row stays as "done" so the next run can calibrate
// its expected total duration from the last measured one.
export const runProgress = sqliteTable("run_progress", {
  key: text("key").primaryKey(),
  stage: text("stage").notNull(),
  detail: text("detail").notNull().default(""),
  subDone: integer("sub_done").notNull().default(0),
  subTotal: integer("sub_total").notNull().default(0),
  expectedTotalSec: integer("expected_total_sec").notNull().default(75),
  startedAt: text("started_at").notNull(),
  stageStartedAt: text("stage_started_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  // Most recent failure (stage id + human-readable reason + time). Kept
  // across later successful runs: refresh status clears its error on
  // success, which used to make "what was that error?" unanswerable.
  lastErrorStage: text("last_error_stage"),
  lastError: text("last_error"),
  lastErrorAt: text("last_error_at"),
  lastErrorCategory: text("last_error_category"),
});
