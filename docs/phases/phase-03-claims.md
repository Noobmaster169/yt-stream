# Phase 3: claims

Plan: `docs/superpowers/plans/2026-09-28-phase-03-claims.md`.

## Scope

The llm-proxy as the stack's third service, a per-session extraction loop in the backend
with an exact-match evidence check, every call and every claim stored, a claims feed and
an audit drawer that shows the window, the prompt version, the raw answer, tokens, cost
and latency behind each claim.

## Exit checklist

- [x] `pnpm test` and `pnpm type-check` green in `backend/`; `pnpm test`, `pnpm type-check`, `pnpm lint` in `frontend/`.
- [ ] The proxy answers `/healthz` locally and in the box's compose, and `GET /calls/:id` shows a real `sonnet` call.
      Locally yes, both the container on 4002 and a host proxy on 4003; the drawer showed real `sonnet` calls.
      The box's compose gets the proxy with the push to `main` and needs `CLAUDE_CODE_OAUTH_TOKEN` in its `.env` first (deploy/README.md step 7).
- [x] A session against the Bloomberg live URL shows its first claim within 90 s of the first transcript line.
- [x] Over 10 minutes, at least 80 % of claims are verified (`status = ok`), and every unverified one is explainable from the drawer (the quote differs from the transcript, and how).
- [x] Every verified claim's speaker and time match the transcript line its quote sits in.
- [x] Stopping the proxy mid-session turns the feed's head red with the reason within one interval, the transcript keeps flowing, and extraction resumes on its own once the proxy is back.
- [x] Reloading the page keeps the claims and the last call line (snapshot carries both).
- [ ] Extraction latency (`latency_ms`) stays under 15 s and the cost per 10 minutes is recorded.
      Partly met: mean 9.9 s, but two calls went over, 15.9 s on the first window and 18.9 s on the 139 s
      catch-up window after the outage. Cost recorded below.
- [ ] `docs/PROGRESS.md` updated; the branch merged to `main` with `--no-ff`.

## Observed

The walk was on 2026-09-28: Bloomberg live (`QB5BNdBFujE`), production speech on the box over the tunnel,
the proxy on this machine's host (port 4003, the CLI's own login) beside the container on 4002, backend and
frontend local, session `b9a664b4`, started 11:21:40 UTC and stopped at 10 min 0 s of stream time.
Screenshots: `phase3-t2min*.png`, `phase3-proxy-down.png`, `phase3-t10min*.png` under
`.superpowers/sdd/2026-09-28-phase-03-claims/`.

- First transcript line 6 s after the POST; first call answered 40 s later (15.9 s latency on a 35 s window);
  the first claim was on the page 46 s after the first line.
- 18 calls in 10 minutes, one failed (the outage below), none retried for a bad answer. Latency mean 9.9 s,
  max 18.9 s. Total cost 0.70 USD as the proxy reports it (counterfactual, the subscription rail). Output about
  770 tokens per call. `input_tokens` reads 2 to 6 per call because the proxy's number excludes cache reads,
  which is where the prompt sits; the ledger and the drawer understate the input.
- Claims: 26, all `ok`. No unverified and no duplicate in this session, so the 80 % line was met with room;
  the drawer's not-found line was exercised only on seeded data (Task 9). Polarity: 11 none, 7 neutral,
  6 bearish, 1 bullish. Speakers: S2 14, S4 7, S3 3, S1 1.
- Three verified claims checked by hand against the words at their `t0`: each sat on a line of the speaker it
  names. Times are the line's, so a quote from the middle of a long run carries the run's start.
- Empty answers are normal: seven calls returned no claims. Between t 291 and t 414 speech produced no
  segments, so the loop made no calls at all for about two minutes; the empty answers came from the calls
  just before and after that gap, on promo text, sign-offs and a hand-off.
- Outage: the proxy was killed at 11:24:54. The next tick's call failed at 11:25:12 (`llm-proxy unreachable`),
  the feed's head turned red with that reason, the transcript kept flowing and the SSE stayed open. The proxy
  came back at 11:25:43; the tick at 11:25:38 had got `unreachable`, retried once two seconds later and
  succeeded (18.9 s, 5 claims) on the same window the failed call had held, so nothing was lost.
- Live delivery: a page held open for 70 s went from 16 to 18 claims and its last-call line changed, with no
  reload. Each fresh load came back with every claim and the last-call line from the snapshot.
- Stop: the final flush ran after the stop and extracted the last 70 s (call 20, one claim), 10 s after the
  regular tick before it.
- Surprises: the footer read `sse connecting` in two screenshots taken 2.5 s after load, and `sse open` in
  the 70 s hold; a first render quirk, not a stall. The catch-up window after an outage is the only place
  latency passed 15 s.
