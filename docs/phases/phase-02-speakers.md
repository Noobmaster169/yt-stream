# Phase 2: speakers

Plan: `docs/superpowers/plans/2026-09-24-phase-02-speakers.md`.

## Scope

Windowed diarization in speech (pyannote in the window, our registry across windows), speaker
events, turns and speakers in Postgres, every word labelled and corrected in place, a speakers
panel with the match scores behind each label.

## Exit checklist

- [ ] `pytest` green in `speech/` locally (no GPU), and `tests/test_pyannote_gpu.py` green on the box.
- [ ] `pnpm test` and `pnpm type-check` green in `backend/`; `pnpm test`, `pnpm type-check`, `pnpm lint` in `frontend/`.
- [ ] A session against the Bloomberg live URL shows coloured speaker labels within 20 s of the first transcript line.
- [ ] Over 10 minutes the anchor keeps one id; at most 8 speakers are created, with every extra one explainable from its scores in the panel.
- [ ] A line relabelled by a later window flashes once and changes colour in place.
- [ ] Opening a speaker shows per-window scores that match `diar_windows.matches` for that session.
- [ ] Reloading the page keeps speaker colours and the speakers panel (snapshot carries speakers).
- [ ] `health.gpu_ms_diar` stays under 3000 ms, and GPU memory on the box stays under 20 GB with both models loaded.
- [ ] `docs/PROGRESS.md` updated; the branch merged to `main` with `--no-ff`.

## Observed

(Filled in by the live walk in Task 11.)
