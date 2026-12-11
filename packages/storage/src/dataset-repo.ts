import { randomUUID } from "node:crypto";
import type { Database } from "./database.js";

export interface DatasetRecord {
  id: string;
  runId: string | null;
  name: string;
  records: Record<string, unknown>[];
  createdAt: string;
}

/** Append-only dataset storage with per-run history and dedupe by key field. */
export class DatasetRepo {
  constructor(private readonly db: Database) {}

  append(name: string, records: Record<string, unknown>[], runId: string | null = null, dedupeKey?: string): string {
    const id = randomUUID();
    let final = records;
    if (dedupeKey) {
      const prev = this.latest(name);
      const seen = new Set((prev?.records ?? []).map((r) => String(r[dedupeKey])));
      final = records.filter((r) => {
        const k = String(r[dedupeKey!]);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }
    this.db.db
      .prepare("INSERT INTO datasets (id, run_id, name, records_json, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, runId, name, JSON.stringify(final), new Date().toISOString());
    return id;
  }

  latest(name: string): DatasetRecord | null {
    const row = this.db.db
      .prepare<{ name: string }, { id: string; run_id: string | null; records_json: string; created_at: string }>(
        "SELECT id, run_id, records_json, created_at FROM datasets WHERE name = @name ORDER BY rowid DESC LIMIT 1",
      )
      .get({ name });
    if (!row) return null;
    return { id: row.id, runId: row.run_id, name, records: JSON.parse(row.records_json), createdAt: row.created_at };
  }

  list(name?: string): Array<{ id: string; name: string; runId: string | null; createdAt: string; count: number }> {
    const rows = name
      ? this.db.db
          .prepare<{ name: string }, { id: string; name: string; run_id: string | null; created_at: string; records_json: string }>(
            "SELECT id, name, run_id, created_at, records_json FROM datasets WHERE name = @name ORDER BY rowid DESC",
          )
          .all({ name })
      : this.db.db
          .prepare<[], { id: string; name: string; run_id: string | null; created_at: string; records_json: string }>(
            "SELECT id, name, run_id, created_at, records_json FROM datasets ORDER BY rowid DESC",
          )
          .all();
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      runId: r.run_id,
      createdAt: r.created_at,
      count: (JSON.parse(r.records_json) as unknown[]).length,
    }));
  }
}
