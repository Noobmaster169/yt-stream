import { expect, test } from "vitest";

import { CallDetail, Claim, LiveEvent, Snapshot, SpeakerDetail } from "./schemas";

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

test("an older backend's snapshot, speaker detail and call detail still parse, with the phase 4 fields defaulted", () => {
  const session = { id: "s", source_url: null, source_file: "x", video_id: null, status: "live", started_at: null, stopped_at: null, config: {}, models: {}, error: null, created_at: "2026-09-29T00:00:00.000Z" };
  const oldSpeaker = { speaker_id: "S1", first_seen_t: 0, last_seen_t: 1, talk_s: 1, merged_into: null };
  const parsed = Snapshot.parse({ session, segments: [], health: null, speakers: [oldSpeaker], claims: [], calls: [], seq: 0 });
  expect(parsed.cost_usd).toBe(0);
  expect(parsed.speakers[0]).toMatchObject({ name: null, role: null, name_confidence: null, name_quote: null, name_call_id: null });
  expect(SpeakerDetail.parse({ speaker: oldSpeaker, windows: [] }).proposals).toEqual([]);
});

test("a speaker detail without caption_spans and a speaker without name_source still parse; a span carries its shares", () => {
  const oldSpeaker = { speaker_id: "S1", first_seen_t: 0, last_seen_t: 1, talk_s: 1, merged_into: null };
  const old = SpeakerDetail.parse({ speaker: oldSpeaker, windows: [], proposals: [] });
  expect(old.caption_spans).toEqual([]);
  expect(old.speaker).toMatchObject({ name_source: null, name_frame_id: null });
  const span = {
    id: 3, session_id: "s", name: "Jane Doe", title: "CEO", text: "JANE DOE CEO", t0: 10, t1: 18, first_frame_id: 42,
    shares: { S1: 0.8, S2: 0.2 }, speaker_id: "S1", status: "accepted", reason: null, created_at: "2026-12-07T00:00:00.000Z",
  };
  const parsed = SpeakerDetail.parse({ speaker: { ...oldSpeaker, name: "Jane Doe", name_source: "caption", name_frame_id: 42 }, windows: [], proposals: [], caption_spans: [span] });
  expect(parsed.speaker.name_source).toBe("caption");
  expect(parsed.caption_spans[0]?.shares).toEqual({ S1: 0.8, S2: 0.2 });
});
