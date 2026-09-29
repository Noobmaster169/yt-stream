# Phase 5: replay and compare

Spec: `docs/superpowers/specs/2026-09-29-replay-and-compare-design.md`. Plan: `docs/superpowers/plans/2026-09-29-phase-05-replay.md`.

## Scope

Replay a stopped session's stored audio with changed settings and compare the two runs. Speech gets a `replay_of`
source that reads the stored raw PCM; it refuses a missing recording and a replay of itself. The claim and naming
loops run on stream time and queue in order. `POST /sessions/:id/replay` answers 404 for an unknown session, 409 while
the original is starting or live, and 400 for a bad body; speed defaults to 0 (as fast as possible) and a null config
key removes that setting. A replay copies the original's `source_url` and `source_file` for its label. `/claims`
leaves replays out. The frontend gets a Replay panel on stopped or degraded sessions, a replay banner with the
changed settings and a Compare link, a `replay` tag on the home list, and the `/compare` page: settings diff, speaker
strips, claims matched by minute, and the audit drawer.

The fixture and smoke script the plan first had were dropped by decision on 2026-09-29; QA is manual on the live site.

## Exit checklist

- [x] `pytest` in `speech/`; `pnpm test` and `pnpm type-check` in `backend/`; `pnpm test`, `pnpm type-check`, `pnpm lint`, `pnpm build` in `frontend/`.
      Speech 74 passed, 1 skipped (GPU); backend 169; frontend 91; type-check and lint clean, on 2026-09-29. The
      frontend build was not re-run for this note (implementers' final run was clean).
- [ ] Live: a stopped session replays at `max` with `match_threshold` changed, runs to the end, and its claims keep arriving after it stops.
- [ ] Live: the replay's banner shows the changed setting and links to the compare page.
- [ ] Live: the compare page shows both speaker strips and matched / only A / only B claims; a claim opens the drawer.
- [ ] Live: a replay with no change produces roughly the claims of its original.
- [ ] Live: `/claims` counts are unchanged after a replay.
- [ ] Live: no Replay button on a live session; the API answers 409 there.
- [ ] `docs/PROGRESS.md` updated; the branch merged to `main` with `--no-ff`.

## Observed

The walk of `/compare` ran on 2026-09-29 with the branch's backend on 8093 and a copy of the frontend on 3001, on two
local sessions of the same video that are not replays of each other.

- The "not the same audio" warning showed, correctly; the settings diff said "same settings".
- The header and both speaker strips rendered.
- 43 claims: 17 matched, 17 only A, 9 only B. The only-B filter showed 9.
- A claim opened the audit drawer and Escape closed it.
- No horizontal scroll at 1280 and 390 px; no console errors.

Decisions:

- The fixture and smoke script were dropped on 2026-09-29; QA is manual on the live site.
- A replay keeps the original's `source_file` as its label (spec amended).
- `sameAudio` looks one level deep only, so a replay of a replay compared with the root shows the warning.

Known difference: a fast replay's runs trail the audio, and each reads only lines up to its `upTo` but the speaker
roster as it is now. Names, merges and relabels from later in the stream are visible to it, so a fast replay's calls
differ a little from a live run's (deferred in `docs/PROGRESS.md`).

Not seen yet: a real replay end to end. Speech runs on the box's GPU, so that is the live QA.
