import { runExtraction } from "../agents/extract";
import type { LlmClient } from "../agents/llm-client";
import { loadPrompt } from "../agents/prompts/registry";
import { ExtractConfig } from "../contracts";
import type { Queryable } from "../db";
import { childLogger } from "../lib/logger";
import { segmentsToLines } from "../pipeline/lines";
import { selectWindow } from "../pipeline/window";
import type { Hub } from "../realtime/hub";
import * as claims from "../repositories/claims";
import * as segments from "../repositories/segments";

const log = childLogger({ module: "extractor" });

// A segment can start before the window's first line and still end inside it; this covers the longest chunk.
const SEGMENT_MARGIN_S = 30;

export interface Extractor {
  tick(): Promise<void>;
  /** Waits for a tick in flight, which skips a second tick, so the lines said while it waited are still extracted once. */
  flush(): Promise<void>;
  start(): void;
  stop(): void;
}

/** Injected so a test can see the interval without waiting for it. */
export interface Timers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface ExtractorDeps {
  db: Queryable;
  hub: Hub;
  sessionId: string;
  llm: LlmClient;
  config: ExtractConfig;
  timers?: Timers;
}

/** One per live session: every interval, the lines since the cursor go to the model, and the cursor moves only on a call that answered. */
export function createExtractor(deps: ExtractorDeps): Extractor {
  const { db, hub, sessionId, llm, config } = deps;
  const timers: Timers = deps.timers ?? { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout) };
  const prompt = { ...loadPrompt("extract", config.extract_prompt), model: config.extract_model };
  let cursorT = 0;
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

  async function run(): Promise<void> {
    try {
      const from = Math.max(0, cursorT - config.context_tail_s - SEGMENT_MARGIN_S);
      const window = selectWindow(segmentsToLines(await segments.list(db, sessionId, { from })), cursorT, config);
      if (!window) return;
      const prior = await claims.latest(db, sessionId, config.dedupe_n);
      const result = await runExtraction({ db, llm, sessionId, prompt }, window, prior);
      hub.publish(sessionId, { type: "call", data: result.call });
      if (result.claims.length > 0) hub.publish(sessionId, { type: "claims.new", data: result.claims });
      if (result.call.error === null) cursorT = window.t1;
    } catch (error) {
      log.error({ sessionId, err: error instanceof Error ? error.message : String(error) }, "extraction tick failed");
    }
  }

  return {
    tick,
    async flush() {
      while (pending) await pending;
      await tick();
    },
    start() {
      if (handle !== null) return;
      handle = timers.setInterval(() => void tick(), config.extract_interval_s * 1000);
    },
    stop() {
      if (handle !== null) timers.clearInterval(handle);
      handle = null;
      stopped = true;
    },
  };
}

export type ExtractorFactory = (input: { db: Queryable; hub: Hub; sessionId: string; config: Record<string, unknown> }) => Extractor | null;

/** Reads the session's extraction settings; null means this session does not extract. Throws on a bad config or an unknown prompt version. */
export function extractorFactory(llm: LlmClient): ExtractorFactory {
  return ({ db, hub, sessionId, config }) => {
    const parsed = ExtractConfig.parse(config);
    if (!parsed.extract) return null;
    return createExtractor({ db, hub, sessionId, llm, config: parsed });
  };
}
