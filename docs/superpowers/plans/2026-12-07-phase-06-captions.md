# Phase 6: Caption Names Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Read Bloomberg-style lower-third name captions from the video and make them speaker names, live, outranking transcript names.

**Architecture:** The speech service downloads audio and video in one muxed yt-dlp read, decodes audio as today and cropped frames once a second on a second ffmpeg output, and uses a local OCR reader to send a crop only when its text changes (`caption.frame`). The backend stores the crop, reads it with a vision model through the proxy, builds caption spans, and once diarization has settled names the voice that dominates each span.

**Tech Stack:** Python 3.10+ (pydantic, numpy, Pillow, rapidocr-onnxruntime, yt-dlp, ffmpeg), Node/TypeScript (express, pg, zod, vitest), Next.js frontend.

**Spec:** `docs/superpowers/specs/2026-12-07-caption-names-design.md`

## Global Constraints

- Branch `phase-06-captions`; clean commits; no Co-Authored-By or "Generated with" lines; `--no-ff` merge to main at the end.
- Tests only for logic that is easy to get wrong (gate, span building, dominance, precedence, source fallback); no fixtures or smoke scripts. QA is a manual walk.
- Backend tests: `cd backend && TEST_PG_PORT=5435 pnpm test`; type-check `pnpm type-check`. Speech tests: `cd speech && python -m pytest -q`. Frontend: `cd frontend && pnpm test && pnpm exec tsc --noEmit && pnpm lint`.
- snake_case on the wire. The frontend mirrors backend contracts by hand in `frontend/lib/api/schemas.ts`.
- Defaults (speech `SessionConfig`): `captions=True`, `caption_every_s=1.0`, `caption_region={x0:0,y0:0.55,x1:1,y1:0.875}`, `caption_masks=[]`, `caption_change=0.5`. Backend `CaptionConfig`: `captions=true`, `caption_share=0.7`, `caption_min_speech_s=3`, `caption_model="haiku"`, `caption_prompt="v1"`.
- Format string with video: `bv*[height<=720]+ba/ba`. OCR line confidence floor 0.6; tokens are runs of `A-Z0-9` of length >= 2. JPEG quality 80. Crop scaled to 1280 px wide assuming 16:9.
- A video failure never ends or stalls an audio session.

## Review Focus

1. A caption up while the host asks the next question: no dominant speaker, so no name and a stored rejected span. (Task 5 test.)
2. A dropped connection re-reads the stream from the top: frames already delivered must not be sent twice. (Task 2 test.)
3. A muxed read that fails (no video, yt-dlp error): the session continues audio-only. (Task 2 test.)
4. The transcript namer after a caption name lands: it must neither overwrite it nor keep spending calls on that speaker. (Task 5 tests on `setName` guard via `selectNameWindow` and `judgeProposals`.)
5. A replay of a session recorded before this phase (no `frames.jsonl`): runs as today with no caption events. (Task 2 test.)

---

### Task 1: Speech config, event and text gate

**Files:**
- Modify: `speech/src/speech/events.py`, `speech/pyproject.toml` (add `pillow>=10`, `rapidocr-onnxruntime>=1.3`)
- Create: `speech/src/speech/captions.py`
- Test: `speech/tests/test_captions.py`

**Interfaces:**
- Produces (events.py): `class Region(BaseModel): x0: float = 0.0; y0: float = 0.55; x1: float = 1.0; y1: float = 0.875` (validator: `0 <= x0 < x1 <= 1`, same for y). `SessionConfig` gains `captions: bool = True`, `caption_every_s: float = 1.0` (gt 0), `caption_region: Region = Region()`, `caption_masks: list[Region] = []`, `caption_change: float = 0.5`. `class CaptionFrame(BaseModel): type: Literal["caption.frame"] = "caption.frame"; t: float; ocr_text: str; jpeg_b64: str`, added to the `Event` union.
- Produces (captions.py):
  - `def tokens(text: str) -> frozenset[str]` — upper-case, runs of `[A-Z0-9]` of length >= 2.
  - `def changed(a: frozenset[str] | None, b: frozenset[str], threshold: float) -> bool` — True when `a is None`, or Jaccard(a, b) < threshold; two empty sets are not a change, empty vs non-empty is.
  - `class TextReader(Protocol): def read(self, rgb: np.ndarray) -> str` (lines joined by a space).
  - `class RapidReader` implements it with `rapidocr_onnxruntime.RapidOCR`, imported lazily in `__init__`, keeping lines with score >= 0.6.
  - `def mask(rgb: np.ndarray, region: Region, masks: list[Region]) -> np.ndarray` — copy of the crop with each mask (frame fractions) converted to crop pixels and filled black.
  - `def encode_jpeg(rgb: np.ndarray, quality: int = 80) -> bytes` (Pillow).
  - `class CaptionGate: __init__(self, reader: TextReader, change: float)`; `def offer(self, t: float, rgb: np.ndarray) -> tuple[float, str, bytes] | None` — reads text, returns `(t, text, jpeg)` when `changed(last_sent, tokens(text), change)`, and remembers what it sent.

