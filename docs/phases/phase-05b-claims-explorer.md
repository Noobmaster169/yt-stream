# Phase 5b: claims explorer

Spec: `docs/superpowers/specs/2026-09-29-claims-explorer-design.md`. Plan: `docs/superpowers/plans/2026-09-29-claims-explorer.md`.

## Scope

A second dashboard, `/claims`, for reading back every claim across sessions. `GET /claims` filters by text, topic,
speaker (resolved through merges; `(unnamed)` for the rest), lean, session and status, pages with `offset` and an
`as_of` claim id, and answers facets over the same filtered set: lean, shows, topics with their top voices, speakers
with their top topics. The page opens on a topics table and a speakers table, each row a filter with its lean, and
lists the claims grouped by show in stream order. Search, lean and the unverified toggle live in the URL; a row opens
the existing audit drawer; `watch ~mm:ss` opens YouTube near the moment. Show titles come from YouTube's oEmbed.

Topics are shown as the model wrote them, lower-cased; there is no merging of near-duplicates (`polls`, `polling`).
Search also matches topics, which covers most of that.

## Exit checklist

- [x] `pnpm test` and `pnpm type-check` green in `backend/`; `pnpm test`, `pnpm type-check`, `pnpm lint`, `pnpm build` in `frontend/`.
      Backend 160, frontend 87, on 2026-09-29, after the final review fixes.
- [x] `/claims` lists every ok claim of the local database, grouped by show, newest show first. 62 claims, 3 shows.
- [x] Clicking a topic narrows the list and the speakers table; the counts agree with the list. `iran` 62 → 18, then
      `Henrietta Trace` 18 → 9; the speakers table showed only the speakers of the 18.
- [x] A merged speaker's claims carry the survivor's name. Covered by the repository test (S2 → S3 → S1); the local
      data has no merges.
- [x] Search highlights matches in claim and quote; a topic match lists the claim. `senate` gave 5 claims, 8 marks.
- [x] A row opens the audit drawer on its call with the claim marked. Call #21, names resolved.
- [x] Load more appends without repeating a claim. `/api/claims?limit=2` then `offset=2&as_of=64`: `[32,31]`, `[33,34]`.
- [x] Usable at 390 px wide, no horizontal scroll.
- [x] `docs/PROGRESS.md` updated; the branch merged to `main` with `--no-ff`.

## Observed

The walk ran on 2026-09-29 against the local `yt_stream` database (three sessions from the phase 3 and 4 walks), with
the branch's backend on 8093 and a copy of the frontend on 3001, so the dev servers already running on 8092 and 3000
were left alone.

- A URL with junk (`polarity=up&session=nope&topic=IRAN`) renders with only `topic: iran` applied.
- `?q=zzzzqqq` shows "No claims match" with a link that clears the filters.
- Two sessions of the same show have the same oEmbed title; the date beside it tells them apart.
- The final review found three bugs in the page, fixed before the merge and re-walked: a pasted query over 200
  characters re-sent itself every 300 ms; following a link to the current URL left the list stale under new counts;
  closing the drawer lost the row's focus, so `j` restarted at the top.
- Not seen yet: the page against production data, and a show title when oEmbed fails (the video id is the fallback).
