# Progress

Current phase: **2, speakers**. Phase 1 is done (`docs/phases/phase-01-thinnest-slice.md`).

## Phases

1. Thinnest slice: ASR only, transcript under the video. Done 2026-09-23.
2. Speakers: windowed diarization, registry, turns, speakers panel. Current, not started.
3. Claims: extraction, evidence check, claims feed, audit drawer. Not started.
4. Names and polish: naming, merges, topics, delay slider, status bar. Not started.
5. Replay and deploy: file input, compare page, compose on the box. Not started.

## Deployed

Since 2026-09-23 the api runs on the Monash box behind `https://antiques-hazelnut-footman.ngrok-free.dev`
with speech on the same box's GPU; `deploy/README.md` is the runbook. A push to `main` reaches
the box within three minutes. The frontend is a Vercel project pointed at that URL.

## Deferred

Anything found outside the current phase's scope is written here, not built.

- `lag_s` is negative because ffmpeg starts from the HLS backlog and reads it faster than real
  time; decide what lag should mean, and consider `-live_start_index -1` or the HLS program
  date time as the reference.
- The SSE stream stays open, sending only pings, after a session stops; close it on a
  terminal status.
- Starlette's TestClient warns that using `httpx` is deprecated and asks for `httpx2`; move
  the speech tests over when upgrading.
- Speech logs an unhandled `WebSocketDisconnect` traceback on stop, when it sends
  `session.ended` after the backend has closed the socket; catch it.
