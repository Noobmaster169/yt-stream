import { afterAll, expect, test } from "vitest";

import { closePool } from "../src/db";
import * as calls from "../src/repositories/calls";
import * as names from "../src/repositories/names";
import * as sessions from "../src/repositories/sessions";
import { inRollback } from "./db";

afterAll(closePool);

const URL = "https://www.youtube.com/watch?v=QB5BNdBFujE";
const newSession = (tx: Parameters<typeof sessions.create>[0]) => sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
const newCall = (costUsd: number | null): calls.NewCall => ({
  step: "name", promptVersion: "v1", model: "haiku", windowT0: 0, windowT1: 180, attempt: 1, input: "## speakers", output: null,
  parsed: null, inputTokens: null, outputTokens: null, costUsd, latencyMs: 300, error: costUsd === null ? "llm-proxy unreachable" : null,
});
const proposal = (speakerId: string, status: names.NewProposal["status"], reason: string | null = null): names.NewProposal => ({
  speakerId, name: `Name of ${speakerId}`, role: null, confidence: status === "accepted" ? 0.9 : 0.4, quote: "I'm here", quoteVerified: true, status, reason,
});

test("insertMany keeps the answer's order; forCall and forSpeaker read them back, a speaker's newest first", async () => {
  await inRollback(async (tx) => {
    const s = await newSession(tx);
    const first = await calls.insert(tx, s.id, newCall(0.001));
    const second = await calls.insert(tx, s.id, newCall(0.002));
    const stored = await names.insertMany(tx, s.id, first.id, [proposal("S1", "accepted"), proposal("S2", "rejected", "confidence 0.40 is below the floor 0.70")]);
    expect(stored.map((p) => [p.speaker_id, p.status, p.reason, p.call_id])).toEqual([
      ["S1", "accepted", null, first.id],
      ["S2", "rejected", "confidence 0.40 is below the floor 0.70", first.id],
    ]);
    await names.insertMany(tx, s.id, second.id, [proposal("S1", "rejected", "S1 already has a name at 0.90")]);

    expect(await names.forCall(tx, first.id)).toEqual(stored);
    expect((await names.forSpeaker(tx, s.id, "S1")).map((p) => p.call_id)).toEqual([second.id, first.id]);
    expect(await names.forSpeaker(tx, s.id, "S9")).toEqual([]);
  });
});

test("totalCost sums a session's calls and counts a failed call as nothing", async () => {
  await inRollback(async (tx) => {
    const s = await newSession(tx);
    const other = await newSession(tx);
    expect(await calls.totalCost(tx, s.id)).toBe(0);
    await calls.insert(tx, s.id, newCall(0.25));
    await calls.insert(tx, s.id, newCall(null));
    await calls.insert(tx, s.id, newCall(0.5));
    await calls.insert(tx, other.id, newCall(9));
    expect(await calls.totalCost(tx, s.id)).toBeCloseTo(0.75);
  });
});
