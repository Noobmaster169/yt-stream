import { z } from "zod";

import { type CallSummary, type Claim, Polarity } from "../contracts";
import type { Queryable } from "../db";
import { childLogger } from "../lib/logger";
import { isDuplicate, locateQuote } from "../pipeline/evidence";
import { renderWindow, type Window } from "../pipeline/window";
import * as calls from "../repositories/calls";
import * as claims from "../repositories/claims";
import { type LlmClient, type LlmResponse, toOutputSchema } from "./llm-client";
import type { Prompt } from "./prompts/registry";

const log = childLogger({ module: "extract" });

export const ExtractOutput = z.object({
  claims: z.array(z.object({ claim: z.string().min(1), topics: z.array(z.string()), polarity: Polarity, quote: z.string() })),
});
export type ExtractOutput = z.infer<typeof ExtractOutput>;

export interface ExtractDeps {
  db: Queryable;
  llm: LlmClient;
  sessionId: string;
  prompt: Prompt;
}

export interface ExtractResult {
  call: CallSummary;
  claims: Claim[];
}

// The second attempt shows the model its mistake; a third would repeat the second.
const MAX_ATTEMPTS = 2;

/** Not JSON is an invalid answer, which is a stored outcome and not an exception. */
function parseAnswer(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

const describe = (error: z.ZodError): string => error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");

/** The evidence check: the line the quote sits in decides speaker and time, and a prior claim decides duplicate. */
function toClaims(output: ExtractOutput, window: Window, prior: Claim[]): claims.NewClaim[] {
  const lines = [...window.context, ...window.fresh];
  return output.claims.map((item): claims.NewClaim => {
    const located = locateQuote(lines, item.quote);
    const duplicate = isDuplicate(item, prior);
    return {
      speakerId: duplicate ? null : (located?.speaker_id ?? null),
      t0: duplicate ? null : (located?.t0 ?? null),
      t1: duplicate ? null : (located?.t1 ?? null),
      claim: item.claim,
      topics: item.topics,
      polarity: item.polarity,
      quote: item.quote,
      quoteVerified: !duplicate && located !== null,
      status: duplicate ? "duplicate" : located ? "ok" : "unverified",
    };
  });
}

/** One extraction over a window. Every attempt is a row in llm_calls, ok or not; a model failure returns no claims and never throws. */
export async function runExtraction(deps: ExtractDeps, window: Window, prior: Claim[]): Promise<ExtractResult> {
  const { db, llm, sessionId, prompt } = deps;
  const outputSchema = toOutputSchema(ExtractOutput);
  const system = prompt.text.replace("{{schema}}", JSON.stringify(outputSchema, null, 2));
  const input = renderWindow(window, prior);
  const base = { step: prompt.step, promptVersion: prompt.version, windowT0: window.t0, windowT1: window.t1 };
  let user = input;
  for (let attempt = 1; ; attempt++) {
    const started = Date.now();
    let response: LlmResponse;
    try {
      response = await llm.complete({ model: prompt.model, system, user, maxTokens: prompt.maxTokens, outputSchema });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.warn({ sessionId, attempt, err: message }, "extraction call failed");
      const call = await calls.insert(db, sessionId, {
        ...base, model: prompt.model, attempt, input: user, output: null, parsed: null,
        inputTokens: null, outputTokens: null, costUsd: null, latencyMs: Date.now() - started, error: message,
      });
      return { call: calls.toSummary(call, 0), claims: [] };
    }
    const parsed = ExtractOutput.safeParse(parseAnswer(response.text));
    const call = await calls.insert(db, sessionId, {
      ...base,
      model: response.model ?? prompt.model,
      attempt,
      input: user,
      output: response.text,
      parsed: parsed.success ? parsed.data : null,
      inputTokens: response.usage.inputTokens,
      outputTokens: response.usage.outputTokens,
      costUsd: response.costUsd,
      latencyMs: response.latencyMs,
      error: parsed.success ? null : describe(parsed.error),
    });
    log.info({ sessionId, attempt, ok: parsed.success, latencyMs: response.latencyMs, costUsd: response.costUsd }, "extraction call");
    if (parsed.success) {
      const stored = await claims.insertMany(db, sessionId, call.id, toClaims(parsed.data, window, prior));
      return { call: calls.toSummary(call, stored.length), claims: stored };
    }
    if (attempt >= MAX_ATTEMPTS) return { call: calls.toSummary(call, 0), claims: [] };
    user = `${input}\n\n## your previous answer\n${response.text}\n\n## what was wrong with it\n${describe(parsed.error)}\n\nReturn only the corrected JSON object.`;
  }
}
