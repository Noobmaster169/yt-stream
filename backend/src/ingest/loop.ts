import type { Queryable } from "../db";
import type { Hub } from "../realtime/hub";

/** Injected so a test can see the interval without waiting for it. */
export interface Timers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface Loop {
  tick(): Promise<void>;
  /** Waits for a run in flight; a loop made with finalRun then runs once more, so the stretch since the last tick is not lost. */
  flush(): Promise<void>;
  start(): void;
  stop(): void;
}

/** What the session runner is given: one per kind of loop. Null means this session does not run it; a throw refuses the session's config. */
export type LoopFactory = (input: { db: Queryable; hub: Hub; sessionId: string; config: Record<string, unknown> }) => Loop | null;

const realTimers: Timers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
};

/** A per-session job on an interval, one run at a time: a tick while one is in flight is skipped, and nothing runs after stop. */
export function createLoop(run: () => Promise<void>, opts: { intervalS: number; finalRun: boolean; timers?: Timers }): Loop {
  const timers = opts.timers ?? realTimers;
  let pending: Promise<void> | null = null;
  let stopped = false;
  let handle: unknown = null;

  async function tick(): Promise<void> {
    if (pending || stopped) return;
    pending = run().finally(() => {
      pending = null;
    });
    await pending;
  }

  return {
    tick,
    async flush() {
      while (pending) await pending;
      if (opts.finalRun) await tick();
    },
    start() {
      if (handle !== null) return;
      handle = timers.setInterval(() => void tick(), opts.intervalS * 1000);
    },
    stop() {
      if (handle !== null) timers.clearInterval(handle);
      handle = null;
      stopped = true;
    },
  };
}
