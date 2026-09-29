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
(0.7), `name_model` (`haiku`), `name_prompt` (`v1`). `extract_prompt` now defaults to `v2`, which shows names in the window.

## Exit checklist

- [ ] `pnpm test` and `pnpm type-check` green in `backend/`; `pnpm test`, `pnpm type-check`, `pnpm lint` in `frontend/`.
- [ ] In a Bloomberg live session, at least one speaker is named within 10 minutes, with a verified quote, and the drawer opens the naming call behind it.
- [ ] Every accepted name's quote is in its call's window, and the named speaker speaks in that window.
- [ ] Once named, the speaker's earlier transcript lines and claims show the name without a reload.
- [ ] A merge of a named speaker leaves the survivor with the more confident name (seeded if no merge happens live).
- [ ] The topics panel's counts match `GET /sessions/:id/topics` for the same range, and move as claims arrive.
- [ ] The delay slider holds live lines back by its value, shows the snapshot's lines at once, and survives a reload.
- [ ] The status bar's cost matches the sum of the session's `llm_calls.cost_usd`; stopping the proxy turns `proxy` red within one interval.
- [ ] Naming cost and call count per 10 minutes recorded below.
- [ ] `docs/PROGRESS.md` updated; the branch merged to `main` with `--no-ff`.

## Observed

(Filled in by the live walk.)
