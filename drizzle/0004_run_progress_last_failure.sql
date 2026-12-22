ALTER TABLE run_progress ADD COLUMN last_error_stage TEXT;
--> statement-breakpoint
ALTER TABLE run_progress ADD COLUMN last_error TEXT;
--> statement-breakpoint
ALTER TABLE run_progress ADD COLUMN last_error_at TEXT;
--> statement-breakpoint
ALTER TABLE run_progress ADD COLUMN last_error_category TEXT;
