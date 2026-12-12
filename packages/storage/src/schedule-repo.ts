import { randomUUID } from "node:crypto";
import type { Database } from "./database.js";

export interface ScheduleRecord {
  id: string;
  scenarioId: string;
  /** Daily trigger in local time, 'HH:MM'. */
  dailyTime: string | null;
  /** Or: run every N minutes. */
  intervalMinutes: number | null;
  enabled: boolean;
  lastRunAt: string | null;
  createdAt: string;
}

/**
 * Scheduled scenario runs (roadmap_v2 V2-4): daily at 'HH:MM' or every N
 * minutes, individually enabled. The admin process runs the scheduler loop;
 * executions honor the global run lock and land in the normal run history.
 */
export class ScheduleRepo {
  constructor(private readonly db: Database) {}

  upsert(input: {
    id?: string;
    scenarioId: string;
    dailyTime?: string | null;
    intervalMinutes?: number | null;
    enabled?: boolean;
  }): ScheduleRecord {
    if (!input.dailyTime && !input.intervalMinutes) {
      throw new Error("schedule needs dailyTime or intervalMinutes");
    }
    const id = input.id ?? randomUUID();
    const existing = this.get(id);
    this.db.db
      .prepare(
        `INSERT INTO schedules (id, scenario_id, daily_time, interval_minutes, enabled, last_run_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           scenario_id = excluded.scenario_id,
           daily_time = excluded.daily_time,
           interval_minutes = excluded.interval_minutes,
           enabled = excluded.enabled`,
      )
      .run(
        id,
        input.scenarioId,
        input.dailyTime ?? null,
        input.intervalMinutes ?? null,
        (input.enabled ?? true) ? 1 : 0,
        existing?.lastRunAt ?? null,
        existing?.createdAt ?? new Date().toISOString(),
      );
    return this.getOrThrow(id);
  }

  get(id: string): ScheduleRecord | null {
    const row = this.db.db
      .prepare<
        { id: string },
        { id: string; scenario_id: string; daily_time: string | null; interval_minutes: number | null; enabled: number; last_run_at: string | null; created_at: string }
      >("SELECT id, scenario_id, daily_time, interval_minutes, enabled, last_run_at, created_at FROM schedules WHERE id = @id")
      .get({ id });
    if (!row) return null;
    return {
      id: row.id,
      scenarioId: row.scenario_id,
      dailyTime: row.daily_time,
      intervalMinutes: row.interval_minutes,
      enabled: row.enabled === 1,
      lastRunAt: row.last_run_at,
      createdAt: row.created_at,
    };
  }

  getOrThrow(id: string): ScheduleRecord {
    const got = this.get(id);
    if (!got) throw new Error(`Schedule not found: ${id}`);
    return got;
  }

  list(enabledOnly = false): ScheduleRecord[] {
    const rows = enabledOnly
      ? this.db.db.prepare<[], { id: string }>("SELECT id FROM schedules WHERE enabled = 1").all()
      : this.db.db.prepare<[], { id: string }>("SELECT id FROM schedules ORDER BY created_at").all();
    return rows.map((r) => this.get(r.id)!);
  }

  delete(id: string): boolean {
    return this.db.db.prepare("DELETE FROM schedules WHERE id = ?").run(id).changes > 0;
  }

  /** Record that the schedule fired (keeps interval/daily due-ness honest). */
  setLastRun(id: string, at = new Date().toISOString()): void {
    this.db.db.prepare("UPDATE schedules SET last_run_at = ? WHERE id = ?").run(at, id);
  }
}
