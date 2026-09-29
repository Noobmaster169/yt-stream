import { expect, test } from "vitest";

import { createLoop, type Timers } from "../src/ingest/loop";

function fakeTimers(): Timers & { fire(): void; cleared: number } {
  let fn: (() => void) | null = null;
  const timers = {
    cleared: 0,
    setInterval(f: () => void) {
      fn = f;
      return 1;
    },
    clearInterval() {
      timers.cleared++;
    },
    fire() {
      fn?.();
    },
  };
  return timers;
}

test("one run at a time: a tick while one is in flight is skipped", async () => {
  let runs = 0;
  let release: () => void = () => {};
  const loop = createLoop(
    () =>
      new Promise<void>((resolve) => {
        runs++;
        release = resolve;
      }),
    { intervalS: 1, finalRun: true, timers: fakeTimers() },
  );
  const first = loop.tick();
  await loop.tick();
  expect(runs).toBe(1);
  release();
  await first;
});

test("flush waits for the run in flight and, with finalRun, runs once more; without it, runs nothing new", async () => {
  const log: string[] = [];
  const final = createLoop(async () => void log.push("final"), { intervalS: 1, finalRun: true, timers: fakeTimers() });
  await final.flush();
  const quiet = createLoop(async () => void log.push("quiet"), { intervalS: 1, finalRun: false, timers: fakeTimers() });
  await quiet.flush();
  expect(log).toEqual(["final"]);
});

test("start ticks on the interval once, and stop clears it and turns later ticks into nothing", async () => {
  let runs = 0;
  const timers = fakeTimers();
  const loop = createLoop(async () => void runs++, { intervalS: 30, finalRun: true, timers });
  loop.start();
  loop.start();
  timers.fire();
  await Promise.resolve();
  expect(runs).toBe(1);
  loop.stop();
  expect(timers.cleared).toBe(1);
  await loop.tick();
  expect(runs).toBe(1);
});