- [ ] **Step 1: Write failing tests** in `test_captions.py`: `tokens("Arif Husain T.ROWE a")` == `{"ARIF","HUSAIN","ROWE"}`; `changed(None, frozenset(), 0.5)` is True; `changed(frozenset(), frozenset(), 0.5)` is False; `changed({"A1","B2"}, frozenset(), 0.5)` is True; `changed({"AB","CD","EF"}, {"AB","CD","EF","GH"}, 0.5)` is False (0.75); a `CaptionGate` with a fake reader returning `["", "", "TYLER KENDALL", "TYLER KENDALL", "TYLER KENDALL BREAKING", ""]` on six offers sends at offers 0, 2, 5 only; `mask` of an all-white crop with one mask covering the right half of the region blacks exactly that half; `Region(x0=0.5, x1=0.4)` raises `ValidationError`.
- [ ] **Step 2:** `cd speech && python -m pytest tests/test_captions.py -q` → FAIL (module missing).
- [ ] **Step 3:** Implement the events changes and `captions.py` as above.
- [ ] **Step 4:** `python -m pytest -q` → all pass (existing `test_events.py` too).
- [ ] **Step 5:** Commit `feat(speech): caption config, caption.frame event and the OCR text gate`.

### Task 2: Speech video read, recording, replay and session loop (native)

**Files:**
- Modify: `speech/src/speech/source.py`, `speech/src/speech/recorder.py`, `speech/src/speech/session.py`, `speech/src/speech/server.py`
- Modify: `speech/src/speech/captions.py` (feeds)
- Test: `speech/tests/test_source.py`, `speech/tests/test_session.py`

**Interfaces:**
- Consumes: Task 1 (`Region`, `CaptionFrame`, `CaptionGate`, `RapidReader`, `encode_jpeg`, `mask`).
- Produces (source.py):
  - `@dataclass(frozen=True) class VideoSpec: every_s: float; region: Region; width: int; height: int` with `@staticmethod for_region(every_s, region) -> VideoSpec` (width/height = even numbers nearest `1280*(x1-x0)` and `720*(y1-y0)`).
  - `ytdlp_pipe(url: str, live: bool, video: VideoSpec | None = None) -> Pipeline`. With video: format `bv*[height<=720]+ba/ba`; one ffmpeg with `-map 0:a` + the existing PCM output on stdout, and `-map 0:v? -vf fps=1/every_s,scale=1280:720,crop=… -f rawvideo -pix_fmt rgb24 pipe:3` on an `os.pipe()` passed with `pass_fds`. `Pipeline.video: BinaryIO | None`.
  - `read_pictures(stream: BinaryIO, spec: VideoSpec, emit: Callable[[float, np.ndarray], None]) -> None` — reads `width*height*3`-byte frames; frame n at `t = n * spec.every_s`.
  - `YoutubeSource.__init__` gains `video: VideoSpec | None = None, on_picture: Callable[[float, np.ndarray], None] | None = None`; `spawn` becomes `Callable[[str, bool, VideoSpec | None], Pipeline]`. A daemon thread runs `read_pictures` per read; pictures with `t <=` the last emitted t are dropped (reconnects read from the top). A read with video that delivered no audio frames turns video off for the rest of the session (one `logging.warning`). Edge reads stay audio-only.
