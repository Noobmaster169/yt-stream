# Progress

Current phase: **4, names and polish**. Phases 1 to 3 are done (`docs/phases/`).

## Phases

1. Thinnest slice: ASR only, transcript under the video. Done 2026-09-23.
2. Speakers: windowed diarization, registry, turns, speakers panel. Done 2026-09-27.
3. Claims: extraction, evidence check, claims feed, audit drawer. Done 2026-09-28.
4. Names and polish: naming, merges, topics, delay slider, status bar. Current, not started.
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
- Names, roles and confidence columns come in phase 4.
- Overlapping speech is flattened by pyannote's exclusive view, so each word has one speaker by design.
- Nothing reads the `turns` table yet; it is audit data for the phase 3 drawer.
- A diarizer exception ends the whole session with an error, and ASR stops with it. Decide
  whether a failed window should be skipped instead, which needs a warning event.
- Backend tests default to Postgres on 5434. `TEST_PG_PORT` overrides it for when another
  local stack holds that port.
- Speaker history (timeline, talk totals) lives in the backend process only, which is fine
  while sessions are never resumed after a restart.
- The speaker palette cycles every 8 ids, so S1 and S9 share a colour; the id label still tells
  them apart.
- Within-window splits create extra speakers: when pyannote gives one voice two local speakers,
  the one-to-one rule makes the weaker one new even above the match threshold (S12 at 0.614,
  S13 at 0.831 in the phase 2 walk). Consider letting it fall back to the taken entry above the
  merge threshold.
- Production speech still runs phase 1 code until this branch is pushed to `main`; the push
  restarts it with diarization on and about 16 GB of GPU memory in use.
- The relabel flash compares stored speakers, not displayed ones: a word with no speaker is drawn
  in its neighbour's colour, and when a later window gives it another speaker its colour changes
  without a flash. Compare the folded, resolved ids of the segment before and after instead.
- The speaker side of the audit drawer (turn list, name proposals) waits for names in phase 4; the
  speakers panel's scores stand in.
- Session cost in the status bar needs a per-session total from the API; phase 4.
- Prompt names are not substituted into the window until phase 4 gives speakers names.
- A claim keeps the speaker its quote's line had at extraction time; a later relabel of that line
  does not re-attribute the claim. The drawer shows the window as it was.
- `llm_calls.input_tokens` is the proxy's uncached count and excludes cache reads, so the drawer shows
  single-digit input tokens for a 5 KB prompt. Store the cache read count too, or sum them.
- The extraction window after an outage can be 140 s long and take 19 s; a cap on the fresh part below
  `extract_max_s` would trade completeness for latency. Decide which the demo wants.
- A quote from the middle of a long same-speaker run carries the run's start time, not the word's.

- `auto-deploy.sh` fast-forwards the clone before it builds, so a build that fails or a run that dies
  leaves the clone at the target commit and the next cron run sees nothing to do. The 2026-09-28
  deploy of phase 3 died this way (the script overwrote itself, fixed since) and had to be finished
  by hand. Deploy from a marker of the last successful commit instead of the clone's HEAD.
