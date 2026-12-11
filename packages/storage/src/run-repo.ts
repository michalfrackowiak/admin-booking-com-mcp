import { randomUUID } from "node:crypto";
import type { Database } from "./database.js";
import type { RunEvent } from "@abm/core";

export type RunStatus = "running" | "paused" | "ok" | "failed" | "cancelled";

export interface RunRecord {
  id: string;
  scenarioId: string;
  status: RunStatus;
  dryRun: boolean;
  params: Record<string, unknown>;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export class RunRepo {
  constructor(private readonly db: Database) {}

  /** Purge runs (and events) older than maxAgeDays; returns deleted count. */
  purgeOld(maxAgeDays: number): number {
    return this.db.purgeOldData(maxAgeDays);
  }

  start(scenarioId: string, params: Record<string, unknown>, dryRun: boolean): string {
    const id = randomUUID();
    this.db.db
      .prepare(
        "INSERT INTO runs (id, scenario_id, status, dry_run, params_json, started_at) VALUES (?, ?, 'running', ?, ?, ?)",
      )
      .run(id, scenarioId, dryRun ? 1 : 0, JSON.stringify(params), new Date().toISOString());
    return id;
  }

  setStatus(id: string, status: RunStatus, error?: string): void {
    const finished = status === "ok" || status === "failed" || status === "cancelled";
    this.db.db
      .prepare(
        `UPDATE runs SET status = ?, error = ?${finished ? ", finished_at = ?" : ""} WHERE id = ?`,
      )
      .run(...(finished ? [status, error ?? null, new Date().toISOString(), id] : [status, error ?? null, id]));
  }

  get(id: string): RunRecord | null {
    const row = this.db.db
      .prepare<
        { id: string },
        { id: string; scenario_id: string; status: RunStatus; dry_run: number; params_json: string; error: string | null; started_at: string; finished_at: string | null }
      >("SELECT id, scenario_id, status, dry_run, params_json, error, started_at, finished_at FROM runs WHERE id = @id")
      .get({ id });
    if (!row) return null;
    return {
      id: row.id,
      scenarioId: row.scenario_id,
      status: row.status,
      dryRun: row.dry_run === 1,
      params: JSON.parse(row.params_json) as Record<string, unknown>,
      error: row.error,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    };
  }

  list(scenarioId?: string): RunRecord[] {
    const rows = scenarioId
      ? this.db.db
          .prepare<{ scenario_id: string }, { id: string }>("SELECT id FROM runs WHERE scenario_id = @scenario_id ORDER BY started_at DESC")
          .all({ scenario_id: scenarioId })
      : this.db.db.prepare<[], { id: string }>("SELECT id FROM runs ORDER BY started_at DESC").all();
    return rows.map((r) => this.get(r.id)!);
  }

  appendEvent(runId: string, event: RunEvent): void {
    this.db.db
      .prepare(
        "INSERT INTO run_events (run_id, ts, level, step_id, step_type, kind, status, message, data_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        runId,
        event.ts,
        event.level,
        event.stepId ?? null,
        event.stepType ?? null,
        event.kind,
        event.status ?? null,
        event.message,
        event.data ? JSON.stringify(event.data) : null,
      );
  }

  events(runId: string, limit = 1000, offset = 0): RunEvent[] {
    const rows = this.db.db
      .prepare<
        { run_id: string; limit: number; offset: number },
        { ts: string; level: RunEvent["level"]; step_id: string | null; step_type: string | null; kind: string; status: string | null; message: string; data_json: string | null }
      >(
        "SELECT ts, level, step_id, step_type, kind, status, message, data_json FROM run_events WHERE run_id = @run_id ORDER BY id LIMIT @limit OFFSET @offset",
      )
      .all({ run_id: runId, limit, offset });
    return rows.map((r) => ({
      ts: r.ts,
      level: r.level,
      stepId: r.step_id ?? undefined,
      stepType: (r.step_type ?? undefined) as RunEvent["stepType"],
      kind: r.kind as RunEvent["kind"],
      status: (r.status ?? undefined) as RunEvent["status"],
      message: r.message,
      data: r.data_json ? (JSON.parse(r.data_json) as Record<string, unknown>) : undefined,
    }));
  }
}
