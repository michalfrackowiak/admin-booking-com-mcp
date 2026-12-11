import DatabaseConstructor from "better-sqlite3";
import type { Database as SqliteDb } from "better-sqlite3";

const MIGRATIONS: string[] = [
  // 001 initial schema
  `
  CREATE TABLE IF NOT EXISTS scenarios (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    schema_version INTEGER NOT NULL,
    tags TEXT NOT NULL DEFAULT '[]',
    values_json TEXT NOT NULL DEFAULT '{}',
    steps_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    scenario_id TEXT NOT NULL REFERENCES scenarios(id),
    status TEXT NOT NULL DEFAULT 'running',
    dry_run INTEGER NOT NULL DEFAULT 0,
    params_json TEXT NOT NULL DEFAULT '{}',
    error TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_runs_scenario ON runs(scenario_id);
  CREATE TABLE IF NOT EXISTS run_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES runs(id),
    ts TEXT NOT NULL,
    level TEXT NOT NULL,
    step_id TEXT,
    step_type TEXT,
    kind TEXT NOT NULL,
    status TEXT,
    message TEXT NOT NULL,
    data_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_run_events_run ON run_events(run_id);
  CREATE TABLE IF NOT EXISTS datasets (
    id TEXT PRIMARY KEY,
    run_id TEXT REFERENCES runs(id),
    name TEXT NOT NULL,
    records_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );
  `,
];

export class Database {
  readonly db: SqliteDb;

  constructor(dbPath: string) {
    this.db = new DatabaseConstructor(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.migrate();
  }

  private migrate(): void {
    const row = this.db
      .prepare<{ user_version: number }>("PRAGMA user_version")
      .get();
    const current = row?.user_version ?? 0;
    for (let v = current; v < MIGRATIONS.length; v++) {
      this.db.exec(MIGRATIONS[v]!);
      this.db.pragma(`user_version = ${v + 1}`);
    }
  }

  close(): void {
    this.db.close();
  }
}