- Produces (captions.py):
  - `class CaptionFeed(Protocol): def take(self, upto_t: float) -> list[CaptionFrame]`.
  - `class LiveCaptionFeed: __init__(self, gate: CaptionGate, region: Region, masks: list[Region])`; `push(t, rgb)` (from the picture thread) keeps only the newest pending crop; a worker thread runs `gate.offer` on it; `take(upto_t)` returns sent frames with `t <= upto_t`, oldest first; `close()` stops the worker.
  - `class ReplayCaptionFeed: __init__(self, directory: Path)` reads `frames.jsonl`; `take(upto_t)` returns stored crops as `CaptionFrame` with `t <= upto_t`.
- Produces (recorder.py): `write_crop(self, frame: CaptionFrame) -> None` writes `frames/<t:.3f>.jpg` and a `frames.jsonl` line `{t, file, ocr_text}`; `write_event` drops `jpeg_b64` from a `CaptionFrame`.
- Produces (session.py): `run_session(..., captions: CaptionFeed | None = None)`; after each audio frame, `for f in captions.take(clock.t)`: `recorder.write_crop(f)`, `yield record(f)`; at the end, `take(inf)` once more before `session.ended`.
- Produces (server.py): `build_source(start, data_root) -> tuple[Source, CaptionFeed | None]` — URL with `config.captions`: `LiveCaptionFeed(CaptionGate(RapidReader(), change), region, masks)` wired as `on_picture`; replay with `frames.jsonl` present and `config.captions`: `ReplayCaptionFeed`; otherwise None. A `RapidReader` that fails to load logs and leaves captions off.

- [ ] **Step 1: Failing tests.** `test_source.py`: a fake 3-arg spawn whose first read yields audio and pictures at t 0,1,2, then fails, second read yields pictures 0..4 → `on_picture` sees t 0,1,2,3,4 once each. A fake spawn whose video read yields no audio → the next spawn is called with `video=None` and audio frames flow. Existing tests updated to the 3-arg spawn. `test_session.py`: a fake feed returning a `CaptionFrame` at t=0.5 → the event comes after the first audio frame past 0.5 and before `session.ended`; a replay `build_source` on a directory with `audio.raw` and no `frames.jsonl` returns feed None.
- [ ] **Step 2:** `python -m pytest -q` → new tests FAIL.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** `python -m pytest -q` → all pass.
- [ ] **Step 5:** On the box (`../vps/monash.sh`), run the branch's speech code against `https://www.youtube.com/watch?v=QB5BNdBFujE` for ~3 min through a scratch script calling `run_session` with a fake transcriber; check `caption.frame` events and `frames/` contents.
- [ ] **Step 6:** Commit `feat(speech): video beside the audio, caption frames on text change, kept for replay`.

### Task 3: Backend storage and contracts

**Files:**
- Create: `backend/db/migrations/006_captions.sql`, `backend/src/repositories/captions.ts`
- Modify: `backend/src/contracts.ts`, `backend/src/repositories/speakers.ts`, `backend/src/repositories/diarization.ts`
- Test: `backend/test/captions-repo.test.ts`, `backend/test/speakers-repo.test.ts`

