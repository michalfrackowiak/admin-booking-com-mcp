import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { AppError, Interpreter, RunController, toAppError, type AnyStep, type Config, type Logger, type RunEvent, type StepExecutor } from "@abm/core";
import { exportRecords } from "@abm/exporters";
import type { RunLock } from "@abm/storage";
import type { CdpBrowserProvider } from "@abm/browser";
import { createPlaywrightExecutor } from "@abm/browser";
import type { DatasetRepo, RunRepo, RunStatus, ScenarioRepo } from "@abm/storage";

export interface RunSummary {
  runId: string;
  status: RunStatus;
  events: number;
  error?: string;
  datasets: Record<string, number>;
}

export interface RunOptions {
  params?: Record<string, unknown>;
  dryRun?: boolean;
  /** Take over a stale cross-process lock deliberately. */
  force?: boolean;
}

/** Timestamped file naming for exports. */
export function exportFileName(name: string, format: string, at = new Date()): string {
  const ts = at.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return `${name}-${ts}.${format}`;
}

/**
 * Owns the single active run, wires the interpreter to storage, browser and
 * exporters, and exposes run control (pause/resume/cancel).
 */
export class RunManager {
  private active: { runId: string; controller: RunController } | null = null;
  private lastRunIdField: string | null = null;

  /** Id of the most recently started run (set before the first await resolves). */
  get lastRunId(): string | null {
    return this.lastRunIdField;
  }

  constructor(
    private readonly deps: {
      scenarios: ScenarioRepo;
      runs: RunRepo;
      datasets: DatasetRepo;
      runLock?: RunLock;
      provider: CdpBrowserProvider;
      config: Config;
      log: Logger;
      /** Overridable for tests; default wraps the page with Playwright. */
      executorFactory?: (page: unknown) => StepExecutor;
    },
  ) {}

  isRunning(): boolean {
    return this.active !== null;
  }

  /** One-off maintenance: purge old runs/events + prune screenshots (roadmap_v2 R5). Call at server start. */
  maintain(): void {
    const days = this.deps.config.retentionDays ?? 30;
    const purged = this.deps.runs.purgeOld?.(days) ?? 0;
    if (purged > 0) this.deps.log.info(`retention: purged ${purged} old runs`);
    this.pruneScreenshots(this.deps.config.maxScreenshots ?? 200);
  }

  /** Prune failure screenshots beyond maxScreenshots (newest kept). */
  private pruneScreenshots(max: number): void {
    if (max <= 0) return;
    try {
      const files: string[] = readdirSync(join(this.deps.config.exportDir, "screenshots"), { recursive: true })
        .filter((f): f is string => typeof f === "string")
        .filter((f) => f.endsWith(".png"));
      const withMtime = files
        .map((f) => ({ f, m: statSync(join(this.deps.config.exportDir, "screenshots", f)).mtimeMs }))
        .sort((a, b) => b.m - a.m);
      for (const { f } of withMtime.slice(max)) rmSync(join(this.deps.config.exportDir, "screenshots", f));
    } catch { /* screenshot dir may not exist yet */ }
  }

  /** Try to acquire the cross-process run lock (roadmap_v2 R4). */
  private acquireLock(runId: string, force: boolean): void {
    if (this.deps.runLock) this.deps.runLock.acquire(runId, force);
  }

  /** Run a scenario to completion. Only one run may be active at a time. */
  async run(scenarioId: string, options: RunOptions = {}): Promise<RunSummary> {
    if (this.active) {
      throw new AppError("E_RUN_CONFLICT", "Another run is active. Pause/cancel it or wait for it to finish.", {
        runId: this.active.runId,
      });
    }
    const scenario = this.deps.scenarios.getOrThrow(scenarioId);
    const runId = this.deps.runs.start(scenarioId, options.params ?? {}, options.dryRun ?? false);
    this.acquireLock(runId, options.force ?? false);
    this.lastRunIdField = runId;
    const controller = new RunController();
    this.active = { runId, controller };
    const log = this.deps.log.child({ module: "run", runId, scenarioId });

    const datasets = new Map<string, Record<string, unknown>[]>();
    let eventCount = 0;
    let executor: StepExecutor | null = null;

    try {
      const page = await this.deps.provider.getPage();
      executor = this.deps.executorFactory ? this.deps.executorFactory(page) : createPlaywrightExecutor(page);

      const events: RunEvent[] = [];
      const interpreter = new Interpreter(executor);
      await interpreter.runScenario(
        { steps: scenario.steps as AnyStep[], values: scenario.values },
        {
          scope: { values: { ...scenario.values }, params: { ...options.params }, vars: {}, loopVars: [] },
          controller,
          dryRun: options.dryRun ?? false,
          defaultTimeoutMs: this.deps.config.stepTimeoutMs,
          stepDelayMs: this.deps.config.stepDelayMs,
          datasets,
          elementStack: [],
          loadScenario: async (id) => this.deps.scenarios.get(id),
          exportDataset: async (name, format, records) => {
            const path = join(this.deps.config.exportDir, exportFileName(name, format));
            const written = await exportRecords(records, format, path);
            this.deps.datasets.append(name, records, runId);
            return written;
          },
          screenshotSink: async (stepType, image) => {
            const dir = join(this.deps.config.exportDir, "screenshots", runId);
            const file = join(dir, `${Date.now()}-${stepType}.png`);
            await mkdir(dir, { recursive: true });
            await writeFile(file, image);
            return file;
          },
          emit: (event) => {
            eventCount++;
            const full = { ...event, ts: new Date().toISOString() };
            events.push(full);
            const persistedKind = event.kind === "log" || event.kind === "run_start" || event.kind === "run_end";
            if (persistedKind || event.status === "dry" || event.level === "warn" || event.level === "error") {
              this.deps.runs.appendEvent(runId, full);
            }
          },
        },
      );
      // persist final datasets
      for (const [name, records] of datasets) {
        if (records.length > 0) this.deps.datasets.append(name, records, runId);
      }
      this.deps.runs.setStatus(runId, "ok");
      log.info("run finished");
      return {
        runId,
        status: "ok",
        events: eventCount,
        datasets: Object.fromEntries([...datasets.entries()].map(([k, v]) => [k, v.length])),
      };
    } catch (e) {
      const err = toAppError(e);
      const status: RunStatus = err.code === "E_RUN_CANCELLED" ? "cancelled" : "failed";
      this.deps.runs.setStatus(runId, status, err.message);
      log.error({ err: err.toJSON() }, "run failed");
      return { runId, status, events: eventCount, error: err.message, datasets: {} };
    } finally {
      this.active = null;
      if (this.deps.runLock) this.deps.runLock.release(runId);
    }
  }

  pause(): void {
    if (this.active) this.active.controller.pause();
  }

  resume(): void {
    if (this.active) this.active.controller.resume();
  }

  cancel(): void {
    if (this.active) this.active.controller.cancel();
  }

  /** Status of a run (active or historical). */
  status(runId: string): { runId: string; status: RunStatus; error: string | null; startedAt: string; finishedAt: string | null } | null {
    const run = this.deps.runs.get(runId);
    if (!run) return null;
    return {
      runId: run.id,
      status: run.status,
      error: run.error,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
    };
  }

  events(runId: string, limit = 200): RunEvent[] {
    return this.deps.runs.events(runId, limit);
  }
}
