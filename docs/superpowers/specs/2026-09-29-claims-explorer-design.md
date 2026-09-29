# Claims explorer

A second dashboard, `/claims`, for reading back every claim collected so far, across sessions. The live session page
shows one stream as it happens; the explorer answers "what was said about X, and by whom" once there are hundreds of
claims across several shows.

## 1. Intent

- Research first: the first screen is an overview of topics and speakers with their lean, and every cell drills into
  the claims behind it. The audit trail (the model call behind a claim) stays one click away.
- Grouped by show and read in stream order, so a show's claims read like show notes.
- Filters live in the URL, so any view is a link.
- Built on the existing contract style: one new backend endpoint, zod on both sides, no new dependencies.

Out of scope: topic merging (topics are shown as the model wrote them, lower-cased), speaker identity across sessions
beyond an exact name match, CSV export, editing claims, full-text ranking, new indexes.

## 2. Backend: `GET /claims`

Behind the same bearer auth as every other route. Router `routes/claim-search.routes.ts`, mounted at `/claims`;
queries in `repositories/claim-search.ts`; shapes in `contracts.ts`.

### 2.1 Query

All parameters are optional. Values within one parameter are OR'd; parameters are AND'd.

| param | meaning |
|---|---|
| `q` | case-insensitive substring of `claim`, `quote`, or any topic; `%` and `_` are matched literally |
| `topic` | repeatable; the claim has that topic, compared lower-cased |
| `speaker` | repeatable; the resolved speaker's name, exact; the value `(unnamed)` matches claims whose resolved speaker has no name, or no speaker at all |
| `polarity` | repeatable; `bullish`, `bearish`, `neutral`, `none` |
| `session` | repeatable session id; a malformed uuid is a 400 |
| `all` | `1` includes `unverified` and `duplicate` claims; by default only `ok` ones count anywhere |
| `offset` | integer, default 0 |
| `limit` | integer 1..500, default 200 |
| `as_of` | claim id; only claims with `id <= as_of` count. The first page answers the current max id, and later pages send it back, so claims that arrive meanwhile do not shift pages |

A value outside these rules is a 400 with `{ error }`.

**Speaker resolution.** A claim's `speaker_id` is the raw label its quote's line had. It resolves through
`speakers.merged_into` to the surviving speaker (a recursive CTE, depth-capped at 20), and the survivor's `name` and
`role` are the claim's speaker name and role. This mirrors `speakerResolver` in the frontend.

**Order.** Sessions newest first (`sessions.created_at desc`), then `t0 asc nulls last`, then `claims.id asc`.

### 2.2 Response

```ts
ClaimHit = Claim & { speaker: { id: string | null; name: string | null; role: string | null } } // id: the survivor
Lean = { bullish: number; bearish: number; neutral: number; none: number }

ClaimSearch = {
  total: number,                 // claims matching the filters
  as_of: number | null,          // max claim id in scope; null when there are no claims at all
  offset: number,
  next_offset: number | null,    // null on the last page
  items: ClaimHit[],
  lean: Lean,                    // over all matching claims
  shows: { session_id, video_id, source_file, created_at, started_at, count }[],        // every session with a match, newest first
  topics: { value, count, lean: Lean, voices: string[] }[],                             // every topic, count desc then value; voices: up to 2 names, most claims first
  speakers: { name: string | null, count, lean: Lean, topics: string[] }[],             // named by name, plus one null row for unnamed; count desc; topics: up to 3
  session_speakers: Record<session_id, Speaker[]>,                                      // every speaker row of each session on this page, for the audit drawer's labels
}
```

Facets (`lean`, `shows`, `topics`, `speakers`) are counted over the same filtered set as `total`, whatever the page.
One function builds the WHERE clause and its parameters, and the list, count and facet queries all use it.

## 3. Frontend: `/claims`

Server component page. It parses `searchParams` into filters, calls `GET /claims` through the server-side transport,
looks up show titles, and renders. Client code: the search box, the lean toggle, "load more", keyboard handling and the
audit drawer (the existing one, unchanged).

```
yt-stream   sessions · claims                               / search claims, quotes, topics…
214 claims · 6 shows · Sep 22–29          lean [all ▲ ▼ ●]        ▢ include unverified & dups
speaker: Anders Persson ×   topic: rates ×                                         clear all
┌─ TOPICS ─────────────────────────────────┐┌─ SPEAKERS ───────────────────────────────┐
│ rates     41  ▲22 ▼12 ●7 ▰▰▰▰▱▱  Persson  ││ Anders Persson  12  ▲7 ▼3 ●2  rates, fed │
│ oil       22  ▲5 ▼14 ●3  ▰▱▱▱▱   Croft    ││ Helima Croft     9  ▲1 ▼7 ●1  oil        │
│ …top 8 · + 9 more · + 14 with one claim  ││ unnamed         88  ▲30 ▼25 ●33          │
└──────────────────────────────────────────┘└──────────────────────────────────────────┘
── Bloomberg Surveillance · Sep 28 · 48 claims ────────────────── only this show · open ↗
 01:09:02  S3 ▼  rates · duration
           Long yields keep rising into Q1.
           │ "the long end has further to go…"                            watch ~1:09:02
```