**Interfaces:**
- Migration 006: `caption_frames(id bigserial pk, session_id uuid fk, t float8, ocr_text text, image bytea, created_at)`; `caption_readings(id bigserial pk, session_id, frame_id bigint fk, call_id bigint fk null, kind text check in (person,headline,promo,other,none), name, title, text, created_at)`; `caption_spans(id bigserial pk, session_id, name text, title text, text text, t0, t1, first_frame_id bigint fk, shares jsonb, speaker_id text null, status text check (accepted,rejected), reason text, created_at)` with index `(session_id, t0)`; `speakers` add `name_source text check (transcript,caption)`, `name_frame_id bigint`; backfill `name_source='transcript' where name is not null`.
- contracts.ts: `SpeechEvent` gains `{ type: "caption.frame", t, ocr_text, jpeg_b64 }`, `export type CaptionFrameEvent`. `Speaker` gains `name_source: z.enum(["transcript","caption"]).nullable()`, `name_frame_id: z.number().nullable()`. `CaptionKind = z.enum(["person","headline","promo","other","none"])`. `CaptionSpan = { id, session_id, name, title: nullable, text, t0, t1, first_frame_id, shares: z.record(z.string(), z.number()), speaker_id: nullable, status: ProposalStatus, reason: nullable, created_at }`. `SpeakerDetail` gains `caption_spans: z.array(CaptionSpan)`. `CaptionConfig` (defaults in Global Constraints; `caption_share` min 0.5 max 1).
- captions.ts: `insertFrame(db, sessionId, { t, ocrText, image: Buffer }) -> Promise<{ id: number; t: number }>`; `frameImage(db, sessionId, frameId) -> Promise<Buffer | null>`; `insertReading(db, sessionId, { frameId, callId: number | null, kind, name, title, text }) -> Promise<void>`; `insertSpan(db, sessionId, NewSpan) -> Promise<CaptionSpan>`; `spansForSpeaker(db, sessionId, speakerId, limit = 20) -> Promise<CaptionSpan[]>` — spans whose `shares` has the key or whose `speaker_id` is the speaker or a label merged straight into it, newest first.
- speakers.ts: `COLUMNS` add `name_source, name_frame_id`. `setName` also requires `name_source is distinct from 'caption'` and writes `name_source='transcript', name_frame_id=null`. New `setCaptionName(db, sessionId, speakerId, { name, role, share, text, frameId }) -> Promise<Speaker | null>`: writes `name, role, name_confidence=share, name_quote=text, name_call_id=null, name_source='caption', name_frame_id` where `merged_into is null and (name_source is distinct from 'caption' or name_confidence < share)`. `inheritName`: the absorbed name wins when it is a caption name and the survivor's is not, or both have the same source and it is more confident; copies `name_source, name_frame_id` too.
- diarization.ts: `turnsInForce(db, sessionId, t0, t1) -> Promise<Turn[]>` — windows overlapping `[t0,t1]` with their turns, through `effectiveTurns`, clipped to the range; `latestWindow(db, sessionId) -> Promise<{ t0: number; t1: number } | null>`.

- [ ] **Step 1: Failing tests.** `speakers-repo.test.ts`: a transcript name at 0.9 is replaced by `setCaptionName` share 0.6; a later `setName` at 0.99 returns null and leaves the caption name; a second `setCaptionName` with a lower share returns null; `inheritName` from a caption-named label into a transcript-named survivor moves the caption name. `captions-repo.test.ts`: `spansForSpeaker` returns a rejected span whose shares include the speaker though `speaker_id` is null; `turnsInForce` with two overlapping windows returns the later window's turns for the overlap.
- [ ] **Step 2:** `TEST_PG_PORT=5435 pnpm test` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `TEST_PG_PORT=5435 pnpm test && pnpm type-check` → pass.
- [ ] **Step 5:** Commit `feat(backend): caption tables, caption names outrank transcript names`.

### Task 4: Vision call

**Files:**
- Modify: `backend/src/agents/llm-client.ts`, `backend/src/agents/structured.ts`
- Create: `backend/src/agents/prompts/caption/v1.md`, `backend/src/agents/caption.ts`
- Test: `backend/test/llm-client.test.ts`, `backend/test/caption.test.ts`

**Interfaces:**
- Consumes: Task 3 (`CaptionKind`, `captions.insertReading`).
- `LlmRequest.images?: { mediaType: "image/jpeg"; data: string }[]` (base64). With images the message content is the image blocks (`{type:"image",source:{type:"base64",media_type,data}}`) followed by `{type:"text",text:user}`; without, unchanged.
- `callStructured(deps, schema, window, input, images?: LlmRequest["images"])`; images go on every attempt; the stored `input` stays the text.
- Prompt `caption/v1` (frontmatter `step: caption`, `version: v1`, `model: haiku`): you see the lower third of a live TV news frame; return `kind` (`person` = one caption naming the person on screen, with optional title line; `headline` = a news headline or banner, even if it names someone; `promo` = programme or channel promotion; `other` = anything else with text, including two or more person captions; `none` = no caption); for `person`, `name` exactly as shown (fix letter case only), `title` (the line(s) under the name, or null), and `text` (all caption text); otherwise name and title null. Never name from a face or from knowledge. `{{schema}}` at the end.
- `CaptionOutput = z.object({ kind: CaptionKind, name: z.string().nullable(), title: z.string().nullable(), text: z.string().nullable() })`.
- `readCaption(deps: StructuredDeps, frame: { id: number; t: number; ocrText: string; jpegB64: string }) -> Promise<{ call: CallSummary | null; reading: Reading }>` where `Reading = { t: number; frameId: number; kind: CaptionKind; name: string | null; title: string | null; text: string | null }` (exported from `caption.ts`). Empty `ocrText` → no call, reading `kind: "none"`. A `person` answer without a name, or a failed call, is stored as `kind: "other"` / no reading row respectively, and returned as `kind: "other"`. Every reading with a call is stored with `insertReading`; `none` is stored with `callId: null`. The user text is `caption frame <id> at <mm:ss>; local OCR read: "<ocrText>"`.

