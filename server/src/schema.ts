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
