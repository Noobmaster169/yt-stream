import { expect, test } from "vitest";

import { CreateSessionBody, LiveEvent, SpeechEvent } from "../src/contracts";

test("SpeechEvent parses what speech sends and rejects the rest", () => {
  const segment = SpeechEvent.parse({ type: "asr.segment", t0: 1, t1: 2, text: "hi", words: [{ w: "hi", t0: 1, t1: 2, p: 0.9 }] });
  expect(segment.type).toBe("asr.segment");
  const ended = SpeechEvent.parse({ type: "session.ended", reason: "error" });
  expect(ended.type === "session.ended" && ended.message).toBe("");
  expect(SpeechEvent.safeParse({ type: "diar.turns" }).success).toBe(false);
});

test("CreateSessionBody needs exactly one of url or file", () => {
  expect(CreateSessionBody.safeParse({ url: "https://youtube.com/watch?v=QB5BNdBFujE" }).success).toBe(true);
  expect(CreateSessionBody.safeParse({ file: "/data/x.wav", speed: 0 }).success).toBe(true);
  expect(CreateSessionBody.safeParse({}).success).toBe(false);
  expect(CreateSessionBody.safeParse({ url: "https://a.b", file: "x" }).success).toBe(false);
  expect(CreateSessionBody.safeParse({ url: "nope" }).success).toBe(false);
});

test("LiveEvent discriminates on type", () => {
  const parsed = LiveEvent.parse({
    seq: 3,
    type: "health",
    data: { t: 1, lag_s: 2, gpu_ms_asr: 3, buffer_s: 4, received_at: "2026-09-23T00:00:00.000Z" },
  });
  expect(parsed.type).toBe("health");
  expect(LiveEvent.safeParse({ seq: 1, type: "segment", data: {} }).success).toBe(false);
});
