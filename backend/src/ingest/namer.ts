import type { LlmClient } from "../agents/llm-client";
import { runNaming } from "../agents/name";
import { loadPrompt } from "../agents/prompts/registry";
import { NameConfig } from "../contracts";
import type { Queryable } from "../db";
import { childLogger } from "../lib/logger";
import { segmentsToLines } from "../pipeline/lines";
import { selectNameWindow } from "../pipeline/naming";
import type { Hub } from "../realtime/hub";
import * as segments from "../repositories/segments";
import * as speakers from "../repositories/speakers";
import { createLoop, type Loop, type LoopFactory, type Timers } from "./loop";

const log = childLogger({ module: "namer" });

// A segment can start before the window's first line and still end inside it; this covers the longest chunk.
const SEGMENT_MARGIN_S = 30;

export interface NamerDeps {
  db: Queryable;
  hub: Hub;
  sessionId: string;
  llm: LlmClient;
  config: NameConfig;
  timers?: Timers;
}

/** One per live session: every interval, when someone in the last few minutes has no name, the model is asked who they are. */
export function createNamer(deps: NamerDeps): Loop {
  const { db, hub, sessionId, llm, config } = deps;
  const prompt = { ...loadPrompt("name", config.name_prompt), model: config.name_model };
  // A stalled stream must not buy the same answer every minute.
  let answeredT1: number | null = null;

  async function run(): Promise<void> {
    try {
      const [last] = await segments.latest(db, sessionId, 1);
      if (!last) return;
      const from = Math.max(0, last.t1 - config.name_window_s - SEGMENT_MARGIN_S);
      const roster = await speakers.list(db, sessionId);
      const window = selectNameWindow(segmentsToLines(await segments.list(db, sessionId, { from })), roster, config);
      if (!window || window.t1 === answeredT1) return;
      const result = await runNaming({ db, llm, sessionId, prompt, floor: config.name_floor }, window, roster);
      hub.publish(sessionId, { type: "call", data: result.call });
      for (const speaker of result.named) hub.publish(sessionId, { type: "speaker", data: speaker });
      if (result.call.error === null) answeredT1 = window.t1;
    } catch (error) {
      log.error({ sessionId, err: error instanceof Error ? error.message : String(error) }, "naming tick failed");
    }
  }

  // No final run: a name found after the stop would help nobody, and it would cost a call.
  return createLoop(run, { intervalS: config.name_interval_s, finalRun: false, timers: deps.timers });
}

/** Reads the session's naming settings; null means this session does not name. Throws on a bad config or an unknown prompt version. */
export function namerFactory(llm: LlmClient): LoopFactory {
  return ({ db, hub, sessionId, config }) => {
    const parsed = NameConfig.parse(config);
    if (!parsed.name) return null;
    return createNamer({ db, hub, sessionId, llm, config: parsed });
  };
}