- [ ] **Step 1: Failing tests.** `llm-client.test.ts`: a request with one image sends `messages[0].content` as `[image block, text block]`. `caption.test.ts` (fake LLM): empty OCR text makes no call and returns `none`; a `person` answer returns name and title and stores one reading with the call id.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** `TEST_PG_PORT=5435 pnpm test && pnpm type-check` → pass.
- [ ] **Step 5:** Commit `feat(backend): read caption crops with a vision model`.

### Task 5: Spans, dominance and precedence (pure) plus the transcript namer

**Files:**
- Create: `backend/src/pipeline/captions.ts`
- Modify: `backend/src/pipeline/naming.ts`
- Test: `backend/test/caption-pipeline.test.ts`, `backend/test/naming.test.ts`

**Interfaces:**
- Consumes: `Reading` (Task 4), `Turn`, `Speaker`.
- `nameKey(name: string): string` — lower case, whitespace collapsed, trimmed.
- `interface OpenSpan { key: string; name: string; title: string | null; text: string; t0: number; lastT: number; firstFrameId: number }`; `interface ClosedSpan extends OpenSpan { t1: number }`.
- `pushReading(open: OpenSpan | null, r: Reading): { open: OpenSpan | null; closed: ClosedSpan | null }` — a `person` reading with the same key extends `lastT`; any other reading closes the open span at `r.t` and opens a new one if it is a named `person`.
- `closeAt(open: OpenSpan, t: number): ClosedSpan` — `t1 = max(t, open.lastT)`.
- `speechSeconds(turns: Turn[], t0: number, t1: number): Record<string, number>` (clipped overlap per id).
- `judgeSpan(seconds: Record<string, number>, cfg: { caption_share: number; caption_min_speech_s: number }): { speakerId: string | null; shares: Record<string, number>; reason: string | null }` — shares rounded to 2 places; total below the minimum → reason `only 1.2 s of labelled speech`; top share below `caption_share` → reason `no dominant speaker: S2 0.55, S4 0.45` (descending).
- `captionVerdict(current: Speaker | undefined, share: number): string | null` — reject reason `keeps caption name <name> at <0.82>` when it already holds a caption name at an equal or higher share; else null.
- naming.ts: `selectNameWindow` no longer counts a speaker with `name_source === "caption"` as a candidate; `judgeProposals` rejects a proposal for such a speaker with reason `<id> has a caption name`; `renderNameWindow` shows `S2: Name, role (from caption)`.

- [ ] **Step 1: Failing tests** (`caption-pipeline.test.ts`): readings person "Arif Husain"@7, person "ARIF  HUSAIN"@9, headline@20 → one closed span 7–20, key `arif husain`; turns S2 0–15, S4 15–30 on span 5–25 → seconds `{S2:10,S4:10}` and `judgeSpan` reason `no dominant speaker: S2 0.5, S4 0.5`; S4 for 18 of 20 s → speakerId S4, share 0.9; 2 s total → `only 2.0 s of labelled speech`; `captionVerdict` with a caption name at 0.9 vs share 0.8 → reason. `naming.test.ts`: a caption-named speaker present in the window is not a candidate, and a proposal for it is rejected.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** tests and type-check pass.
- [ ] **Step 5:** Commit `feat(backend): caption spans, dominance and precedence`.

### Task 6: Captioner, wiring and routes (native)

