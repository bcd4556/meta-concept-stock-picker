CREATE TABLE run_progress (
  key TEXT PRIMARY KEY NOT NULL,
  stage TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  sub_done INTEGER NOT NULL DEFAULT 0,
  sub_total INTEGER NOT NULL DEFAULT 0,
  expected_total_sec INTEGER NOT NULL DEFAULT 75,
  started_at TEXT NOT NULL,
  stage_started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
