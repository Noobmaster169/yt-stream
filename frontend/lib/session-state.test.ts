import { expect, test } from "vitest";

import type { Segment, Snapshot } from "./api/schemas";
import { applyEvent, initialState, setConnection } from "./session-state";

const session: Snapshot["session"] = {
  id: "s",
  source_url: null,
  source_file: "x.wav",
  video_id: null,
  status: "live",
  started_at: null,
  stopped_at: null,
  config: {},
  models: {},
  error: null,
  created_at: "2026-09-23T00:00:00.000Z",
};
const seg = (id: number, t0: number, text = "x"): Segment => ({ id, session_id: "s", t0, t1: t0 + 1, text, words: [] });
const snapshot: Snapshot = { session, segments: [seg(1, 0), seg(2, 5)], health: null, seq: 2 };

test("initial state comes from the snapshot, connecting", () => {
  const state = initialState(snapshot);
  expect(state.segments.map((s) => s.id)).toEqual([1, 2]);
  expect(state.connection).toBe("connecting");
  expect(state.seq).toBe(2);
});

test("a segment is inserted in time order and replaced by id", () => {
  let state = initialState(snapshot);
  state = applyEvent(state, { seq: 3, type: "segment", data: seg(3, 2.5) });
  expect(state.segments.map((s) => s.t0)).toEqual([0, 2.5, 5]);
  state = applyEvent(state, { seq: 4, type: "segment", data: seg(3, 2.5, "corrected") });
  expect(state.segments).toHaveLength(3);
  expect(state.segments[1]?.text).toBe("corrected");
  expect(state.seq).toBe(4);
});

test("health and session events replace their slot", () => {
  let state = initialState(snapshot);
  state = applyEvent(state, { seq: 3, type: "health", data: { t: 1, lag_s: 2, gpu_ms_asr: 3, buffer_s: 4, received_at: "now" } });
  expect(state.health?.lag_s).toBe(2);
  state = applyEvent(state, { seq: 4, type: "session", data: { ...session, status: "degraded" } });
  expect(state.session.status).toBe("degraded");
});

test("a snapshot event replaces everything but the connection", () => {
  let state = setConnection(initialState(snapshot), "open");
  state = applyEvent(state, { seq: 9, type: "snapshot", data: { ...snapshot, segments: [seg(7, 30)], seq: 9 } });
  expect(state.segments.map((s) => s.id)).toEqual([7]);
  expect(state.seq).toBe(9);
  expect(state.connection).toBe("open");
});
