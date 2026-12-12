import DatabaseConstructor from "better-sqlite3";
import type { Database as SqliteDb } from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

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
    run_id TEXT,
    name TEXT NOT NULL,
    records_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS run_locks (
    id TEXT PRIMARY KEY DEFAULT 'global',
    run_id TEXT NOT NULL,
    acquired_at TEXT NOT NULL
  );
  `,
  // 002 scheduled runs (roadmap_v2 V2-4)
  `
  CREATE TABLE IF NOT EXISTS schedules (
    id TEXT PRIMARY KEY,
    scenario_id TEXT NOT NULL REFERENCES scenarios(id),
    daily_time TEXT,
    interval_minutes INTEGER,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_run_at TEXT,
    created_at TEXT NOT NULL
  );
  `,
];

export class Database {
  readonly db: SqliteDb;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true }); // roadmap_v2 R6
    this.db = new DatabaseConstructor(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.migrate();
  }

  private migrate(): void {
    const row = this.db
      .prepare<[], { user_version: number }>("PRAGMA user_version")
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

  /** Purge runs (and their events) older than maxAgeDays; returns deleted run count. */
  purgeOldData(maxAgeDays: number): number {
    if (maxAgeDays <= 0) return 0;
    const cutoff = new Date(Date.now() - maxAgeDays * 86_400_000).toISOString();
    const oldRuns = this.db
      .prepare<{ cutoff: string }, { id: string }>("SELECT id FROM runs WHERE started_at < @cutoff")
      .all({ cutoff });
    if (oldRuns.length === 0) return 0;
    const deleteEvents = this.db.prepare("DELETE FROM run_events WHERE run_id = ?");
    const deleteRun = this.db.prepare("DELETE FROM runs WHERE id = ?");
    const tx = this.db.transaction((ids: string[]) => {
      for (const id of ids) {
        deleteEvents.run(id);
        deleteRun.run(id);
      }
    });
    tx(oldRuns.map((r) => r.id));
    return oldRuns.length;
  }
}
