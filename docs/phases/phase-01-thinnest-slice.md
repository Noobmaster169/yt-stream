# Phase 1: thinnest slice

Plan: `docs/superpowers/plans/2026-09-23-phase-01-thinnest-slice.md`.

## Scope

Speech does ASR only; backend stores segments and events; the page shows the transcript
under the embed. Proves ingest, the clock, the socket, SSE, the schema runner.

## Exit checklist

- [ ] `pytest` green in `speech/`, no GPU needed.
- [ ] `pnpm test` and `pnpm type-check` green in `backend/` and `frontend/`.
- [ ] Speech runs on the box in the `diarize` env; `GET /healthz` answers.
- [ ] A session started from the dashboard against the Bloomberg live URL shows
      transcript lines within 60 s, and lines keep arriving for 10 minutes.
- [ ] Killing the speech process turns the status bar red and the stored transcript stays readable.
- [ ] Reloading the page refills the transcript from the snapshot and resumes live.
- [ ] `data/<session_id>/audio.raw` and `events.jsonl` exist on the box for that session.
- [ ] `docs/PROGRESS.md` updated, everything committed on `main`.
