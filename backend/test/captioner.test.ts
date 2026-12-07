import { afterAll, expect, test } from "vitest";

import { fakeLlm } from "../src/agents/__fakes__/fake-llm";
import { CaptionConfig, type LiveEvent } from "../src/contracts";
import { closePool } from "../src/db";
import { createCaptioner } from "../src/ingest/captioner";
import { createHub } from "../src/realtime/hub";
import * as captions from "../src/repositories/captions";
import * as diarization from "../src/repositories/diarization";
import * as sessions from "../src/repositories/sessions";
import * as speakers from "../src/repositories/speakers";
import { inRollback } from "./db";

afterAll(closePool);

const arif = JSON.stringify({ kind: "person", name: "Arif Husain", title: "T. Rowe Price CIO", text: "ARIF HUSAIN T. ROWE PRICE CIO" });
const frame = (t: number, ocr: string) => ({ type: "caption.frame" as const, t, ocr_text: ocr, jpeg_b64: Buffer.from("jpeg").toString("base64") });

test("a caption span becomes the dominant speaker's name once a later window has settled it", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const seen: LiveEvent[] = [];
    const s = await sessions.create(tx, { sourceUrl: "https://www.youtube.com/watch?v=QB5BNdBFujE", sourceFile: null, config: {} });
    hub.subscribe(s.id, (e) => seen.push(e));
    await speakers.upsert(tx, s.id, { speakerId: "S3", firstSeenT: 5, lastSeenT: 40 });
    const llm = fakeLlm(arif);
    const captioner = createCaptioner({ db: tx, hub, sessionId: s.id, llm: llm.client, config: CaptionConfig.parse({}) });

    captioner.onFrame(frame(10, "ARIF HUSAIN T.ROWE PRICE CIO"));
    await diarization.insertWindow(tx, s.id, { t0: 0, t1: 60, gpuMs: 1, matches: [], turns: [{ t0: 5, t1: 40, speaker_id: "S3" }] });
    captioner.onWindow();
    captioner.onFrame(frame(30, ""));
    // The span 10..30 ended before this window starts, so its labels are final.
    await diarization.insertWindow(tx, s.id, { t0: 40, t1: 100, gpuMs: 1, matches: [], turns: [] });
    captioner.onWindow();
    await captioner.finish();

    const s3 = await speakers.get(tx, s.id, "S3");
    expect(s3).toMatchObject({ name: "Arif Husain", role: "T. Rowe Price CIO", name_source: "caption", name_confidence: 1 });
    const spans = await captions.spansForSpeaker(tx, s.id, "S3");
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({ name: "Arif Husain", t0: 10, t1: 30, speaker_id: "S3", status: "accepted", shares: { S3: 1 } });
    // One vision call for the crop with text, none for the empty one.
    expect(llm.requests).toHaveLength(1);
    expect(seen.map((e) => e.type)).toEqual(["call", "speaker"]);
  });
});
