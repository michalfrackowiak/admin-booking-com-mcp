import type { Database } from "./database.js";
import { AppError } from "@abm/core";

const LOCK_AGE_STALE_MS = 2 * 60 * 60 * 1000; // 2h

/**
 * Cross-process run lock (roadmap_v2 R4): the MCP server and the admin panel
 * each run their own process; both must honor a single active run. Backed by a
 * SQLite table so all processes agree.
 */
export class RunLock {
  constructor(private readonly db: Database) {}

  /**
   * Try to acquire the global run lock. Throws E_RUN_CONFLICT when another
   * run holds it. Stale locks (>2h, e.g. after a crash) are replaced.
   * `force: true` takes over a live lock deliberately.
   */
  acquire(runId: string, force = false): void {
    const existing = this.get();
    if (existing) {
      const age = Date.now() - new Date(existing.acquiredAt).getTime();
      if (force || age > LOCK_AGE_STALE_MS) {
        this.release();
      } else {
        throw new AppError("E_RUN_CONFLICT", "Another run is active (cross-process lock)", {
          runId: existing.runId,
          acquiredAt: existing.acquiredAt,
          hint: "Pass force: true or wait for the run to finish.",
        });
      }
    }
    this.db.db
      .prepare("INSERT INTO run_locks (id, run_id, acquired_at) VALUES ('global', ?, ?)")
      .run(runId, new Date().toISOString());
  }

  get(): { runId: string; acquiredAt: string } | null {
    const row = this.db.db
      .prepare<[], { run_id: string; acquired_at: string }>("SELECT run_id, acquired_at FROM run_locks WHERE id = 'global'")
      .get();
    return row ? { runId: row.run_id, acquiredAt: row.acquired_at } : null;
  }

  release(runId?: string): void {
    if (runId) {
      this.db.db.prepare("DELETE FROM run_locks WHERE id = 'global' AND run_id = ?").run(runId);
    } else {
      this.db.db.prepare("DELETE FROM run_locks WHERE id = 'global'").run();
    }
  }
}
