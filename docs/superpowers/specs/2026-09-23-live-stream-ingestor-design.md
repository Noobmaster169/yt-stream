# Live stream ingestor: design

Date: 2026-09-23. Status: approved in conversation, awaiting written review.

## 1. Purpose

Point the system at one live YouTube stream (the first target is Bloomberg Live,
`https://www.youtube.com/watch?v=QB5BNdBFujE`) and watch, in real time, what is being
said, by whom, and what claims they make. The deliverable is a terminal-style
dashboard: the live video beside a rolling transcript, a speaker registry, a feed of
extracted claims, and an audit drawer that explains every one of them.

Priorities, in order:

1. **Signal.** Extract claims from the stream as it happens: who said it, which
   topics it touches, its polarity where one applies, and the verbatim quote.
2. **Auditability.** No black box. Every claim points at the transcript window and
   the model call that produced it. Every speaker label points at the diarization
   window and the similarity scores that assigned it. If something is wrong, the
   dashboard shows why; if something is right, it shows why too.
3. **Demo.** The dashboard is how the above is seen. It is a prototype, not a product.

Out of scope: accuracy research with labelled data, voice enrollment across
sessions, more than one live session at a time, our own video re-streaming,
drag-and-drop panel layout.

## 2. Success criteria

- The Bloomberg stream plays in the page and the transcript trails the audio we
  ingest by 15 to 30 seconds.
- Speakers keep the same id across diarization windows; a speaker who is named in
  the conversation gets that name with a quote behind it, and earlier claims by that
  speaker pick up the name retroactively.
- Claims appear within about a minute of being spoken, each with a quote that is a
  verbatim substring of the transcript window, and clicking one shows the full call.
- A session can be replayed from its stored audio with different settings and
  compared side by side with the original.

## 3. Architecture

Three services plus Postgres and the LLM proxy, one compose stack on the Monash GPU
box (RTX A5000, 24 GB). The shape and rules follow the `retina` repo.

```
YouTube live ──HLS──▶ speech (Python, GPU) ──WebSocket events──▶ backend (TypeScript)
                                                                    │  ▲
                                                             Postgres  llm-proxy
                                                                    │
                                                              SSE ──▼── frontend (Next.js) ◀── YouTube embed
```

- `speech/` owns the audio loop: ingest, ASR, windowed diarization, the speaker
  registry. No database, no LLM. Emits typed events.
- `backend/` owns memory and judgement: persists every event, runs claim
  extraction and speaker naming through the proxy, stores every model call, runs
  the evidence check, serves REST and SSE.
- `frontend/` renders. No business logic; anything computed comes from the API.
- `proxy/` is retina's `llm-proxy`, copied unchanged: Anthropic wire over `claude -p`.

**Why three.** The GPU work must be Python; the LLM, contract and persistence side is
already solved in TypeScript in retina; the seams match the failure modes to audit.
A wrong claim is explained by the backend's stored window and call. A wrong speaker
is explained by the speech service's window and match scores. Each can be replayed
without the other.

### 3.1 Sessions

A session is one ingestion of one stream. `POST /sessions` with a URL creates the
row, opens a WebSocket to speech with the session id, URL and config, and from then
on speech pushes and the backend persists. `POST /sessions/:id/stop` closes the
socket. Sessions are never deleted. Status: `starting | live | degraded | stopped`.

### 3.2 One clock

Speech stamps every event with `t`, seconds since the first decoded audio sample of
the session, and records `started_at` (wall clock, UTC) once in `session.started`.
Wall time of any artifact is `started_at + t`. Words, turns, calls and claims all
carry `t`, so any two can be joined by time regardless of which window produced them.
Reconnections after an HLS manifest expiry continue the same clock.

### 3.3 Events, speech to backend

Every message is JSON, validated by pydantic on the way out and zod on the way in.

| Event | Payload | When |
| --- | --- | --- |
| `session.started` | `started_at, source_url, models {asr, segmentation, embedding}, config` | once |
| `asr.segment` | `t0, t1, text, words: [{w, t0, t1, p}]` | per ASR chunk, about every 5 to 10 s of speech |
| `diar.turns` | `window {t0, t1}, turns: [{t0, t1, speaker_id}], matches: [{local, scores: {speaker_id: cos}}]` | per diarization window |
| `speaker.new` | `speaker_id, first_seen_t` | when the registry creates one |
| `speaker.merged` | `from, into` | when the registry merges two |
| `health` | `t, lag_s, gpu_ms_asr, gpu_ms_diar, buffer_s` | every few seconds |
| `session.ended` | `reason (stopped, source_ended, error), message` | last message before speech closes the socket |

