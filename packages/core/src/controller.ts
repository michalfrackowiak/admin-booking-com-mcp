import { AppError } from "./errors.js";

/** Cooperative cancellation/pause control for a scenario run. */
export class RunController {
  private cancelledFlag = false;
  private pausedFlag = false;
  private waiters: Array<() => void> = [];

  pause(): void {
    this.pausedFlag = true;
  }

  resume(): void {
    this.pausedFlag = false;
    for (const w of this.waiters.splice(0)) w();
  }

  cancel(): void {
    this.cancelledFlag = true;
    this.resume(); // wake paused waiters so they can observe cancellation
  }

  get isCancelled(): boolean {
    return this.cancelledFlag;
  }

  get isPaused(): boolean {
    return this.pausedFlag;
  }

  /**
   * Call between steps (and before mutating actions): blocks while paused and
   * throws once cancelled.
   */
  async checkpoint(): Promise<void> {
    while (this.pausedFlag && !this.cancelledFlag) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    if (this.cancelledFlag) {
      throw new AppError("E_RUN_CANCELLED", "Run was cancelled");
    }
  }
}
