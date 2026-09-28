# Phase 3: claims

Plan: `docs/superpowers/plans/2026-09-28-phase-03-claims.md`.

## Scope

The llm-proxy as the stack's third service, a per-session extraction loop in the backend
with an exact-match evidence check, every call and every claim stored, a claims feed and
an audit drawer that shows the window, the prompt version, the raw answer, tokens, cost
and latency behind each claim.

## Exit checklist

- [ ] `pnpm test` and `pnpm type-check` green in `backend/`; `pnpm test`, `pnpm type-check`, `pnpm lint` in `frontend/`.
- [ ] The proxy answers `/healthz` locally and in the box's compose, and `GET /calls/:id` shows a real `sonnet` call.
- [ ] A session against the Bloomberg live URL shows its first claim within 90 s of the first transcript line.
- [ ] Over 10 minutes, at least 80 % of claims are verified (`status = ok`), and every unverified one is explainable from the drawer (the quote differs from the transcript, and how).
- [ ] Every verified claim's speaker and time match the transcript line its quote sits in.
- [ ] Stopping the proxy mid-session turns the feed's head red with the reason within one interval, the transcript keeps flowing, and extraction resumes on its own once the proxy is back.
- [ ] Reloading the page keeps the claims and the last call line (snapshot carries both).
- [ ] Extraction latency (`latency_ms`) stays under 15 s and the cost per 10 minutes is recorded.
- [ ] `docs/PROGRESS.md` updated; the branch merged to `main` with `--no-ff`.

## Observed

(Filled in by the live walk in Task 11.)