Turns inside a window's overlap with the previous window replace the previous
window's turns for that region. The backend keeps the latest verdict for any instant
and keeps the superseded rows.

### 3.4 Failure isolation

- Speech dies: backend marks the session `degraded`, keeps serving stored data, the
  status bar shows the last event time.
- Proxy fails: transcript keeps flowing; the failed call is stored and shown in the
  claims panel.
- Backend dies: speech sees the closed socket and stops. Persisted data survives;
  the unpersisted tail is lost, which is acceptable for a prototype.

## 4. Speech service

Python 3.11 or later, faster-whisper 1.2, pyannote.audio 4.0, torch 2.8 with CUDA 12.8:
the `diarize` conda env already on the box, proven by the batch pipeline at
`~/diarize-dev`. Phase 1 runs in that env directly; the container comes in phase 5.

**Interface.** WebSocket `/sessions`: the first message from the backend is
`{ session_id, url | file, speed, config }`; after that only speech sends.
`GET /healthz` reports whether models are loaded. A per-session scratch directory
`data/<session_id>/` holds `audio.raw` (16 kHz mono s16le, appended as decoded),
`events.jsonl` (every event sent) and `diar_log.jsonl` (every window's match scores).
That directory is what makes a session replayable.

**Audio loop.** `yt-dlp -g -f bestaudio/best` resolves the HLS manifest.
`ffmpeg -i <manifest> -ac 1 -ar 16000 -f s16le -` streams PCM to stdout, read in 1 s
frames. On ffmpeg exit or manifest expiry (roughly every 6 hours), re-resolve and
reconnect, continuing the same clock. Frames go to a ring buffer and to `audio.raw`.
With `file` instead of `url`, the same loop reads the file and paces it at `speed`
times real time (1.0 replays live, 0 means as fast as possible).

**ASR.** faster-whisper `large-v3`, CUDA, float16, `condition_on_previous_text=False`,
`word_timestamps=True`, language `en`. Audio accumulates and is cut at the first
VAD silence after 5 s, hard cut at 15 s. Word times are chunk-relative plus the chunk
offset. No forced alignment in the live path: it would add a model and latency, and
faster-whisper word times are sufficient to assign speakers. This is a deliberate
downgrade from the batch pipeline.

**Diarization.** Every `step` s (default 10) take the last `window` s (default 60)
from the ring buffer and run pyannote's segmentation and embedding models directly
(not the full pipeline, since clustering is ours):

1. Segmentation gives local speaker activity over the window.
2. One embedding per local speaker from its active frames; local speakers with under
   1.5 s of speech in the window are skipped as unreliable.
3. Each embedding is matched by cosine similarity against the session's **speaker
   registry**. At or above `match_threshold` (default 0.6) the global id is reused
   and the embedding folded into that speaker's running centroid; below it a new
   global speaker is created and `speaker.new` emitted.
4. `diar.turns` is emitted for the window with global ids and the full score matrix.

Registry entry: `{ speaker_id, centroid, n_embeddings, first_seen_t, last_seen_t }`.
Every `merge_every` s (default 120) a pass merges any two entries whose centroids
are closer than `merge_threshold` (default 0.75 similarity), keeping the older id and
emitting `speaker.merged`. This heals over-segmentation early in a stream. Thresholds,
window, step and the minimum speech duration are all in the session config, so they
change between runs without a deploy.

**Tests.** Table-driven, no GPU: chunk cutting, registry matching, merging, overlap
replacement, clock continuity across reconnects. One integration test (GPU, opt in)
runs the loop on a 3 minute WAV fixture with a fake stream and checks the speaker
count and a monotonic clock.

**Budget.** large-v3 float16 is about 3 GB VRAM, pyannote under 1 GB. One session
uses a fraction of the card.

## 5. Backend

TypeScript strict, Express, `pg`, zod, pino, vitest. Retina's layout trimmed:

```
backend/src/
  routes/         HTTP + SSE, thin
  ingest/         the speech WebSocket client, one per live session
  pipeline/       pure: word assignment, window text, evidence check, dedupe context
  agents/         extract/, name/, structured.ts, prompts/<step>/<version>.md
  repositories/   all SQL, one per aggregate
  realtime/       per-session event ring + SSE fan-out
  contracts.ts    request/response types, mirrored by hand as zod in the frontend
  config.ts       the only reader of process.env
  llm.ts, llm-wire.ts, lib/errors.ts   copied from retina
```

Rules carried over from retina: zod at every boundary, no SQL outside repositories,
`RetryableError` / `TerminalError` / `UpstreamError`, never swallow an error, files
under 200 lines, no `any`, functions over classes, no emoji, no em dashes.

### 5.1 Schema

Forward-only SQL migrations under `backend/db/migrations/`, applied by retina's
`migrate.mjs`. Expand only; no destructive statement anywhere in the repo.

| Table | Columns |
| --- | --- |
| `sessions` | id, source_url, source_file, status, started_at, stopped_at, config jsonb, models jsonb, replay_of (nullable session id) |
| `segments` | id, session_id, t0, t1, text, words jsonb (each word: w, t0, t1, p, speaker_id nullable) |
| `speakers` | session_id, speaker_id, first_seen_t, last_seen_t, merged_into nullable, name nullable, role nullable, name_confidence, name_call_id, name_quote |
| `turns` | id, session_id, t0, t1, speaker_id, window_t0, window_t1, matches jsonb, superseded_by_window nullable |
| `llm_calls` | id, session_id, step (`extract` or `name`), prompt_version, model, window_t0, window_t1, input text, output text, parsed jsonb, input_tokens, output_tokens, cost_usd, latency_ms, error nullable, created_at |
| `claims` | id, session_id, call_id, speaker_id nullable, t0, t1, claim, topics text[], polarity (`bullish`, `bearish`, `neutral`, `none`), quote, quote_verified, status (`ok`, `unverified`, `duplicate`), created_at |
| `events` | id, session_id, seq, type, payload jsonb, received_at (the raw feed, for replay and debugging) |

### 5.2 Word to speaker assignment

Pure function: for each word, the turn with maximum time overlap, `null` when none.
Run on every `asr.segment` against the latest turns, and re-run for every segment
whose range a new `diar.turns` window touched. Re-assigned segments are re-pushed to
SSE so the transcript can correct itself in place.

### 5.3 Extraction

Every `extract_interval` s (default 30) in the backend, per live session:

1. Build the window: speaker-attributed lines since the last extraction plus a
   `context_tail` s (default 60) of earlier lines, formatted as
   `[mm:ss S3] text`, with names substituted where known.
2. Prepend the last `dedupe_n` claims (default 20) as "already extracted".
3. Call the proxy via `structured.ts` with the prompt at
   `agents/prompts/extract/v1.md` and a zod schema:
   `claims: [{ claim, topics: string[], polarity, quote }]`.
4. **Evidence check** (pure): the quote, whitespace-normalised, must be a substring
   of the window text. When found, `speaker_id`, `t0` and `t1` are inferred from the
   line the quote sits in, so the model never chooses who spoke. When not found the
   claim is stored with `quote_verified=false`, `status=unverified`, speaker and
   time null. Nothing is dropped: seeing what failed is the point.
5. Store the call (always, including failures) and the claims; push `claims.new`.

Model: `sonnet` by default, per-session override in config.

### 5.4 Naming

Every `name_interval` s (default 60), for each active speaker without a name (or
with confidence below `name_floor`, default 0.7): send the transcript around that
speaker's turns and ask for `{ speaker_id, name, role, confidence, quote }`. Same
evidence check on the quote. Accepted at or above the floor, stored on `speakers` with
the call id and quote; a later higher-confidence proposal replaces it and the earlier
one stays in `llm_calls`. On `speaker.merged` the survivor keeps the higher-confidence
name. Model: `haiku` by default. Prompt at `agents/prompts/name/v1.md`.

### 5.5 Realtime and HTTP

`GET /sessions/:id/events` is SSE. On connect it sends a `snapshot` (session, speakers,
last 200 segments, last 50 claims), then live events: `segment`, `segment.updated`,
`turns`, `speaker`, `claims.new`, `call`, `health`, `session`. Events carry a
per-session `seq`; reconnects send `Last-Event-ID` and are served from an in-memory
ring of the last 1000 events, or told to refetch the snapshot.

REST, bearer `API_SHARED_SECRET` on every route:

- `POST /sessions { url | file, config? }`, `POST /sessions/:id/stop`
- `GET /sessions`, `GET /sessions/:id` (snapshot)
- `GET /sessions/:id/transcript?from&to`, `GET /sessions/:id/claims?from&to`
- `GET /sessions/:id/topics?from&to` (counts per topic, computed here not in the UI)
- `GET /sessions/:id/speakers/:sid` (registry entry, turns, name proposals, match scores)
- `GET /calls/:id` (prompt, response, parse result, tokens, cost)
- `GET /sessions/:id/compare/:other` (speakers and claims of two sessions aligned by t)

### 5.6 Tests

Table-driven: assignment, evidence check, window building, dedupe context, SSE ring.
Loop tests with a fake `LlmClient` and a fake speech socket replaying a recorded
`events.jsonl`. Repository tests in rolled-back transactions against the compose
Postgres, database `yt_stream_test`, guarded like yt-engine's `test-guard`.

## 6. Frontend

Next.js 16, Tailwind, zod, SWR, one `EventSource` per session page. Dark, dense,
terminal feel, monospace numerals. Fixed panel layout on wide screens:

```
┌──────────────────────────────┬───────────────────────────────┐
│  VIDEO (YouTube embed)       │  CLAIMS FEED                  │
├──────────────────────────────┤                               │
│  SPEAKERS                    ├───────────────────────────────┤
│                              │  TOPICS (last 10 min)         │
├──────────────────────────────┴───────────────────────────────┤
│  TRANSCRIPT                                                  │
├──────────────────────────────────────────────────────────────┤
│  status bar: t │ lag per stage │ cost │ speech/proxy state   │
└──────────────────────────────────────────────────────────────┘
```

- **Transcript**: one line per turn, colour per speaker id, name substituted when
  known, reassigned words re-render in place with a brief flash, auto-scroll that
  pauses when scrolled up. Each line shows `t` and wall time.
- **Claims feed**: newest first: time, speaker, polarity glyph, topics, claim, quote.
  Unverified claims shown dimmed with a marker. Click opens the audit drawer.
- **Audit drawer**, claim: the window text with the quote highlighted, prompt
  version, raw output, parse result, tokens, cost, latency, the prior claims given as
  context. Speaker: name proposals with quotes and confidences, turn list, per-window
  similarity scores against the other speakers.
- **Speakers**: id, name or unnamed, role, confidence, talk time, active-now dot,
  merges.
- **Topics**: counts for the last 10 minutes from the API.
- **Status bar**: stream `t`, per-stage lag from health events, session cost, speech
  and proxy connection state; red when degraded.
- **Delay slider**: shifts the transcript display by N s so it can be lined up with
  the embed by eye. The embed sits at YouTube's live edge, itself 20 to 30 s behind
  reality, and our transcript trails the audio we pull by another 15 to 30 s, so the
  two can be off either way by tens of seconds. Accepted for the prototype.
- **Home**: session list plus a URL input to start one. **Compare**: two sessions
  side by side, aligned by `t`.

Every API response is parsed with zod in `lib/api/`; no business logic in the UI.

## 7. Repo, ports, deployment

```
yt-stream/
  speech/      Python 3.11+, pyproject, Dockerfile on a CUDA base (phase 5)
  backend/     TS, Express, pg, vitest; compose.local.yaml for postgres + llm-proxy
  proxy/       copied from retina, proxy.yaml trimmed to sonnet, haiku, test
  frontend/    Next.js 16
  deploy/      compose.yaml for the box, auto-deploy script, runbook
  docs/        this spec, PROGRESS.md, phases/
```

Ports, chosen to avoid the retina (8091, 4001, 5433) and yt-engine (8090, 5432)
stacks on the box: backend 8092, speech 8100, Postgres 5434, proxy 4002. Nothing but
the backend (via ngrok) is reachable off the box.

**Development.** Backend, frontend and Postgres locally; speech on the box in the
`diarize` env (or its container) with port 8100 tunnelled over SSH.

**Deployment.** Whole stack under compose on the box. Speech runs as a GPU container;
the box's Docker default runtime is already nvidia. Model weights (`HF_TOKEN` for the
gated pyannote model) live in a named volume. The proxy logs in with
`CLAUDE_CODE_OAUTH_TOKEN`. Frontend on Vercel reaching the backend through ngrok, as
retina does; retina's deploy scripts are copied, not shared.

## 8. Evaluation: replay and compare

There is no labelled dataset; the tool for "is it working, and why" is replay. Every
session keeps `audio.raw`, so any live session can be re-run as a new session with
`replay_of` set, with different thresholds, prompt version or model, and the two are
compared on the compare page by stream time. A 10 minute Bloomberg recording is
checked in under `speech/tests/fixtures/` as the standard fixture, and one smoke
script starts the stack against it and asserts a claim arrives within 90 s.

## 9. Build order

Each phase is a branch, with an exit checklist in `docs/phases/` and `PROGRESS.md`
saying which is current.

1. **Thinnest slice.** Speech does ASR only; backend stores segments and events;
   the page shows the transcript under the embed. Proves ingest, the clock, the
   socket, SSE, the schema runner.
2. **Speakers.** Windowed diarization, registry, turns, word assignment, speakers
   panel, match scores visible.
3. **Claims.** Extraction, evidence check, `llm_calls`, claims feed, audit drawer.
4. **Names and polish.** Naming, merges, topics panel, delay slider, status bar.
5. **Replay and deploy.** File input and pacing, compare page, compose on the box,
   ngrok, Vercel, runbook.