**Files:**
- Create: `backend/src/ingest/captioner.ts`, `backend/src/routes/captions.routes.ts`
- Modify: `backend/src/ingest/session-runner.ts`, `backend/src/index.ts`, `backend/src/app.ts`, `backend/src/routes/speakers.routes.ts`
- Test: `backend/test/captioner.test.ts`

**Interfaces:**
- Consumes: Tasks 3–5.
- `interface Captioner { onFrame(e: CaptionFrameEvent): void; onWindow(): void; finish(): Promise<void> }`; `type CaptionerFactory = (input: { db; hub; sessionId; config: Record<string, unknown> }) => Captioner | null`; `captionerFactory(llm: LlmClient): CaptionerFactory` (null when `captions` is false).
- One promise queue per session: `onFrame` → `insertFrame` → `readCaption` → `pushReading`, closed span to pending → judge settled. `onWindow` → judge settled. A pending span is settled when `latestWindow().t0 > span.t1`. Judging: `turnsInForce` → ids resolved through `resolveId(speakers.list)` → `speechSeconds` → `judgeSpan` → `captionVerdict` → `setCaptionName` (null → rejected `speaker merged or named more strongly during the check`) → `insertSpan`; publish `speaker` on accept. `finish()` drains the queue, closes the open span at `latestWindow().t1`, judges everything pending.
- session-runner: deps gain `captioners?: CaptionerFactory`; built with the loops; `caption.frame` is appended to `events` as `{ type, t, ocr_text }` (no bytes); after `diar.turns` → `onWindow()`; `release` runs `finish()` detached with error logging.
- Routes: `GET /sessions/:id/caption-frames/:frameId` → `image/jpeg` or 404. Speaker detail adds `caption_spans: await captions.spansForSpeaker(...)`.

- [ ] **Step 1: Failing test** (`captioner.test.ts`, fake LLM answering person "Arif Husain"): frame at t=10, a window covering 0–60 with S3 speaking 5–40, a frame at t=30 with empty OCR, then a window with t0=40 → speaker S3 is named "Arif Husain" with `name_source` caption and one accepted span 10–30 is stored.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** all tests and type-check pass.
- [ ] **Step 5:** Commit `feat(backend): caption frames become speaker names once diarization settles`.

### Task 7: Frontend

**Files:**
- Modify: `frontend/lib/api/schemas.ts`, `frontend/lib/api/sessions.ts`, `frontend/components/session/speakers-panel.tsx`, `frontend/components/session/speaker-detail.tsx`
- Create: `frontend/app/api/sessions/[id]/caption-frames/[frameId]/route.ts`
- Test: `frontend/lib/api/schemas.test.ts`

**Interfaces:**
- Mirror `Speaker.name_source`/`name_frame_id` (both `.nullable().default(null)` so an older backend still parses), `CaptionSpan`, `SpeakerDetail.caption_spans` (`.default([])`).
- `captionFrame(id: string, frameId: number): Promise<Response>` in `sessions.ts`; the route streams the body with `content-type: image/jpeg` and `cache-control: private, max-age=86400`, 404 passthrough.
- A small "caption" marker beside a caption name in the speakers panel and drawer. Drawer section "Captions": per span the crop (`<img src="/api/sessions/:id/caption-frames/:first_frame_id">`, lazy), caption text, `mm:ss–mm:ss`, this speaker's share as a percent, and accepted or the reason. Follow the drawer's existing proposal list styling.

- [ ] **Step 1: Failing test:** `SpeakerDetail` parses a payload without `caption_spans` and a speaker without `name_source`; parses a span with shares.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** `pnpm test && pnpm exec tsc --noEmit && pnpm lint` pass.
- [ ] **Step 5:** Commit `feat(frontend): caption names and their frames in the speaker drawer`.

### Task 8: Docs and walk (native)

- [ ] Update `docs/PROGRESS.md` (phase 6 entry; on-screen names no longer deferred) and `docs/how-it-works.md` §9 (built, with the spike numbers). `docs/how-it-works.md` is untracked on main: edit it, leave it uncommitted, and say so.
- [ ] Walk on the box: start a session on `QB5BNdBFujE` through the deployed stack only after the user merges, or locally against the box's speech through a tunnel; record caption calls per minute, named speakers, rejected spans, and any wrong name, in `docs/phases/phase-06-captions.md`.
- [ ] Commit `docs: phase 6 notes`.
