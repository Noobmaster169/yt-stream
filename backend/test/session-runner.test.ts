import { afterAll, expect, test } from "vitest";

import type { LiveEvent, SpeechEvent } from "../src/contracts";
import { closePool } from "../src/db";
import { fakeSpeech } from "../src/ingest/__fakes__/fake-speech";
import { createSessionRunner } from "../src/ingest/session-runner";
import { createHub } from "../src/realtime/hub";
import * as events from "../src/repositories/events";
import * as segments from "../src/repositories/segments";
import * as sessions from "../src/repositories/sessions";
import { inRollback } from "./db";

afterAll(closePool);

const URL = "https://www.youtube.com/watch?v=QB5BNdBFujE";

const started: SpeechEvent = {
  type: "session.started",
  session_id: "x",
  started_at: "2026-09-23T10:00:00.000Z",
  source: { url: URL },
  models: { asr: "large-v3" },
  config: {},
};
const segment: SpeechEvent = { type: "asr.segment", t0: 0, t1: 1.2, text: "hello", words: [{ w: "hello", t0: 0, t1: 1.2, p: 0.9 }] };
const health: SpeechEvent = { type: "health", t: 1.2, lag_s: 3, gpu_ms_asr: 500, gpu_ms_diar: 0, buffer_s: 0.5 };

test("a live session stores every event, the segment, and publishes in order", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const seen: LiveEvent[] = [];
    const speech = fakeSpeech([started, segment, health, { type: "session.ended", reason: "source_ended", message: "" }]);
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: { speed: 2 } });
    hub.subscribe(created.id, (e) => seen.push(e));

    await runner.start(created.id);
    await speech.done;

    expect(speech.starts[0]).toEqual({ session_id: created.id, url: URL, file: undefined, speed: 2, config: { speed: 2 } });
    expect(seen.map((e) => e.type)).toEqual(["session", "segment", "health", "session"]);
    expect((await events.list(tx, created.id)).map((e) => e.type)).toEqual(["session.started", "asr.segment", "health", "session.ended"]);
    const stored = await segments.list(tx, created.id, {});
    expect(stored[0]?.text).toBe("hello");
    expect(stored[0]?.words[0]?.speaker_id).toBeNull();
    const final = await sessions.get(tx, created.id);
    expect(final?.status).toBe("stopped");
    expect(final?.models).toEqual({ asr: "large-v3" });
    expect(hub.latest(created.id, "health")?.data).toMatchObject({ t: 1.2, lag_s: 3 });
    expect(runner.live()).toEqual([]);
  });
});

test("a session that speech ends with an error is stopped and keeps the message", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const speech = fakeSpeech([started, { type: "session.ended", reason: "error", message: "yt-dlp failed" }]);
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });

    await runner.start(created.id);
    await speech.done;

    const final = await sessions.get(tx, created.id);
    expect(final?.status).toBe("stopped");
    expect(final?.error).toBe("yt-dlp failed");
    expect(final?.stopped_at).not.toBeNull();
  });
});

test("marks the session degraded when speech closes unexpectedly", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const speech = fakeSpeech([started], { closeAfter: false });
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    await runner.start(created.id);
    await speech.done;
    expect((await sessions.get(tx, created.id))?.status).toBe("live");
    expect(runner.live()).toEqual([created.id]);

    await speech.drop("socket reset");
    expect((await sessions.get(tx, created.id))?.status).toBe("degraded");
    expect(runner.live()).toEqual([]);
  });
});

test("stop closes the link and the session ends stopped, not degraded", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const speech = fakeSpeech([started], { closeAfter: false });
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    await runner.start(created.id);
    await speech.done;
    const stopped = await runner.stop(created.id);
    expect(stopped.status).toBe("stopped");
    await speech.closed;
    expect((await sessions.get(tx, created.id))?.status).toBe("stopped");
  });
});

test("start fails loudly and marks degraded when speech is unreachable", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const runner = createSessionRunner({
      db: tx,
      hub,
      connect: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    await expect(runner.start(created.id)).rejects.toThrow(/ECONNREFUSED/);
    expect((await sessions.get(tx, created.id))?.status).toBe("degraded");
  });
});

test("start of an unknown session is a terminal error", async () => {
  await inRollback(async (tx) => {
    const runner = createSessionRunner({ db: tx, hub: createHub(10), connect: fakeSpeech([]).connector });
    await expect(runner.start("00000000-0000-0000-0000-000000000000")).rejects.toThrow(/not found/);
  });
});

test("numbering resumes after the last stored event", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const speech = fakeSpeech([started], { closeAfter: false });
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    await events.append(tx, created.id, 1, "health", { t: 1 });
    await events.append(tx, created.id, 2, "health", { t: 2 });

    await runner.start(created.id);
    await speech.done;

    const stored = await events.list(tx, created.id);
    expect(stored.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(stored[2]?.type).toBe("session.started");
  });
});

test("events after stop are ignored", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const speech = fakeSpeech([started], { closeAfter: false });
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    await runner.start(created.id);
    await speech.done;
    await runner.stop(created.id);

    await speech.emit(segment);
    await speech.emit(started);

    expect((await sessions.get(tx, created.id))?.status).toBe("stopped");
    expect(await segments.list(tx, created.id, {})).toEqual([]);
    expect((await events.list(tx, created.id)).map((e) => e.type)).toEqual(["session.started"]);
  });
});

test("concurrent starts share one link", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const speech = fakeSpeech([started], { closeAfter: false });
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });

    const first = runner.start(created.id);
    const second = runner.start(created.id);
    await Promise.all([first, second]);
    await speech.done;

    expect(speech.starts).toHaveLength(1);
    expect(runner.live()).toEqual([created.id]);
  });
});
