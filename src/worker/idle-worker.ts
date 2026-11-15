export interface IdleWorkState {
  /** A queued or running job still needs the normal fast polling cadence. */
  busy: boolean;
  /** Durable delayed retries wake locally, without querying an empty queue. */
  nextAt?: Date | null;
}

/** Serializes wake/suspend transitions. A wake racing an empty check is retained. */
export class IdleWorker {
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private requested = false;
  private active = false;
  private stopped = false;

  constructor(
    private readonly hooks: {
      start: () => Promise<void>;
      pause: () => Promise<void>;
      check: () => Promise<IdleWorkState>;
      onError: (error: unknown) => void;
      onIdle?: () => Promise<void>;
    },
    private readonly intervalMs = 2000,
  ) {}

  wake(): void {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.requested = true;
    if (!this.running) {
      this.running = this.run().finally(() => {
        this.running = undefined;
        if (this.requested && !this.stopped) this.wake();
      });
    }
  }

  private arm(delay: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.wake(), Math.max(1, delay));
  }

  private async run(): Promise<void> {
    try {
      while (this.requested && !this.stopped) {
        this.requested = false;
        if (!this.active) {
          // If registration fails halfway, pause() still removes those workers.
          this.active = true;
          await this.hooks.start();
        }
        const state = await this.hooks.check();
        if (this.requested || this.stopped) continue;
        if (state.busy) {
          this.arm(this.intervalMs);
        } else {
          await this.hooks.pause();
          this.active = false;
          if (this.requested || this.stopped) continue;
          await this.hooks.onIdle?.();
          if (this.requested || this.stopped) continue;
          if (state.nextAt) this.arm(state.nextAt.getTime() - Date.now());
        }
      }
    } catch (error) {
      this.hooks.onError(error);
      if (this.active) {
        try {
          await this.hooks.pause();
        } catch (pauseError) {
          this.hooks.onError(pauseError);
        }
        this.active = false;
      }
      // A database/IPC failure must not silently strand durable work.
      if (!this.stopped) this.arm(this.intervalMs);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.requested = false;
    clearTimeout(this.timer);
    await this.running;
    if (this.active) await this.hooks.pause();
    this.active = false;
  }
}
