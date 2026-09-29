# Phase 4: names and polish

Plan: `docs/superpowers/plans/2026-09-29-phase-04-names.md`.

## Scope

A naming loop beside the extractor that proposes a name for any unnamed speaker in the last three minutes, judged by an
exact-quote check, a confidence floor, and a check that the quote contains at least one word of the name (whole word, 2+
letters), every proposal stored with its verdict; names shown wherever a speaker is, earlier
claims included; names carried across merges; a topics panel for the last ten minutes; a transcript delay slider; session
cost, extraction latency, proxy state and the last event time in the status bar.

## Config

Per session, in `config` on `POST /sessions`: `name` (true), `name_interval_s` (60), `name_window_s` (180), `name_floor`
(0.7), `name_model` (`sonnet`), `name_prompt` (`v1`). `extract_prompt` now defaults to `v2`, which shows names in the window.

## Exit checklist

- [x] `pnpm test` and `pnpm type-check` green in `backend/`; `pnpm test`, `pnpm type-check`, `pnpm lint` in `frontend/`.
      Backend 151, frontend 69, on 2026-09-29.
- [x] In a Bloomberg live session, at least one speaker is named within 10 minutes, with a verified quote, and the drawer opens the naming call behind it.
      On a replay of the phase 3 walk's Bloomberg transcript, not the live stream (see Observed): first name at 1 min, and the drawer opened call #37.
- [x] Every accepted name's quote is in its call's window, and the named speaker speaks in that window.
- [x] Once named, the speaker's earlier transcript lines and claims show the name without a reload.
      Live on the box after the deploy (below): the `speaker` event with the name arrived over SSE on an open stream; the page's
      resolution of earlier lines and claims is the reducer and labeller, checked on the replay.
- [x] A merge of a named speaker leaves the survivor with the more confident name (seeded if no merge happens live).
      Seeded, in the runner and repository tests; the replayed session had no merges.
- [x] The topics panel's counts match `GET /sessions/:id/topics` for the same range, and move as claims arrive.
- [x] The delay slider holds live lines back by its value, shows the snapshot's lines at once, and survives a reload.
- [ ] The status bar's cost matches the sum of the session's `llm_calls.cost_usd`; stopping the proxy turns `proxy` red within one interval.
      Partly: the cost matches ($1.05 against 1.052). The outage was replayed and stored as failed calls for both loops, and both recovered on the next
      step; the red field on an open page was not watched live.
- [x] Naming cost and call count per 10 minutes recorded below.
- [x] `docs/PROGRESS.md` updated; the branch merged to `main` with `--no-ff`.

## Observed

The walk was on 2026-09-29, and it was a replay, not a live session: the box's SSH port was unreachable from this network,
so there was no tunnel to its speech service. The replay copied the phase 3 walk's stored transcript (Bloomberg live,
session `b9a664b4`, 36 segments, 10 min 14 s) into a new local session `17bd7432`, fed it in 30 s steps of stream time, and
ran the real namer and extractor against the host proxy on 4003 (`haiku` for naming, `sonnet` for extraction). Speech,
diarization and SSE delivery were not exercised; phase 4 did not change them.

- Names: six proposals, all accepted. S2 "Henrietta" at 1:00 of stream (0.80), raised to "Henrietta Trace" at 6:00 (0.92) from
  the host's "Henrietta, thank you. Henrietta Trace of Vader Partners" (Henrietta Treyz of Veda Partners, as ASR heard it).
  S7 "Francine Lacroix", correspondent (0.95), from a self-introduction in a Bloomberg promo (Francine Lacqua). Both are
  right. S1 "Emery" (0.80) and S3 "Ben" (0.75) rest on S2 addressing someone by name mid-answer; plausible, not confirmed,
  and "Ben" then labels every S3 line and claim.
- Calls: 18 extraction calls (one failed by design), mean 7.0 s, max 17.8 s, 0.548 USD. 10 naming calls (one failed by
  design), mean 60.6 s, max 105.1 s, 0.504 USD. Claims 34, all `ok`.
- `haiku` was the problem: it reported 3,700 to 12,900 output tokens for answers of 127 to 354 characters, which is thinking,
  and the proxy's `claudecli` provider accepts no thinking controls. The same windows sent to `sonnet` took 5 to 10 s, cost
  0.024 to 0.036 USD after the first call, and named only Henrietta and Francine, skipping the two weak ones. `name_model`
  now defaults to `sonnet` (a deviation from the spec's `haiku`, decided on these numbers).
- Outage: at 5:00 both loops were pointed at a dead proxy address. Each stored a failed call with `llm-proxy unreachable`,
  and each succeeded on the next step; the extractor's next window covered the lines the failed call had held.
- Page (checked at 1440x900; screenshots not kept): names in the speakers panel with confidence, on transcript lines
  and on earlier claims; topics panel equal to the API for 30 to 630 s; status bar `extract 6.5s cost $1.05 proxy ok`
  against 1.052 USD in `llm_calls`; the drawer opened naming call #37 from S2's proposal. No console errors.

### Live check on the box, after the deploy

On 2026-09-29, after `main` was pushed (`3cbe029`, migration 005 applied at 10:03 UTC), a session ran against Bloomberg
live on the deployed stack for 11 min 23 s of stream (`50cbf8f5`), watched over its SSE stream from the box.

- Names: S2 "Ed", guest (0.90), in the first naming call, from the host's "Ed joins us now for more."; S5 "White", news
  anchor (0.85, then 0.92), from a self-introduction ("WHITE WITH YOUR BLOOMBERG BRIEF. GOOD MORNING."; ASR kept only the
  surname). Three proposals, all accepted, none on weak evidence. Each name reached the open SSE stream as a `speaker` event.
- Calls: naming on `sonnet`, 11 calls, mean 7.5 s, max 17.7 s, 0.264 USD; extraction 20 calls, mean 10.0 s, max 28.7 s
  (a five-claim window), 0.515 USD. No failures. Claims 38, all `ok`.
- The deploy's api restart cut the session that was live before it (`028bfd8c`, now `degraded`), as a restart does; speech
  logged the known `WebSocketDisconnect` traceback for it.
- Not done live: stopping the proxy on the box, to keep the production stack untouched.
