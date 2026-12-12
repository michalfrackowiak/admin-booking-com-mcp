import type { Config, Logger } from "@abm/core";
import type { RunManager } from "./run-manager.js";
import type { ScheduleRepo } from "@abm/storage";

/** How often the scheduler checks for due schedules. */
const TICK_MS = 30_000;

/**
 * Scheduler loop (roadmap_v2 V2-4): lives in the admin process, polls the
 * `schedules` table, and starts runs through the RunManager — which enforces
 * the single-run/cross-process lock, so scheduled runs can never overlap an
 * active manual run and land in the normal run history.
 */
export class Scheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  constructor(
    private readonly deps: {
      schedules: ScheduleRepo;
      runManager: RunManager;
      config: Config;
      log: Logger;
      /** Override for tests. */
      tickMs?: number;
      now?: () => Date;
    },
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.deps.tickMs ?? TICK_MS);
    this.timer.unref?.();
    void this.tick(); // also fire on startup
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One scheduler pass: start every enabled, due schedule (best effort). */
  async tick(): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    try {
      if (this.deps.runManager.isRunning()) return 0; // honor the active run
      const now = (this.deps.now ?? (() => new Date()))();
      let started = 0;
      for (const schedule of this.deps.schedules.list(true)) {
        if (!this.isDue(schedule, now)) continue;
        this.deps.schedules.setLastRun(schedule.id); // record even on conflict, so we don't hot-loop
        try {
          void this.deps.runManager.run(schedule.scenarioId).catch(() => undefined);
          started++;
          this.deps.log.info({ scheduleId: schedule.id, scenarioId: schedule.scenarioId }, "scheduled run started");
        } catch (e) {
          this.deps.log.warn({ err: String(e), scheduleId: schedule.id }, "scheduled run could not start");
        }
      }
      return started;
    } finally {
      this.ticking = false;
    }
  }

  /** Due-ness for the two trigger kinds: daily 'HH:MM' or every N minutes. */
  isDue(
    schedule: { dailyTime: string | null; intervalMinutes: number | null; lastRunAt: string | null },
    now: Date,
  ): boolean {
    if (schedule.intervalMinutes != null) {
      if (!schedule.lastRunAt) return true;
      const elapsedMs = now.getTime() - new Date(schedule.lastRunAt).getTime();
      return elapsedMs >= schedule.intervalMinutes * 60_000;
    }
    if (schedule.dailyTime && /^\d{2}:\d{2}$/.test(schedule.dailyTime)) {
      const [h, m] = schedule.dailyTime.split(":").map(Number);
      const due = new Date(now);
      due.setHours(h!, m!, 0, 0);
      if (now < due) return false; // today's trigger time not reached yet
      // already fired since the last trigger time?
      if (schedule.lastRunAt && new Date(schedule.lastRunAt) >= due) return false;
      return true;
    }
    return false;
  }
}