- **Nav.** A thin shared header (`yt-stream  sessions · claims`, current page in the accent colour) on the home page
  and the explorer; the session page's status bar gets a `claims` link to `/claims?session=<id>`.
- **Summary line.** Total, number of shows, date range of those shows, and the lean control: `all ▲ ▼ ●` as a
  segmented toggle that sets `polarity`. A checkbox sets `all=1`.
- **Filter chips.** One per active value, each removing itself; "clear all" when there are any.
- **Topics table.** Topics with 2 or more claims, top 8 shown, then `+ N more` (expands in place) and `+ N with one
  claim` (expands in place). Each row: topic, count, lean counts, a lean bar, the top voices. Clicking the row toggles
  the topic; clicking a lean count sets that topic and that polarity. An active row is marked in the accent colour.
- **Speakers table.** Same treatment: name (or `unnamed`, dimmed), count, lean counts, top topics.
- **Lean bar.** Bullish, bearish and neutral segments in `--live`, `--bad`, `--ink-dim`, their widths the share of
  the row's directional claims (`none` is left out), the whole bar's width scaled to the table's largest count.
- **List.** Grouped by show under a sticky header: title (or the video id, or the file name), date, count, "only this
  show" (sets `session`) and "open ↗" (`/session/:id`). Rows: stream time, speaker (name in ink, unnamed as a dimmed
  `S3`), polarity glyph, topics; the claim; the quote under a left rule; `watch ~mm:ss`, a link to
  `https://www.youtube.com/watch?v=<id>&t=<floor t0>s` whose title says live streams can be off by tens of seconds.
  File sessions and untimed claims get no watch link. Matches of `q` are highlighted in the accent colour.
  Unverified and duplicate rows keep the live feed's fading. Clicking a row opens the audit drawer.
- **Load more.** When `next_offset` is set, a button fetches the next page through `/api/claims` with the same filters
  and `as_of`, and appends it. Show headers continue across the page seam.
- **Keyboard.** `/` focuses search, `j`/`k` move the focused row, `Enter` opens it, `Esc` closes the drawer.
- **Search.** Typing replaces the URL's `q` after 300 ms idle (`router.replace`, scroll kept).
- **States.** No claims at all: a line pointing at the sessions page. Nothing matches: "no claims match" and a clear
  filters link. Backend error: the message in `text-bad`, as the home page does.
- **Narrow screens.** Below `lg` the two tables stack above the list; everything else keeps its order.

**Show titles.** Sessions store only `video_id`. The page asks YouTube's oEmbed endpoint for the title and channel of
each show on the page (server-side, 3 s timeout, cached a day through Next's fetch cache) and falls back to the id. A
failure never fails the page.

### 3.1 Files

- `lib/claim-filters.ts`: filters type, parse from `searchParams`, to query string, toggle and remove helpers. Pure.
- `lib/claim-view.ts`: lean bar widths, topic folding (top 8, the rest, the ones), watch URL, highlight splitting,
  show label. Pure.
- `lib/api/schemas.ts`: `ClaimHit`, `ClaimSearch` mirrored from the backend.
- `lib/api/sessions.ts`: `searchClaims(query)`; `lib/api/claim-search.ts`: browser-side fetch for "load more".
- `lib/video-title.ts`: server-only oEmbed lookup.
- `app/api/claims/route.ts`: passes the query through to the backend.
- `app/claims/page.tsx` and `components/claims/`: `explorer.tsx` (client shell: drawer, keyboard, load more),
  `summary-bar.tsx`, `facet-table.tsx`, `claim-list.tsx`, `search-box.tsx`; `components/nav.tsx`.

## 4. Testing

- Backend repository tests in rolled-back transactions, scoped to their own sessions with `session=`: every filter
  alone and combined, `(unnamed)`, merge resolution through two hops, `all`, ordering, paging with `as_of` while a
  claim is inserted between pages, facets agreeing with `total`, `q` escaping. Route tests for the 400s.
- Frontend unit tests for `claim-filters`, `claim-view` and the schemas.
- A browser walk on local data (backend on the dev database, frontend `next dev`): screenshots at 1440x900 and
  390x844; filter by a topic, then a speaker, open a drawer, load more with a small `limit`.

## 5. Delivery

Branch `feat/claims-explorer`, merged to `main` with `--no-ff`. A phase note at `docs/phases/phase-05b-claims-explorer.md`
with the exit checklist, and `docs/PROGRESS.md` updated. Pushing `main` deploys; push only when asked.
