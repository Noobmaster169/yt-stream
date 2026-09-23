# Phase 1: thinnest slice

Plan: `docs/superpowers/plans/2026-09-23-phase-01-thinnest-slice.md`.

## Scope

Speech does ASR only; backend stores segments and events; the page shows the transcript
under the embed. Proves ingest, the clock, the socket, SSE, the schema runner.

## Exit checklist

- [x] `pytest` green in `speech/`, no GPU needed.
- [x] `pnpm test` and `pnpm type-check` green in `backend/` and `frontend/`.
- [x] Speech runs on the box in the `diarize` env; `GET /healthz` answers.
- [x] A session started from the dashboard against the Bloomberg live URL shows
      transcript lines within 60 s, and lines keep arriving for 10 minutes.
- [x] Killing the speech process turns the status bar red and the stored transcript stays readable.
- [x] Reloading the page refills the transcript from the snapshot and resumes live.
- [x] `data/<session_id>/audio.raw` and `events.jsonl` exist on the box for that session.
- [ ] `docs/PROGRESS.md` updated, everything committed on `main`.
      PROGRESS is updated and everything is committed, but on the branch
      `phase-01-thinnest-slice`; the merge to `main` is still to do.

The walk was done on 2026-09-23 without a browser: the session was started with
`POST /sessions` (the same call the dashboard form makes), the page was fetched with curl, and
the status was read from `GET /sessions/<id>` and the SSE stream.

## Observed

Bloomberg live (`QB5BNdBFujE`), speech on the box with `large-v3`, backend and frontend local.

- First segment: 12.3 s after the POST (13:46:19.4 to 13:46:31.8 UTC), model already loaded.
  After a speech restart with the model not yet loaded, 8.5 s.
- `lag_s` is negative throughout: -2.0 to -12.1 s over 48 health frames. The first four
  minutes ran -2 to -11, the rest -5.7 to -12.1, with no growing trend. `buffer_s` stayed 0.
  Negative means the audio clock runs ahead of wall time since the session started: ffmpeg
  starts from the HLS backlog and reads it faster than real time.
- ASR per chunk (`gpu_ms_asr`): 600 to 940 ms for a 15 s speech chunk, mean 552 ms over all
  chunks; 21 to 38 ms for chunks that were music or silence.
- Segments: 4 at minute 1, 19 at minute 5, 41 at minute 10 (43 at minute 11). About four
  per minute, 15 s chunks.
- Killing speech: the backend logged one warn line (`speech closed the socket while the
  session was live`, reason `close 1012`) 0.33 s after the kill was issued, the SSE `session`
  frame with `degraded` followed at 0.35 s, and `GET /sessions/<id>` showed `degraded` on the
  first poll. The transcript endpoint still returned all 44 segments and the page still
  rendered them.
- Reload: the session page HTML contained the latest segment text. A stream opened with no
  `Last-Event-ID`, or with one above the last seq, starts with a `snapshot`. A stream opened
  with an old `Last-Event-ID` still inside the ring (1000 events) replays from the ring
  instead, as designed.
- Stop: `POST /sessions/<id>/stop` answered `stopped` and `GET /health` showed `live: []`.
- On the box `audio.raw` grew 640000 bytes in about 20 s (16 kHz s16 mono), reaching
  21.7 MB after 11 minutes; `events.jsonl` was written alongside.
- Browser pass (headless Chromium, final review): Ingest from the home form landed on `/session/<id>` with the embed, transcript lines appeared within 5 s and kept arriving for 90 s (`browser-live.png`); killing speech on the box turned the pill red `degraded` with a red top border within 1 s (`browser-degraded.png`); after a restart a second session from the form went live and Stop turned the pill `stopped` (`browser-stopped.png`). Screenshots are under `.superpowers/sdd/2026-09-23-phase-01-thinnest-slice/`.

Surprises:

- The negative `lag_s` above.
- Some segments come back in capitals (5 of 44), for example `INVESTMENT IN THESE COMPANIES.`,
  mostly around promos and sign-offs.
- A promo break produced one 55 s gap (t 239.8 to 295.4) with no segments; ASR on those
  chunks took about 25 ms.
- On stop, speech logs an unhandled `WebSocketDisconnect` traceback: it tries to send
  `session.ended` after the backend has already closed the socket. Harmless, but noisy.
- A session that went `degraded` stays `degraded` after speech comes back; there is no
  recovery in this phase.
- The SSE stream stays open (pings only) after a session stops.
