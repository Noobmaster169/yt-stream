import { expect, test } from "vitest";

import { CallDetail, Claim, LiveEvent, Snapshot } from "./schemas";

const claim = {
  id: 1, session_id: "s", call_id: 7, speaker_id: "S1", t0: 12, t1: 15, claim: "Rates will fall.", topics: ["rates"],
  polarity: "bearish", quote: "rates will fall", quote_verified: true, status: "ok", created_at: "2026-09-28T00:00:00.000Z",
};
const call = {
  id: 7, session_id: "s", step: "extract", prompt_version: "v1", model: "sonnet", window_t0: 0, window_t1: 30, attempt: 1,
  input_tokens: 10, output_tokens: 5, cost_usd: 0.001, latency_ms: 800, error: null, claim_count: 1, created_at: "2026-09-28T00:00:00.000Z",
};

test("claims, calls and the two new events parse like the backend's contract", () => {
  expect(Claim.parse(claim).polarity).toBe("bearish");
  expect(LiveEvent.parse({ seq: 1, type: "claims.new", data: [claim] }).type).toBe("claims.new");
  expect(LiveEvent.parse({ seq: 2, type: "call", data: call }).type).toBe("call");
  expect(CallDetail.parse({ call: { ...call, input: "in", output: null, parsed: null }, claims: [claim] }).call.input).toBe("in");
  expect(Snapshot.safeParse({ session: {}, segments: [], health: null, speakers: [], seq: 0 }).success).toBe(false);
});

test("an older backend's snapshot without claims and calls parses with both empty", () => {
  const session = {
    id: "s", source_url: null, source_file: null, video_id: null, status: "live", started_at: null, stopped_at: null,
    config: {}, models: {}, error: null, created_at: "2026-09-28T00:00:00.000Z",
  };
  const parsed = Snapshot.parse({ session, segments: [], health: null, speakers: [], seq: 0 });
  expect(parsed.claims).toEqual([]);
  expect(parsed.calls).toEqual([]);
});
