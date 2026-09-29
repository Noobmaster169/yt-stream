# Claims Explorer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `/claims` dashboard that reads back every collected claim across sessions: an overview of topics and speakers with their lean that drills into a list grouped by show, with the audit drawer one click away.

**Architecture:** One new backend endpoint, `GET /claims`, whose repository builds a single WHERE clause shared by the list, count and facet queries, with speakers resolved through `merged_into` in SQL. The frontend page is a server component that parses the URL into filters, calls the endpoint through the existing server-only transport, and hands the result to a small client shell (search, load more, keyboard, the existing audit drawer).

**Tech Stack:** Express 5 + pg + zod 4 (backend, vitest against Postgres in rolled-back transactions); Next.js 16 app router + Tailwind 4 + zod (frontend, vitest on pure helpers only).

**Spec:** `docs/superpowers/specs/2026-09-29-claims-explorer-design.md`

## Global Constraints

- snake_case on the wire; every response parsed with zod on the frontend (`lib/api/schemas.ts` mirrors `backend/src/contracts.ts` by hand; change both or neither).
- No new dependencies, no migrations, no new indexes.
- Frontend `.ts`/`.tsx` files stay under 200 lines (eslint `max-lines`); tests are exempt.
- Only `components/` client code may not import `lib/api/transport.ts` or anything `server-only`.
- Colours only through the tokens in `app/globals.css` (`bg`, `panel`, `panel-raised`, `line`, `ink`, `ink-dim`, `ink-faint`, `accent`, `live`, `warn`, `bad`, `spk-1..8`).
- Default `limit` 200, max 500. `(unnamed)` is the speaker filter value for claims with no resolved name.
- Commits: plain conventional commits, no attribution trailers. Work stays on `feat/claims-explorer`.
- Backend tests: `cd backend && TEST_PG_PORT=5435 pnpm test` on this machine (port 5434 is taken here).

## Review Focus

- A `q` containing `%`, `_` or `\` matches those characters literally, not as wildcards. Pinned in Task 1.
- A claim whose speaker was merged twice (S2 → S3 → S1) is labelled and filtered by S1's name. Pinned in Task 1.
- Claims arriving between "load more" pages (a live session is running) neither repeat nor shift later pages. Pinned in Task 1 (`as_of`).
- Two sessions created in the same instant still order deterministically. Pinned in Task 1 (tie-break on `session_id`).
- A URL with junk (`polarity=up`, `session=nope`) renders the page instead of a 400 error screen: the frontend parser drops invalid values. Pinned in Task 3.

---

## File map

Backend
- Modify `backend/src/contracts.ts`: `Lean`, `ClaimHit`, `ShowFacet`, `TopicFacet`, `SpeakerFacet`, `ClaimSearch`, `ClaimSearchQuery`.
- Create `backend/src/repositories/claim-search.ts`: `search(db, query)`.
- Create `backend/src/routes/claim-search.routes.ts`: `claimSearchRouter({ db })`.
- Modify `backend/src/app.ts`: mount at `/claims`.
- Create `backend/test/claim-search.test.ts`; modify `backend/test/app.test.ts`.

Frontend
- Modify `frontend/lib/api/schemas.ts`: mirror the new shapes.
- Create `frontend/lib/claim-filters.ts` (+ test): URL ⇄ filters.
- Modify `frontend/lib/api/sessions.ts`: `searchClaims(query)`.
- Create `frontend/lib/api/claim-search.ts`: browser fetch for load more.
- Create `frontend/app/api/claims/route.ts`.
- Create `frontend/lib/claim-view.ts` (+ test): lean bar, topic folding, watch URL, highlight, show label, date range, grouping.
- Create `frontend/lib/video-title.ts`: server-only oEmbed lookup.
- Create `frontend/components/nav.tsx`, `frontend/app/claims/page.tsx`, `frontend/components/claims/{explorer,summary-bar,facet-table,claim-list,search-box}.tsx`.
- Modify `frontend/app/page.tsx` (nav), `frontend/components/session/status-bar.tsx` (claims link).

Docs
- Create `docs/phases/phase-05b-claims-explorer.md`; modify `docs/PROGRESS.md`.

---

### Task 1: Backend search repository

**Files:**
- Modify: `backend/src/contracts.ts` (append after `Topics`)
- Create: `backend/src/repositories/claim-search.ts`
- Test: `backend/test/claim-search.test.ts`

**Interfaces:**
- Consumes: `Claim`, `Polarity`, `Speaker` from `contracts.ts`; `Queryable` from `db.ts`; `videoIdFromUrl` from `lib/youtube-id.ts`.
- Produces: `ClaimSearchQuery` (zod, output type `ClaimSearchQuery`), `ClaimSearch`, `ClaimHit`, `Lean`, `TopicFacet`, `SpeakerFacet`, `ShowFacet` in contracts; `search(db: Queryable, query: ClaimSearchQuery): Promise<ClaimSearch>` and `UNNAMED = "(unnamed)"` in `repositories/claim-search.ts`.

- [ ] **Step 1: Add the contracts**

Append to `backend/src/contracts.ts`:

```ts
// GET /claims: every claim across sessions, filtered, with facets counted over the same filtered set.
export const Lean = z.object({ bullish: z.number(), bearish: z.number(), neutral: z.number(), none: z.number() });
export type Lean = z.infer<typeof Lean>;

// A claim with its speaker resolved through merges: id is the survivor, name and role are the survivor's.
export const ClaimHit = Claim.extend({ speaker: z.object({ id: z.string().nullable(), name: z.string().nullable(), role: z.string().nullable() }) });
export type ClaimHit = z.infer<typeof ClaimHit>;

export const ShowFacet = z.object({
  session_id: z.string(),
  video_id: z.string().nullable(),
  source_file: z.string().nullable(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  count: z.number(),
});
export type ShowFacet = z.infer<typeof ShowFacet>;

export const TopicFacet = z.object({ value: z.string(), count: z.number(), lean: Lean, voices: z.array(z.string()) });
export type TopicFacet = z.infer<typeof TopicFacet>;

export const SpeakerFacet = z.object({ name: z.string().nullable(), count: z.number(), lean: Lean, topics: z.array(z.string()) });
export type SpeakerFacet = z.infer<typeof SpeakerFacet>;

export const ClaimSearch = z.object({
  total: z.number(),
  as_of: z.number().nullable(),
  offset: z.number(),
  next_offset: z.number().nullable(),
  items: z.array(ClaimHit),
  lean: Lean,
  shows: z.array(ShowFacet),
  topics: z.array(TopicFacet),
  speakers: z.array(SpeakerFacet),
  session_speakers: z.record(z.string(), z.array(Speaker)),
});
export type ClaimSearch = z.infer<typeof ClaimSearch>;

// The query string of GET /claims, after repeated keys are gathered into arrays by the route.
export const ClaimSearchQuery = z.object({
  q: z.string().trim().max(200).optional().transform((v) => v || undefined),
  topic: z.array(z.string().trim().min(1)).default([]),
  speaker: z.array(z.string().min(1)).default([]),
  polarity: z.array(Polarity).default([]),
  session: z.array(z.uuid()).default([]),
  all: z.enum(["0", "1"]).default("0").transform((v) => v === "1"),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  as_of: z.coerce.number().int().positive().optional(),
});
export type ClaimSearchQuery = z.output<typeof ClaimSearchQuery>;
```

- [ ] **Step 2: Write the failing tests**

Create `backend/test/claim-search.test.ts`:

```ts
import type { PoolClient } from "pg";
import { afterAll, expect, test } from "vitest";

import { ClaimSearchQuery } from "../src/contracts";
import { closePool } from "../src/db";
import * as calls from "../src/repositories/calls";
import * as claims from "../src/repositories/claims";
import { search, UNNAMED } from "../src/repositories/claim-search";
import * as sessions from "../src/repositories/sessions";
import { inRollback } from "./db";

afterAll(closePool);

const call: calls.NewCall = {
  step: "extract", promptVersion: "v2", model: "sonnet", windowT0: 0, windowT1: 30, attempt: 1, input: "x", output: "{}", parsed: {},
  inputTokens: 1, outputTokens: 1, costUsd: 0.001, latencyMs: 10, error: null,
};
type Seed = { speaker: string | null; t0: number | null; topics: string[]; polarity: claims.NewClaim["polarity"]; claim: string; quote?: string; status?: claims.NewClaim["status"] };
const claim = (s: Seed): claims.NewClaim => ({
  speakerId: s.speaker, t0: s.t0, t1: s.t0 === null ? null : s.t0 + 1, claim: s.claim, topics: s.topics, polarity: s.polarity,
  quote: s.quote ?? s.claim.toLowerCase(), quoteVerified: (s.status ?? "ok") !== "unverified", status: s.status ?? "ok",
});

/** Session A (older): S1 named, S2 → S3 → S1 merged, S6 unnamed. Session B (newer): S1 named. */
async function seed(tx: PoolClient) {
  const a = await sessions.create(tx, { sourceUrl: "https://www.youtube.com/watch?v=AAAAAAAAAAA", sourceFile: null, config: {} });
  const b = await sessions.create(tx, { sourceUrl: "https://www.youtube.com/watch?v=BBBBBBBBBBB", sourceFile: null, config: {} });
  await tx.query("update sessions set created_at = $2 where id = $1", [a.id, "2026-09-27T10:00:00Z"]);
  await tx.query("update sessions set created_at = $2 where id = $1", [b.id, "2026-09-28T10:00:00Z"]);
  await tx.query(
    `insert into speakers (session_id, speaker_id, first_seen_t, last_seen_t, name, role, merged_into) values
     ($1, 'S1', 0, 60, 'Anders Persson', 'CIO', null), ($1, 'S2', 0, 60, null, null, 'S3'),
     ($1, 'S3', 0, 60, null, null, 'S1'), ($1, 'S6', 0, 60, null, null, null),
     ($2, 'S1', 0, 60, 'Helima Croft', null, null)`,
    [a.id, b.id],
  );
  const ca = await calls.insert(tx, a.id, call);
  const cb = await calls.insert(tx, b.id, call);
  const [a1, a2, a3, a4, a5] = await claims.insertMany(tx, a.id, ca.id, [
    claim({ speaker: "S1", t0: 10, topics: ["rates", "Fed"], polarity: "bullish", claim: "The Fed cuts twice" }),
    claim({ speaker: "S2", t0: 5, topics: ["rates"], polarity: "bearish", claim: "Long yields rise", quote: "the long end has 50%_ further" }),
    claim({ speaker: "S6", t0: 20, topics: ["oil"], polarity: "neutral", claim: "Brent sits at 70" }),
    claim({ speaker: null, t0: null, topics: ["rates"], polarity: "bullish", claim: "Unplaced", status: "unverified" }),
    claim({ speaker: "S1", t0: 30, topics: ["rates"], polarity: "bullish", claim: "The Fed cuts twice again", status: "duplicate" }),
  ]);
  const [b1, b2] = await claims.insertMany(tx, b.id, cb.id, [
    claim({ speaker: "S1", t0: 3, topics: ["oil"], polarity: "bearish", claim: "OPEC adds supply" }),
    claim({ speaker: "S1", t0: 1, topics: ["Oil", "iran"], polarity: "bearish", claim: "Supply risk from the Gulf" }),
  ]);
  return { a, b, cb, a1: a1!, a2: a2!, a3: a3!, a4: a4!, a5: a5!, b1: b1!, b2: b2! };
}

const q = (s: { a: { id: string }; b: { id: string } }, over: Record<string, unknown> = {}) =>
  ClaimSearchQuery.parse({ session: [s.a.id, s.b.id], ...over });
const texts = (r: { items: { claim: string }[] }) => r.items.map((i) => i.claim);

test("default: ok claims only, newest session first, stream order within, speakers resolved through two merges", async () => {
  await inRollback(async (tx) => {
    const s = await seed(tx);
    const r = await search(tx, q(s));
    expect(r.total).toBe(5);
    expect(texts(r)).toEqual(["Supply risk from the Gulf", "OPEC adds supply", "Long yields rise", "The Fed cuts twice", "Brent sits at 70"]);
    expect(r.items[2]!.speaker).toEqual({ id: "S1", name: "Anders Persson", role: "CIO" });
    expect(r.items[2]!.speaker_id).toBe("S2");
    expect(r.items[4]!.speaker).toEqual({ id: "S6", name: null, role: null });
    expect(r.lean).toEqual({ bullish: 1, bearish: 3, neutral: 1, none: 0 });
    expect(r.next_offset).toBeNull();
    expect(r.as_of).toBeGreaterThanOrEqual(s.b2.id);
  });
});

test("all=1 adds unverified and duplicates; an untimed claim sorts last in its session", async () => {
  await inRollback(async (tx) => {
    const s = await seed(tx);
    const r = await search(tx, q(s, { all: "1" }));
    expect(r.total).toBe(7);
    expect(texts(r).slice(2)).toEqual(["Long yields rise", "The Fed cuts twice", "Brent sits at 70", "The Fed cuts twice again", "Unplaced"]);
  });
});

test("facets are counted over the filtered set", async () => {
  await inRollback(async (tx) => {
    const s = await seed(tx);
    const r = await search(tx, q(s));
    expect(r.topics).toEqual([
      { value: "oil", count: 3, lean: { bullish: 0, bearish: 2, neutral: 1, none: 0 }, voices: ["Helima Croft"] },
      { value: "rates", count: 2, lean: { bullish: 1, bearish: 1, neutral: 0, none: 0 }, voices: ["Anders Persson"] },
      { value: "fed", count: 1, lean: { bullish: 1, bearish: 0, neutral: 0, none: 0 }, voices: ["Anders Persson"] },
      { value: "iran", count: 1, lean: { bullish: 0, bearish: 1, neutral: 0, none: 0 }, voices: ["Helima Croft"] },
    ]);
    expect(r.speakers).toEqual([
      { name: "Anders Persson", count: 2, lean: { bullish: 1, bearish: 1, neutral: 0, none: 0 }, topics: ["rates", "fed"] },
      { name: "Helima Croft", count: 2, lean: { bullish: 0, bearish: 2, neutral: 0, none: 0 }, topics: ["oil", "iran"] },
      { name: null, count: 1, lean: { bullish: 0, bearish: 0, neutral: 1, none: 0 }, topics: ["oil"] },
    ]);
    expect(r.shows.map((x) => [x.session_id, x.video_id, x.count])).toEqual([[s.b.id, "BBBBBBBBBBB", 2], [s.a.id, "AAAAAAAAAAA", 3]]);
    expect(Object.keys(r.session_speakers).sort()).toEqual([s.a.id, s.b.id].sort());
    expect(r.session_speakers[s.a.id]!.map((x) => x.speaker_id)).toEqual(["S1", "S2", "S3", "S6"]);

    const oil = await search(tx, q(s, { topic: ["OIL"] }));
    expect(oil.total).toBe(3);
    expect(oil.speakers.map((x) => x.name)).toEqual(["Helima Croft", null]);
  });
});

test("each filter alone and combined", async () => {
  await inRollback(async (tx) => {
    const s = await seed(tx);
    expect(texts(await search(tx, q(s, { speaker: ["Anders Persson"] })))).toEqual(["Long yields rise", "The Fed cuts twice"]);
    expect(texts(await search(tx, q(s, { speaker: [UNNAMED] })))).toEqual(["Brent sits at 70"]);
    expect(texts(await search(tx, q(s, { speaker: [UNNAMED], all: "1" })))).toEqual(["Brent sits at 70", "Unplaced"]);
    expect((await search(tx, q(s, { speaker: [UNNAMED, "Helima Croft"] }))).total).toBe(3);
    expect(texts(await search(tx, q(s, { polarity: ["bearish"] })))).toEqual(["Supply risk from the Gulf", "OPEC adds supply", "Long yields rise"]);
    expect(texts(await search(tx, q(s, { topic: ["oil"], polarity: ["bearish"] })))).toEqual(["Supply risk from the Gulf", "OPEC adds supply"]);
    expect(texts(await search(tx, q(s, { session: [s.a.id], topic: ["rates", "oil"] })))).toEqual(["Long yields rise", "The Fed cuts twice", "Brent sits at 70"]);
  });
});

test("q matches claim, quote or topic, case-insensitively, with % _ and \\ taken literally", async () => {
  await inRollback(async (tx) => {
    const s = await seed(tx);
    expect(texts(await search(tx, q(s, { q: "opec" })))).toEqual(["OPEC adds supply"]);
    expect(texts(await search(tx, q(s, { q: "IRAN" })))).toEqual(["Supply risk from the Gulf"]);
    expect(texts(await search(tx, q(s, { q: "50%_" })))).toEqual(["Long yields rise"]);
    expect(texts(await search(tx, q(s, { q: "%" })))).toEqual(["Long yields rise"]);
    expect(texts(await search(tx, q(s, { q: "_" })))).toEqual(["Long yields rise"]);
    expect((await search(tx, q(s, { q: "\\" }))).total).toBe(0);
  });
});

test("pages hold still while claims arrive: as_of pins the set", async () => {
  await inRollback(async (tx) => {
    const s = await seed(tx);
    const first = await search(tx, q(s, { limit: "2" }));
    expect(texts(first)).toEqual(["Supply risk from the Gulf", "OPEC adds supply"]);
    expect(first.next_offset).toBe(2);
    await claims.insertMany(tx, s.b.id, s.cb.id, [claim({ speaker: "S1", t0: 0, topics: ["oil"], polarity: "bullish", claim: "Arrived later" })]);
    const second = await search(tx, q(s, { limit: "2", offset: "2", as_of: String(first.as_of) }));
    expect(second.total).toBe(5);
    expect(texts(second)).toEqual(["Long yields rise", "The Fed cuts twice"]);
    expect(second.next_offset).toBe(4);
    const last = await search(tx, q(s, { limit: "2", offset: "4", as_of: String(first.as_of) }));
    expect(texts(last)).toEqual(["Brent sits at 70"]);
    expect(last.next_offset).toBeNull();
    expect(Object.keys(last.session_speakers)).toEqual([s.a.id]);
  });
});

test("sessions created in the same instant still order the same way every time", async () => {
  await inRollback(async (tx) => {
    const s = await seed(tx);
    await tx.query("update sessions set created_at = $2 where id = any($1::uuid[])", [[s.a.id, s.b.id], "2026-09-28T10:00:00Z"]);
    const one = texts(await search(tx, q(s)));
    const two = texts(await search(tx, q(s)));
    expect(one).toEqual(two);
    const firstSession = [s.a.id, s.b.id].sort()[0];
    expect((await search(tx, q(s))).items[0]!.session_id).toBe(firstSession);
  });
});

test("nothing matching answers empty facets", async () => {
  await inRollback(async (tx) => {
    const s = await seed(tx);
    const r = await search(tx, q(s, { q: "no such words" }));
    expect(r).toMatchObject({ total: 0, items: [], topics: [], speakers: [], shows: [], next_offset: null, session_speakers: {} });
    expect(r.lean).toEqual({ bullish: 0, bearish: 0, neutral: 0, none: 0 });
  });
});
```

- [ ] **Step 3: Run the tests to see them fail**

Run: `cd backend && TEST_PG_PORT=5435 pnpm vitest run test/claim-search.test.ts`
Expected: FAIL, cannot resolve `../src/repositories/claim-search`.

- [ ] **Step 4: Implement the repository**

Create `backend/src/repositories/claim-search.ts`:

```ts
import { ClaimHit, type ClaimSearch, type ClaimSearchQuery, type Lean, Polarity, Speaker, type SpeakerFacet, type TopicFacet } from "../contracts";
import type { Queryable } from "../db";
import { videoIdFromUrl } from "../lib/youtube-id";

/** The speaker filter value for claims whose resolved speaker has no name, or that have no speaker at all. */
export const UNNAMED = "(unnamed)";

/**
 * Every claim with its speaker resolved to the survivor of any merges (depth-capped, so a cycle cannot loop) and its
 * session's fields. A label with no speakers row, or a chain the cap cut short, falls back to the raw label.
 */
const HITS = `
with recursive chain as (
  select session_id, speaker_id as raw_id, speaker_id as cur, merged_into, 0 as depth from speakers
  union all
  select c.session_id, c.raw_id, s.speaker_id, s.merged_into, c.depth + 1
  from chain c join speakers s on s.session_id = c.session_id and s.speaker_id = c.merged_into
  where c.depth < 20
),
survivor as (select session_id, raw_id, cur from chain where merged_into is null),
hits as (
  select c.id, c.session_id, c.call_id, c.speaker_id, c.t0, c.t1, c.claim, c.topics, c.polarity, c.quote, c.quote_verified,
         c.status, c.created_at,
         coalesce(r.cur, c.speaker_id) as survivor_id, sv.name as speaker_name, sv.role as speaker_role,
         ss.created_at as session_created_at, ss.started_at as session_started_at, ss.source_url, ss.source_file
  from claims c
  join sessions ss on ss.id = c.session_id
  left join survivor r on r.session_id = c.session_id and r.raw_id = c.speaker_id
  left join speakers sv on sv.session_id = c.session_id and sv.speaker_id = coalesce(r.cur, c.speaker_id)
)`;

const ORDER = "order by h.session_created_at desc, h.session_id asc, h.t0 asc nulls last, h.id asc";

const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** One WHERE clause for the list, the count and every facet, so they cannot disagree. */
function where(query: ClaimSearchQuery, asOf: number | null): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const p = (value: unknown): string => {
    params.push(value);
    return `$${params.length}`;
  };
  const conds: string[] = [];
  if (!query.all) conds.push("h.status = 'ok'");
  if (asOf !== null) conds.push(`h.id <= ${p(asOf)}`);
  if (query.q) {
    const like = p(`%${escapeLike(query.q)}%`);
    conds.push(
      `(h.claim ilike ${like} escape '\\' or h.quote ilike ${like} escape '\\'` +
        ` or exists (select 1 from unnest(h.topics) t where t ilike ${like} escape '\\'))`,
    );
  }
  if (query.topic.length) conds.push(`exists (select 1 from unnest(h.topics) t where lower(t) = any(${p(query.topic.map((t) => t.toLowerCase()))}::text[]))`);
  if (query.speaker.length) {
    const named = query.speaker.filter((s) => s !== UNNAMED);
    const parts = named.length ? [`h.speaker_name = any(${p(named)}::text[])`] : [];
    if (named.length < query.speaker.length) parts.push("h.speaker_name is null");
    conds.push(`(${parts.join(" or ")})`);
  }
  if (query.polarity.length) conds.push(`h.polarity = any(${p(query.polarity)}::text[])`);
  if (query.session.length) conds.push(`h.session_id = any(${p(query.session)}::uuid[])`);
  return { sql: conds.length ? `where ${conds.join(" and ")}` : "", params };
}

const emptyLean = (): Lean => ({ bullish: 0, bearish: 0, neutral: 0, none: 0 });
const LEAN_SQL = Polarity.options.map((x) => `count(*) filter (where h.polarity = '${x}')::int as ${x}`).join(", ");
const toLean = (row: Record<string, unknown>): Lean => ({
  bullish: Number(row.bullish), bearish: Number(row.bearish), neutral: Number(row.neutral), none: Number(row.none),
});
const byCount = <T>(label: (x: T) => string | null) => (a: T & { count: number }, b: T & { count: number }): number => {
  if (b.count !== a.count) return b.count - a.count;
  const x = label(a);
  const y = label(b);
  if (x === y) return 0;
  if (x === null) return 1;
  if (y === null) return -1;
  return x < y ? -1 : 1;
};
const top = (counts: Map<string, number>, n: number): string[] =>
  [...counts].map(([value, count]) => ({ value, count })).sort(byCount<{ value: string }>((x) => x.value)).slice(0, n).map((x) => x.value);

interface HitRow {
  id: string; session_id: string; call_id: string; speaker_id: string | null; t0: number | null; t1: number | null; claim: string;
  topics: string[]; polarity: string; quote: string; quote_verified: boolean; status: string; created_at: Date;
  survivor_id: string | null; speaker_name: string | null; speaker_role: string | null;
}

const toHit = (row: HitRow): ClaimHit =>
  ClaimHit.parse({
    id: Number(row.id), session_id: row.session_id, call_id: Number(row.call_id), speaker_id: row.speaker_id, t0: row.t0, t1: row.t1,
    claim: row.claim, topics: row.topics, polarity: row.polarity, quote: row.quote, quote_verified: row.quote_verified,
    status: row.status, created_at: row.created_at.toISOString(),
    speaker: { id: row.survivor_id, name: row.speaker_name, role: row.speaker_role },
  });

export async function search(db: Queryable, query: ClaimSearchQuery): Promise<ClaimSearch> {
  const asOf = query.as_of ?? (await db.query<{ max: string | null }>("select max(id) as max from claims")).rows[0]?.max ?? null;
  const pinned = asOf === null ? null : Number(asOf);
  const w = where(query, pinned);
  const n = w.params.length;

  const summary = (await db.query(`${HITS} select count(*)::int as total, ${LEAN_SQL} from hits h ${w.sql}`, w.params)).rows[0]!;
  const total = Number(summary.total);

  const items = (
    await db.query<HitRow>(`${HITS} select h.* from hits h ${w.sql} ${ORDER} offset $${n + 1} limit $${n + 2}`, [...w.params, query.offset, query.limit])
  ).rows.map(toHit);

  const shows = (
    await db.query<{ session_id: string; source_url: string | null; source_file: string | null; session_created_at: Date; session_started_at: Date | null; count: number }>(
      `${HITS} select h.session_id, h.source_url, h.source_file, h.session_created_at, h.session_started_at, count(*)::int as count
       from hits h ${w.sql}
       group by h.session_id, h.source_url, h.source_file, h.session_created_at, h.session_started_at
       order by h.session_created_at desc, h.session_id asc`,
      w.params,
    )
  ).rows.map((r) => ({
    session_id: r.session_id,
    video_id: r.source_url ? videoIdFromUrl(r.source_url) : null,
    source_file: r.source_file,
    created_at: r.session_created_at.toISOString(),
    started_at: r.session_started_at?.toISOString() ?? null,
    count: r.count,
  }));

  const speakerRows = (
    await db.query(`${HITS} select h.speaker_name as name, count(*)::int as count, ${LEAN_SQL} from hits h ${w.sql} group by h.speaker_name`, w.params)
  ).rows as ({ name: string | null; count: number } & Record<string, unknown>)[];

  // One row per (claim, lower-cased topic), so a claim tagged "Oil" and "oil" counts once for oil.
  const topicRows = (
    await db.query<{ topic: string; name: string | null; polarity: keyof Lean; count: number }>(
      `${HITS}, tagged as (select distinct h.id, lower(x) as topic, h.speaker_name as name, h.polarity from hits h, unnest(h.topics) x ${w.sql})
       select topic, name, polarity, count(*)::int as count from tagged group by topic, name, polarity`,
      w.params,
    )
  ).rows;

  const topicMap = new Map<string, { count: number; lean: Lean; voices: Map<string, number> }>();
  const speakerTopics = new Map<string | null, Map<string, number>>();
  for (const r of topicRows) {
    const entry = topicMap.get(r.topic) ?? { count: 0, lean: emptyLean(), voices: new Map() };
    entry.count += r.count;
    entry.lean[r.polarity] += r.count;
    if (r.name !== null) entry.voices.set(r.name, (entry.voices.get(r.name) ?? 0) + r.count);
    topicMap.set(r.topic, entry);
    const mine = speakerTopics.get(r.name) ?? new Map<string, number>();
    mine.set(r.topic, (mine.get(r.topic) ?? 0) + r.count);
    speakerTopics.set(r.name, mine);
  }
  const topics: TopicFacet[] = [...topicMap]
    .map(([value, e]) => ({ value, count: e.count, lean: e.lean, voices: top(e.voices, 2) }))
    .sort(byCount<TopicFacet>((x) => x.value));
  const speakers: SpeakerFacet[] = speakerRows
    .map((r) => ({ name: r.name, count: r.count, lean: toLean(r), topics: top(speakerTopics.get(r.name) ?? new Map(), 3) }))
    .sort(byCount<SpeakerFacet>((x) => x.name));

  const pageSessions = [...new Set(items.map((i) => i.session_id))];
  const session_speakers: Record<string, Speaker[]> = {};
  if (pageSessions.length) {
    const { rows } = await db.query(
      `select session_id, speaker_id, first_seen_t, last_seen_t, talk_s, merged_into, name, role, name_confidence, name_quote, name_call_id
       from speakers where session_id = any($1::uuid[]) order by session_id, speaker_id`,
      [pageSessions],
    );
    for (const row of rows) {
      const list = (session_speakers[row.session_id] ??= []);
      list.push(Speaker.parse({ ...row, name_call_id: row.name_call_id === null ? null : Number(row.name_call_id) }));
    }
    for (const list of Object.values(session_speakers)) list.sort((a, b) => a.speaker_id.localeCompare(b.speaker_id, "en", { numeric: true }));
  }

  const next = query.offset + items.length;
  return {
    total, as_of: pinned, offset: query.offset, next_offset: next < total ? next : null, items, lean: toLean(summary),
    shows, topics, speakers, session_speakers,
  };
}
```

Note on `session_speakers` sort: `S10` sorts after `S9` (numeric collation), matching `naming.ts`'s `byId`.

- [ ] **Step 5: Run the tests to see them pass**

Run: `cd backend && TEST_PG_PORT=5435 pnpm vitest run test/claim-search.test.ts`
Expected: 8 passed. Then `pnpm type-check`: no errors.

- [ ] **Step 6: Commit**

```bash
git add backend/src/contracts.ts backend/src/repositories/claim-search.ts backend/test/claim-search.test.ts
git commit -m "feat(api): claim search across sessions with facets and merge-resolved speakers"
```

### Task 2: Backend route `GET /claims`

**Files:**
- Create: `backend/src/routes/claim-search.routes.ts`
- Modify: `backend/src/app.ts` (import + `app.use("/claims", claimSearchRouter(deps));` after the `/calls` line)
- Test: `backend/test/app.test.ts` (append)

**Interfaces:**
- Consumes: `ClaimSearchQuery` (contracts), `search` (Task 1).
- Produces: `GET /claims` answering `ClaimSearch` JSON, or 400 `{ error: "<param>: <message>" }`.

- [ ] **Step 1: Write the failing test**

Append to `backend/test/app.test.ts`:

```ts
test("GET /claims gathers repeated keys, filters across sessions, and refuses bad values", async () => {
  const row = await sessions.create(getPool(), { sourceUrl: URL, sourceFile: null, config: {} });
  const call = await calls.insert(getPool(), row.id, {
    step: "extract", promptVersion: "v2", model: "sonnet", windowT0: 0, windowT1: 30, attempt: 1, input: "x", output: "{}", parsed: {},
    inputTokens: 1, outputTokens: 1, costUsd: 0.001, latencyMs: 5, error: null,
  });
  await claims.insertMany(getPool(), row.id, call.id, [
    { speakerId: null, t0: 1, t1: 2, claim: "rates fall", topics: ["rates"], polarity: "bearish", quote: "q", quoteVerified: true, status: "ok" },
    { speakerId: null, t0: 3, t1: 4, claim: "oil rises", topics: ["oil"], polarity: "bullish", quote: "q", quoteVerified: true, status: "ok" },
    { speakerId: null, t0: 5, t1: 6, claim: "gold flat", topics: ["gold"], polarity: "neutral", quote: "q", quoteVerified: true, status: "ok" },
  ]);
  expect((await request(app).get("/claims")).status).toBe(401);
  const res = await request(app).get(`/claims?session=${row.id}&topic=rates&topic=oil`).set(auth);
  expect(res.status).toBe(200);
  expect(res.body.total).toBe(2);
  expect(res.body.items.map((c: { claim: string }) => c.claim)).toEqual(["rates fall", "oil rises"]);
  expect(res.body.shows).toEqual([expect.objectContaining({ session_id: row.id, video_id: "QB5BNdBFujE", count: 2 })]);
  const one = await request(app).get(`/claims?session=${row.id}&topic=gold`).set(auth);
  expect(one.body.items.map((c: { claim: string }) => c.claim)).toEqual(["gold flat"]);
  for (const bad of ["polarity=up", "session=nope", "limit=0", "limit=501", "offset=-1", "all=yes", "as_of=abc"]) {
    const refused = await request(app).get(`/claims?${bad}`).set(auth);
    expect(refused.status, bad).toBe(400);
    expect(refused.body.error, bad).toMatch(/^[a-z_]+/);
  }
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `cd backend && TEST_PG_PORT=5435 pnpm vitest run test/app.test.ts -t "GET /claims"`
Expected: FAIL, status 404 where 401/200 expected.

- [ ] **Step 3: Implement the router and mount it**

Create `backend/src/routes/claim-search.routes.ts`:

```ts
import { Router } from "express";

import { ClaimSearchQuery } from "../contracts";
import type { Queryable } from "../db";
import { search } from "../repositories/claim-search";

const REPEATABLE = ["topic", "speaker", "polarity", "session"] as const;

const many = (value: unknown): string[] => (value === undefined ? [] : Array.isArray(value) ? value.map(String) : [String(value)]);

/** GET /claims: every claim across sessions, filtered by the query string, with facets over the same set. */
export function claimSearchRouter({ db }: { db: Queryable }): Router {
  const router = Router();
  router.get("/", async (req, res, next) => {
    try {
      const raw: Record<string, unknown> = { ...req.query };
      for (const key of REPEATABLE) raw[key] = many(req.query[key]);
      const query = ClaimSearchQuery.safeParse(raw);
      if (!query.success) {
        const issue = query.error.issues[0];
        res.status(400).json({ error: `${issue?.path[0] ?? "query"}: ${issue?.message}` });
        return;
      }
      res.json(await search(db, query.data));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
```

In `backend/src/app.ts` add `import { claimSearchRouter } from "./routes/claim-search.routes";` with the other route imports and, right after `app.use("/calls", callsRouter(deps));`:

```ts
  app.use("/claims", claimSearchRouter(deps));
```

- [ ] **Step 4: Run the whole backend suite**

Run: `cd backend && TEST_PG_PORT=5435 pnpm test && pnpm type-check`
Expected: all green (151 before this branch plus the new ones).

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes/claim-search.routes.ts backend/src/app.ts backend/test/app.test.ts
git commit -m "feat(api): GET /claims"
```

### Task 3: Frontend data layer: schemas, filters, fetchers

**Files:**
- Create: `frontend/lib/api/claim-schemas.ts`, `frontend/lib/api/claim-schemas.test.ts`
- Create: `frontend/lib/claim-filters.ts`, `frontend/lib/claim-filters.test.ts`
- Modify: `frontend/lib/api/sessions.ts` (add `searchClaims`)
- Create: `frontend/lib/api/claim-search.ts`, `frontend/app/api/claims/route.ts`

**Interfaces:**
- Consumes: backend `GET /claims` (Task 2).
- Produces:
  - `lib/api/claim-schemas.ts`: `Lean`, `ClaimHit`, `ShowFacet`, `TopicFacet`, `SpeakerFacet`, `ClaimSearch` (same fields as the backend). Import them from `@/lib/api/claim-schemas` everywhere; `schemas.ts` does not re-export them (a re-export would be an import cycle, and `schemas.ts` is near the 200-line limit).
  - `claim-filters.ts`: `UNNAMED`, `type ClaimFilters = { q: string; topic: string[]; speaker: string[]; polarity: Polarity[]; session: string[]; all: boolean }`, `type FilterKey = "topic" | "speaker" | "polarity" | "session"`, `EMPTY_FILTERS`, `parseFilters(sp: Record<string, string | string[] | undefined>): ClaimFilters`, `toQuery(f: ClaimFilters, page?: { offset?: number; limit?: number; as_of?: number | null }): string`, `claimsHref(f: ClaimFilters): string`, `toggle(f, key: FilterKey, value: string): ClaimFilters`, `set(f, key: FilterKey, values: string[]): ClaimFilters`, `isFiltered(f): boolean`, `type Chip = { key: FilterKey | "q"; value: string; label: string; href: string }`, `chips(f: ClaimFilters, shows?: Record<string, string>): Chip[]` (`shows` maps session id to its label).
  - `searchClaims(query: string): Promise<ClaimSearch>` (server-only, `lib/api/sessions.ts`).
  - `fetchClaimPage(query: string, signal: AbortSignal): Promise<ClaimSearch>` (browser, `lib/api/claim-search.ts`).
  - `GET /api/claims?<query>` route handler.

- [ ] **Step 1: Mirror the schemas**

Create `frontend/lib/api/claim-schemas.ts`:

```ts
import { z } from "zod";

import { Claim, Speaker } from "./schemas";

/** GET /claims, mirrored by hand from backend/src/contracts.ts. Change both or neither. */
export const Lean = z.object({ bullish: z.number(), bearish: z.number(), neutral: z.number(), none: z.number() });
export type Lean = z.infer<typeof Lean>;

export const ClaimHit = Claim.extend({ speaker: z.object({ id: z.string().nullable(), name: z.string().nullable(), role: z.string().nullable() }) });
export type ClaimHit = z.infer<typeof ClaimHit>;

export const ShowFacet = z.object({
  session_id: z.string(),
  video_id: z.string().nullable(),
  source_file: z.string().nullable(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  count: z.number(),
});
export type ShowFacet = z.infer<typeof ShowFacet>;

export const TopicFacet = z.object({ value: z.string(), count: z.number(), lean: Lean, voices: z.array(z.string()) });
export type TopicFacet = z.infer<typeof TopicFacet>;

export const SpeakerFacet = z.object({ name: z.string().nullable(), count: z.number(), lean: Lean, topics: z.array(z.string()) });
export type SpeakerFacet = z.infer<typeof SpeakerFacet>;

export const ClaimSearch = z.object({
  total: z.number(),
  as_of: z.number().nullable(),
  offset: z.number(),
  next_offset: z.number().nullable(),
  items: z.array(ClaimHit),
  lean: Lean,
  shows: z.array(ShowFacet),
  topics: z.array(TopicFacet),
  speakers: z.array(SpeakerFacet),
  session_speakers: z.record(z.string(), z.array(Speaker)),
});
export type ClaimSearch = z.infer<typeof ClaimSearch>;
```

Create `frontend/lib/api/claim-schemas.test.ts`:

```ts
import { expect, test } from "vitest";

import { ClaimSearch } from "./claim-schemas";

test("ClaimSearch parses a page and refuses a hit without its speaker", () => {
  const lean = { bullish: 1, bearish: 0, neutral: 0, none: 0 };
  const hit = {
    id: 1, session_id: "s", call_id: 2, speaker_id: "S2", t0: 5, t1: 6, claim: "c", topics: ["rates"], polarity: "bullish", quote: "q",
    quote_verified: true, status: "ok", created_at: "2026-09-28T00:00:00.000Z", speaker: { id: "S1", name: "Anders Persson", role: null },
  };
  const page = {
    total: 1, as_of: 9, offset: 0, next_offset: null, items: [hit], lean,
    shows: [{ session_id: "s", video_id: "v", source_file: null, created_at: "2026-09-28T00:00:00.000Z", started_at: null, count: 1 }],
    topics: [{ value: "rates", count: 1, lean, voices: ["Anders Persson"] }],
    speakers: [{ name: "Anders Persson", count: 1, lean, topics: ["rates"] }],
    session_speakers: { s: [] },
  };
  expect(ClaimSearch.parse(page).items[0]!.speaker.name).toBe("Anders Persson");
  const { speaker: _, ...bare } = hit;
  expect(ClaimSearch.safeParse({ ...page, items: [bare] }).success).toBe(false);
});
```

- [ ] **Step 2: Write the failing filter tests**

Create `frontend/lib/claim-filters.test.ts`:

```ts
import { expect, test } from "vitest";

import { chips, claimsHref, EMPTY_FILTERS, isFiltered, parseFilters, set, toggle, toQuery, UNNAMED } from "./claim-filters";

const SID = "0b8d7a4e-4a3c-4f7e-9d1e-2f3a4b5c6d7e";

test("parse reads single and repeated values, and drops what the backend would refuse", () => {
  const f = parseFilters({ q: "  fed cuts ", topic: ["rates", "oil", "rates"], speaker: "Anders Persson", polarity: ["bullish", "up"], session: [SID, "nope"], all: "1" });
  expect(f).toEqual({ q: "fed cuts", topic: ["rates", "oil"], speaker: ["Anders Persson"], polarity: ["bullish"], session: [SID], all: true });
  expect(parseFilters({})).toEqual(EMPTY_FILTERS);
  expect(parseFilters({ all: "yes", topic: "" })).toEqual(EMPTY_FILTERS);
});

test("toQuery is stable, encodes, and carries paging", () => {
  const f = { ...EMPTY_FILTERS, q: "a&b", topic: ["rates", "oil"], speaker: [UNNAMED], all: true };
  expect(toQuery(f)).toBe("q=a%26b&topic=rates&topic=oil&speaker=%28unnamed%29&all=1");
  expect(toQuery(EMPTY_FILTERS, { offset: 200, limit: 200, as_of: 41 })).toBe("offset=200&limit=200&as_of=41");
  expect(toQuery(EMPTY_FILTERS, { as_of: null })).toBe("");
  expect(parseFilters(Object.fromEntries(new URLSearchParams(toQuery(f)).entries()))).toMatchObject({ q: "a&b", all: true });
});

test("claimsHref has no query when nothing is filtered", () => {
  expect(claimsHref(EMPTY_FILTERS)).toBe("/claims");
  expect(claimsHref({ ...EMPTY_FILTERS, topic: ["oil"] })).toBe("/claims?topic=oil");
});

test("toggle adds and removes one value; set replaces a key", () => {
  const on = toggle(EMPTY_FILTERS, "topic", "oil");
  expect(on.topic).toEqual(["oil"]);
  expect(toggle(on, "topic", "oil").topic).toEqual([]);
  expect(toggle(on, "topic", "rates").topic).toEqual(["oil", "rates"]);
  expect(set(on, "polarity", ["bearish"]).polarity).toEqual(["bearish"]);
  expect(set(on, "polarity", ["up"]).polarity).toEqual([]);
  expect(isFiltered(EMPTY_FILTERS)).toBe(false);
  expect(isFiltered({ ...EMPTY_FILTERS, all: true })).toBe(false);
  expect(isFiltered(on)).toBe(true);
});

test("chips name each active value and link to the view without it", () => {
  const f = { ...EMPTY_FILTERS, q: "fed", topic: ["oil"], speaker: [UNNAMED], polarity: ["bearish" as const], session: [SID] };
  expect(chips(f, { [SID]: "Bloomberg Surveillance" })).toEqual([
    { key: "q", value: "fed", label: "“fed”", href: `/claims?topic=oil&speaker=%28unnamed%29&polarity=bearish&session=${SID}` },
    { key: "topic", value: "oil", label: "topic: oil", href: `/claims?q=fed&speaker=%28unnamed%29&polarity=bearish&session=${SID}` },
    { key: "speaker", value: UNNAMED, label: "speaker: unnamed", href: `/claims?q=fed&topic=oil&polarity=bearish&session=${SID}` },
    { key: "polarity", value: "bearish", label: "lean: bearish", href: `/claims?q=fed&topic=oil&speaker=%28unnamed%29&session=${SID}` },
    { key: "session", value: SID, label: "show: Bloomberg Surveillance", href: "/claims?q=fed&topic=oil&speaker=%28unnamed%29&polarity=bearish" },
  ]);
});
```

- [ ] **Step 3: Run to see it fail**

Run: `cd frontend && pnpm vitest run lib/claim-filters.test.ts`
Expected: FAIL, cannot resolve `./claim-filters`.

- [ ] **Step 4: Implement `lib/claim-filters.ts`**

```ts
import { Polarity } from "./api/schemas";

/** The filters of the claims explorer, as the URL carries them. The backend's GET /claims takes the same keys. */
export const UNNAMED = "(unnamed)";

export type FilterKey = "topic" | "speaker" | "polarity" | "session";
export interface ClaimFilters {
  q: string;
  topic: string[];
  speaker: string[];
  polarity: Polarity[];
  session: string[];
  all: boolean;
}

export const EMPTY_FILTERS: ClaimFilters = { q: "", topic: [], speaker: [], polarity: [], session: [], all: false };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEEP: Record<FilterKey, (v: string) => boolean> = {
  topic: (v) => v.length > 0,
  speaker: (v) => v.length > 0,
  polarity: (v) => Polarity.safeParse(v).success,
  session: (v) => UUID.test(v),
};

const values = (raw: string | string[] | undefined): string[] => (raw === undefined ? [] : Array.isArray(raw) ? raw : [raw]).map((v) => v.trim());
const clean = (key: FilterKey, raw: string[]): string[] => [...new Set(raw.filter(KEEP[key]))];

/** Lenient on purpose: a hand-edited URL with a bad value renders without that value instead of failing the page. */
export function parseFilters(sp: Record<string, string | string[] | undefined>): ClaimFilters {
  return {
    q: values(sp.q)[0] ?? "",
    topic: clean("topic", values(sp.topic)),
    speaker: clean("speaker", values(sp.speaker)),
    polarity: clean("polarity", values(sp.polarity)) as Polarity[],
    session: clean("session", values(sp.session)),
    all: values(sp.all)[0] === "1",
  };
}

export function toQuery(f: ClaimFilters, page: { offset?: number; limit?: number; as_of?: number | null } = {}): string {
  const params = new URLSearchParams();
  if (f.q) params.set("q", f.q);
  for (const key of ["topic", "speaker", "polarity", "session"] as const) for (const v of f[key]) params.append(key, v);
  if (f.all) params.set("all", "1");
  if (page.offset !== undefined) params.set("offset", String(page.offset));
  if (page.limit !== undefined) params.set("limit", String(page.limit));
  if (page.as_of !== undefined && page.as_of !== null) params.set("as_of", String(page.as_of));
  return params.toString();
}

export function claimsHref(f: ClaimFilters): string {
  const query = toQuery(f);
  return query ? `/claims?${query}` : "/claims";
}

export function toggle(f: ClaimFilters, key: FilterKey, value: string): ClaimFilters {
  const current = f[key] as string[];
  return set(f, key, current.includes(value) ? current.filter((v) => v !== value) : [...current, value]);
}

export function set(f: ClaimFilters, key: FilterKey, next: string[]): ClaimFilters {
  return { ...f, [key]: clean(key, next) };
}

/** Whether anything narrows the set; `all` widens it, so it does not count. */
export function isFiltered(f: ClaimFilters): boolean {
  return f.q !== "" || f.topic.length > 0 || f.speaker.length > 0 || f.polarity.length > 0 || f.session.length > 0;
}

export interface Chip {
  key: FilterKey | "q";
  value: string;
  label: string;
  href: string;
}

/** One chip per active value, each linking to the same view without it. `shows` names sessions by their title. */
export function chips(f: ClaimFilters, shows: Record<string, string> = {}): Chip[] {
  const out: Chip[] = [];
  if (f.q) out.push({ key: "q", value: f.q, label: `“${f.q}”`, href: claimsHref({ ...f, q: "" }) });
  const label: Record<FilterKey, (v: string) => string> = {
    topic: (v) => `topic: ${v}`,
    speaker: (v) => `speaker: ${v === UNNAMED ? "unnamed" : v}`,
    polarity: (v) => `lean: ${v}`,
    session: (v) => `show: ${shows[v] ?? v.slice(0, 8)}`,
  };
  for (const key of ["topic", "speaker", "polarity", "session"] as const) {
    for (const v of f[key]) out.push({ key, value: v, label: label[key](v), href: claimsHref(toggle(f, key, v)) });
  }
  return out;
}
```

The `all` state has no chip: the checkbox shows it.

- [ ] **Step 5: Add the fetchers and the route handler**

Append to `frontend/lib/api/sessions.ts` (add `import { ClaimSearch } from "./claim-schemas";`):

```ts
/** GET /claims with a query string built by lib/claim-filters.ts. */
export function searchClaims(query: string): Promise<ClaimSearch> {
  return get(ClaimSearch, query ? `/claims?${query}` : "/claims");
}
```

Create `frontend/lib/api/claim-search.ts`:

```ts
/** Browser side: reads the app's own route, never the backend, so it stays clear of the server-only transport. */
import { ClaimSearch } from "./claim-schemas";

export async function fetchClaimPage(query: string, signal: AbortSignal): Promise<ClaimSearch> {
  const response = await fetch(`/api/claims?${query}`, { signal, cache: "no-store" });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
    throw new Error(typeof message === "string" ? message : `The claims answered ${response.status}.`);
  }
  const parsed = ClaimSearch.safeParse(body);
  if (!parsed.success) throw new Error("The claims answered outside the contract.");
  return parsed.data;
}
```

Create `frontend/app/api/claims/route.ts`:

```ts
import { searchClaims } from "@/lib/api/sessions";
import { BackendError } from "@/lib/api/transport";

/** A further page of the claims explorer; the query passes through unchanged and the backend validates it. */
export async function GET(request: Request) {
  try {
    return Response.json(await searchClaims(new URL(request.url).searchParams.toString()));
  } catch (error) {
    const status = error instanceof BackendError ? error.status : 502;
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status });
  }
}
```

- [ ] **Step 6: Run the frontend checks**

Run: `cd frontend && pnpm test && pnpm type-check && pnpm lint`
Expected: all green.

- [ ] **Step 7: Commit**

```bash
git add frontend/lib/api frontend/lib/claim-filters.ts frontend/lib/claim-filters.test.ts frontend/app/api/claims
git commit -m "feat(web): claim search schemas, URL filters and fetchers"
```

### Task 4: Frontend view helpers and show titles

**Files:**
- Create: `frontend/lib/claim-view.ts`, `frontend/lib/claim-view.test.ts`, `frontend/lib/video-title.ts`

**Interfaces:**
- Consumes: `Lean`, `TopicFacet`, `ShowFacet`, `ClaimHit` (Task 3); `formatT` from `lib/format.ts`.
- Produces:
  - `leanBar(lean: Lean, count: number, max: number): { width: number; segments: { tone: "live" | "bad" | "dim"; share: number }[] }`: `width` is `count / max` in 0..1 (0 when `max` is 0); segments are bullish, bearish, neutral in that order, zero shares dropped, shares summing to 1 over those three (`none` excluded); no segments when all three are 0.
  - `foldTopics(topics: TopicFacet[], active: string[], n = 8): { top: TopicFacet[]; more: TopicFacet[]; ones: TopicFacet[] }`: active topics are always in `top`; the rest of `top` is the first `n` topics with count ≥ 2; `more` the remaining count ≥ 2; `ones` the count-1 ones.
  - `watchUrl(videoId: string | null, t0: number | null): string | null`.
  - `splitMatches(text: string, q: string): { text: string; hit: boolean }[]`: case-insensitive, every occurrence, literal (no regex meaning).
  - `showLabel(show: Pick<ShowFacet, "video_id" | "source_file" | "session_id">, title?: VideoTitle | null): string`: title, else `video_id`, else the file's basename, else the first 8 chars of the session id.
  - `showDate(iso: string): string` like `Sep 28`; `dateRange(shows: Pick<ShowFacet, "created_at">[]): string | null` like `Sep 22–29`, `Sep 28`, `Aug 30 – Sep 2`, null for none.
  - `groupByShow(items: ClaimHit[]): { sessionId: string; items: ClaimHit[] }[]`: consecutive runs.
  - `video-title.ts` (server-only): `type VideoTitle = { title: string; author: string }`, `videoTitles(ids: (string | null)[]): Promise<Record<string, VideoTitle>>`.

- [ ] **Step 1: Write the failing tests**

Create `frontend/lib/claim-view.test.ts`:

```ts
import { expect, test } from "vitest";

import type { ClaimHit, TopicFacet } from "./api/claim-schemas";
import { dateRange, foldTopics, groupByShow, leanBar, showDate, showLabel, splitMatches, watchUrl } from "./claim-view";

const lean = (bullish: number, bearish: number, neutral: number, none = 0) => ({ bullish, bearish, neutral, none });
const topic = (value: string, count: number): TopicFacet => ({ value, count, lean: lean(count, 0, 0), voices: [] });

test("leanBar scales to the largest count and splits by direction, leaving out none", () => {
  expect(leanBar(lean(2, 1, 1, 4), 8, 16)).toEqual({ width: 0.5, segments: [{ tone: "live", share: 0.5 }, { tone: "bad", share: 0.25 }, { tone: "dim", share: 0.25 }] });
  expect(leanBar(lean(0, 3, 0), 3, 3)).toEqual({ width: 1, segments: [{ tone: "bad", share: 1 }] });
  expect(leanBar(lean(0, 0, 0, 2), 2, 4)).toEqual({ width: 0.5, segments: [] });
  expect(leanBar(lean(0, 0, 0), 0, 0).width).toBe(0);
});

test("foldTopics keeps the top n of the repeated topics, then the rest, then the ones; active ones stay on top", () => {
  const all = [topic("a", 9), topic("b", 5), topic("c", 3), topic("d", 2), topic("e", 1), topic("f", 1)];
  const folded = foldTopics(all, [], 2);
  expect(folded.top.map((t) => t.value)).toEqual(["a", "b"]);
  expect(folded.more.map((t) => t.value)).toEqual(["c", "d"]);
  expect(folded.ones.map((t) => t.value)).toEqual(["e", "f"]);
  const pinned = foldTopics(all, ["f", "c"], 2);
  expect(pinned.top.map((t) => t.value)).toEqual(["a", "b", "c", "f"]);
  expect(pinned.more.map((t) => t.value)).toEqual(["d"]);
  expect(pinned.ones.map((t) => t.value)).toEqual(["e"]);
});

test("watchUrl links to the second, and only when there is a video and a time", () => {
  expect(watchUrl("QB5BNdBFujE", 4359.8)).toBe("https://www.youtube.com/watch?v=QB5BNdBFujE&t=4359s");
  expect(watchUrl(null, 10)).toBeNull();
  expect(watchUrl("QB5BNdBFujE", null)).toBeNull();
});

test("splitMatches marks every case-insensitive, literal occurrence", () => {
  expect(splitMatches("The Fed and the fed", "fed")).toEqual([
    { text: "The ", hit: false }, { text: "Fed", hit: true }, { text: " and the ", hit: false }, { text: "fed", hit: true },
  ]);
  expect(splitMatches("up 50%.", ".")).toEqual([{ text: "up 50%", hit: false }, { text: ".", hit: true }]);
  expect(splitMatches("nothing here", "")).toEqual([{ text: "nothing here", hit: false }]);
  expect(splitMatches("nothing here", "zz")).toEqual([{ text: "nothing here", hit: false }]);
});

test("showLabel prefers the title, then the video id, then the file, then the session", () => {
  const show = { session_id: "0b8d7a4e-4a3c", video_id: "QB5BNdBFujE", source_file: null };
  expect(showLabel(show, { title: "Bloomberg Surveillance", author: "Bloomberg" })).toBe("Bloomberg Surveillance");
  expect(showLabel(show)).toBe("QB5BNdBFujE");
  expect(showLabel({ ...show, video_id: null, source_file: "/data/runs/walk.wav" })).toBe("walk.wav");
  expect(showLabel({ ...show, video_id: null })).toBe("0b8d7a4e");
});

test("dates read short, and a range folds a shared month", () => {
  expect(showDate("2026-09-28T10:00:00Z")).toBe("Sep 28");
  expect(dateRange([])).toBeNull();
  expect(dateRange([{ created_at: "2026-09-28T10:00:00Z" }])).toBe("Sep 28");
  expect(dateRange([{ created_at: "2026-09-29T10:00:00Z" }, { created_at: "2026-09-22T10:00:00Z" }])).toBe("Sep 22–29");
  expect(dateRange([{ created_at: "2026-09-02T10:00:00Z" }, { created_at: "2026-08-30T10:00:00Z" }])).toBe("Aug 30 – Sep 2");
});

test("groupByShow splits consecutive runs", () => {
  const hit = (id: number, session_id: string) => ({ id, session_id }) as ClaimHit;
  expect(groupByShow([hit(1, "b"), hit(2, "b"), hit(3, "a")]).map((g) => [g.sessionId, g.items.map((i) => i.id)])).toEqual([["b", [1, 2]], ["a", [3]]]);
});
```

Dates use UTC so tests do not depend on the machine's zone.

- [ ] **Step 2: Run to see it fail**

Run: `cd frontend && pnpm vitest run lib/claim-view.test.ts`
Expected: FAIL, cannot resolve `./claim-view`.

- [ ] **Step 3: Implement `lib/claim-view.ts`**

```ts
import type { ClaimHit, Lean, ShowFacet, TopicFacet } from "./api/claim-schemas";
import type { VideoTitle } from "./video-title";

export type LeanTone = "live" | "bad" | "dim";

/** A row's bar: its length is its count against the table's largest, its segments the directional split (none left out). */
export function leanBar(lean: Lean, count: number, max: number): { width: number; segments: { tone: LeanTone; share: number }[] } {
  const directional = lean.bullish + lean.bearish + lean.neutral;
  const parts: [LeanTone, number][] = [["live", lean.bullish], ["bad", lean.bearish], ["dim", lean.neutral]];
  return {
    width: max > 0 ? count / max : 0,
    segments: directional === 0 ? [] : parts.filter(([, n]) => n > 0).map(([tone, n]) => ({ tone, share: n / directional })),
  };
}

/** Raw model topics have a long tail; show the top repeated ones, fold the rest, and never hide an active filter. */
export function foldTopics(topics: TopicFacet[], active: string[], n = 8): { top: TopicFacet[]; more: TopicFacet[]; ones: TopicFacet[] } {
  const on = new Set(active);
  const repeated = topics.filter((t) => t.count >= 2);
  const head = new Set(repeated.slice(0, n).map((t) => t.value));
  const top = topics.filter((t) => head.has(t.value) || on.has(t.value));
  const shown = new Set(top.map((t) => t.value));
  return {
    top,
    more: repeated.filter((t) => !shown.has(t.value)),
    ones: topics.filter((t) => t.count < 2 && !shown.has(t.value)),
  };
}

/** Stream time is only roughly video time on a live stream (ffmpeg starts partway into the live buffer), hence "~" in the UI. */
export function watchUrl(videoId: string | null, t0: number | null): string | null {
  if (!videoId || t0 === null) return null;
  return `https://www.youtube.com/watch?v=${videoId}&t=${Math.floor(t0)}s`;
}

export function splitMatches(text: string, q: string): { text: string; hit: boolean }[] {
  if (!q) return [{ text, hit: false }];
  const hay = text.toLowerCase();
  const needle = q.toLowerCase();
  const out: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) {
    if (i > at) out.push({ text: text.slice(at, i), hit: false });
    out.push({ text: text.slice(i, i + needle.length), hit: true });
    at = i + needle.length;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

export function showLabel(show: Pick<ShowFacet, "video_id" | "source_file" | "session_id">, title?: VideoTitle | null): string {
  if (title) return title.title;
  if (show.video_id) return show.video_id;
  if (show.source_file) return show.source_file.slice(show.source_file.lastIndexOf("/") + 1);
  return show.session_id.slice(0, 8);
}

const MONTH = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });
const parts = (iso: string) => ({ month: MONTH.format(new Date(iso)), day: new Date(iso).getUTCDate() });

export function showDate(iso: string): string {
  const { month, day } = parts(iso);
  return `${month} ${day}`;
}

export function dateRange(shows: Pick<ShowFacet, "created_at">[]): string | null {
  if (shows.length === 0) return null;
  const sorted = shows.map((s) => s.created_at).sort();
  const first = parts(sorted[0]!);
  const last = parts(sorted.at(-1)!);
  if (first.month === last.month && first.day === last.day) return showDate(sorted[0]!);
  if (first.month === last.month) return `${first.month} ${first.day}–${last.day}`;
  return `${first.month} ${first.day} – ${last.month} ${last.day}`;
}

export function groupByShow(items: ClaimHit[]): { sessionId: string; items: ClaimHit[] }[] {
  const groups: { sessionId: string; items: ClaimHit[] }[] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (last?.sessionId === item.session_id) last.items.push(item);
    else groups.push({ sessionId: item.session_id, items: [item] });
  }
  return groups;
}
```

Note: `dateRange` with the same month but different years folds wrongly; the explorer's data spans weeks, so this is accepted.

- [ ] **Step 4: Implement `lib/video-title.ts`**

```ts
// Reaches YouTube from the server; nothing in the browser needs it.
import "server-only";

import { z } from "zod";

export interface VideoTitle {
  title: string;
  author: string;
}

const OEmbed = z.object({ title: z.string(), author_name: z.string() });

/** The video's title and channel from YouTube's oEmbed, cached a day. Null on any failure: a title is never worth failing a page. */
async function videoTitle(id: string): Promise<VideoTitle | null> {
  try {
    const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`;
    const response = await fetch(url, { next: { revalidate: 86_400 }, signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return null;
    const parsed = OEmbed.safeParse(await response.json());
    return parsed.success ? { title: parsed.data.title, author: parsed.data.author_name } : null;
  } catch {
    return null;
  }
}

export async function videoTitles(ids: (string | null)[]): Promise<Record<string, VideoTitle>> {
  const unique = [...new Set(ids.filter((id): id is string => id !== null))];
  const found = await Promise.all(unique.map(async (id) => [id, await videoTitle(id)] as const));
  return Object.fromEntries(found.filter((entry): entry is readonly [string, VideoTitle] => entry[1] !== null));
}
```

`claim-view.ts` imports only the `VideoTitle` type from it (`import type`), which is erased, so client components importing `claim-view.ts` do not pull in `server-only`.

- [ ] **Step 5: Run the frontend checks**

Run: `cd frontend && pnpm test && pnpm type-check && pnpm lint`
Expected: all green.

- [ ] **Step 6: Commit**

```bash
git add frontend/lib/claim-view.ts frontend/lib/claim-view.test.ts frontend/lib/video-title.ts
git commit -m "feat(web): claim explorer view helpers and show titles"
```

### Task 5: The `/claims` page (native)

Implemented in the main session: it is the design-sensitive part and depends on everything above.

**Files:**
- Create: `frontend/components/nav.tsx`, `frontend/app/claims/page.tsx`, `frontend/components/claims/explorer.tsx`, `summary-bar.tsx`, `facet-table.tsx`, `claim-list.tsx`, `search-box.tsx`
- Modify: `frontend/app/page.tsx` (render `<Nav current="sessions" />` above the heading and drop the `h1`), `frontend/components/session/status-bar.tsx` (a `claims` link to `/claims?session=<id>` before the Stop form)

**Interfaces:**
- Consumes: everything from Tasks 3 and 4; `AuditDrawer` and `STATUS_ROW` from `components/session/`; `polarityGlyph` from `lib/claims.ts`; `formatT`; `speakerColor`.
- Produces (props):
  - `Nav({ current }: { current: "sessions" | "claims" })`: server-safe, `Link`s to `/` and `/claims`.
  - `ClaimsPage` (server): `searchParams` → `parseFilters` → `searchClaims(toQuery(filters))` → `videoTitles(shows.map(s => s.video_id))`; on `BackendError` renders `Nav` plus the error line.
  - `Explorer({ filters, data, titles })` (client): holds `items`, `nextOffset`, `sessionSpeakers` (merged across loaded pages), the drawer target, and the focused row index; keyboard: `/` focuses search, `j`/`k` move, `Enter` opens, `Esc` closes (the drawer already handles `Esc`); load more calls `fetchClaimPage(toQuery(filters, { offset: nextOffset, limit: 200, as_of: data.as_of }))`. The component is keyed on the query string in `page.tsx` so a filter change resets it.
  - `SearchBox({ filters })` (client): input bound to `q`; 300 ms after the last keystroke `router.replace(claimsHref({ ...filters, q }), { scroll: false })`; `/` focus handled by the explorer through an id `claims-search`.
  - `SummaryBar({ filters, data, titles })`: `N claims · M shows · <dateRange>`; the lean segmented control (`all ▲ ▼ ●` as `Link`s built with `set(filters, "polarity", …)`, counts from `data.lean` in the `title`); the `all` checkbox as a `Link` toggling `all`; chips from `chips(filters, labels)` and a `clear all` link to `/claims` (keeping `all`).
  - `FacetTable` rendered twice: `TopicsTable({ filters, topics })` and `SpeakersTable({ filters, speakers })`. Topics folded with `foldTopics`; `+ N more` and `+ N with one claim` expand in place (client state). Each row a `Link` toggling its value; lean counts are `Link`s that set that topic (added if absent) and that polarity; the lean bar from `leanBar` drawn as a track `div` with `width%` and coloured segments. Active rows: accent text and a left accent border. Unnamed speaker row shows `unnamed` in `ink-faint` and filters on `UNNAMED`.
  - `ClaimList({ groups, shows, titles, q, focused, onOpen })`: one `section` per `groupByShow` run with a sticky header (`showLabel`, `showDate`, count from `shows`, `only this show` link via `set(filters, "session", [id])`, `open ↗` link to `/session/:id`); rows as in the spec, highlighting with `splitMatches(…, q)` in `text-accent`, `STATUS_ROW` fading, `watch ~mm:ss` via `watchUrl` with `target="_blank" rel="noreferrer"` and a `title` about live-stream offset; the row's main area is a `button` that calls `onOpen({ callId, claimId })`; `data-row-index` for keyboard focus and `scrollIntoView({ block: "nearest" })`.
- Layout: `main` max width `7xl`, `px-4`; header block sticky at the top with `bg-bg/95 backdrop-blur`; tables side by side at `lg` (`grid-cols-2 gap-4`), stacked below; list below the tables. Tables in `bg-panel` with `border-line`, `rounded`, headings in `text-ink-faint` small caps style (`text-xs uppercase tracking-wider`). Tabular numerals for counts (`tabular-nums`).
- States: no claims at all (`data.total === 0 && !isFiltered(filters)`): "No claims yet. Start a session from the sessions page." with a link; filtered to nothing: "No claims match." and a `clear filters` link; error as above.

- [ ] **Step 1:** Build `nav.tsx` and wire it into `app/page.tsx`; add the status-bar link. Check: `pnpm type-check && pnpm lint`.
- [ ] **Step 2:** Build `page.tsx`, `explorer.tsx`, `summary-bar.tsx`, `search-box.tsx`. Check with `pnpm dev` against the local backend on the dev database.
- [ ] **Step 3:** Build `facet-table.tsx` and `claim-list.tsx`. Check in the browser at 1440x900 and 390x844.
- [ ] **Step 4:** Run `pnpm test && pnpm type-check && pnpm lint && pnpm build`. All green; no file over 200 lines.
- [ ] **Step 5: Commit**

```bash
git add frontend/components frontend/app
git commit -m "feat(web): claims explorer page"
```

### Task 6: Walk, docs, merge (native)

**Files:**
- Create: `docs/phases/phase-05b-claims-explorer.md`
- Modify: `docs/PROGRESS.md`

- [ ] **Step 1: Walk it.** Backend `pnpm dev` on the local database that has claims (`yt_stream` on 5435), frontend `pnpm dev`. With a scratch playwright-core script (`/root/.claude/skills/gstack/node_modules/playwright-core/index.mjs`, `chromium.launch({ chromiumSandbox: false })`): log in, open `/claims`, screenshot at 1440x900 and 390x844; click a topic row, then a speaker row, and confirm the URL and the counts change together; type in search and confirm highlighting; open a drawer; load more with `?limit` forced small through the route (open `/api/claims?limit=2` to confirm paging answers).
- [ ] **Step 2: Phase note.** Scope, the exit checklist below with results, and what was observed.

```markdown
- [ ] `pnpm test` and `pnpm type-check` green in `backend/`; `pnpm test`, `pnpm type-check`, `pnpm lint`, `pnpm build` in `frontend/`.
- [ ] `/claims` lists every ok claim of the local database, grouped by show, newest show first.
- [ ] Clicking a topic narrows the list and the speakers table; the counts agree with the list.
- [ ] A merged speaker's claims carry the survivor's name.
- [ ] Search highlights matches in claim, quote; a topic match lists the claim.
- [ ] A row opens the audit drawer on its call with the claim marked.
- [ ] Load more appends without repeating a claim.
- [ ] Usable at 390 px wide, no horizontal scroll.
- [ ] `docs/PROGRESS.md` updated; the branch merged to `main` with `--no-ff`.
```

- [ ] **Step 3: PROGRESS.** Add phase 5b "Claims explorer" as done with the date; keep phase 5 current with its remaining scope (replay from a stored session, compare page); add the frame-capture idea under Deferred.
- [ ] **Step 4: Commit, review, merge**

```bash
git add docs && git commit -m "docs: claims explorer phase note and progress"
git checkout main && git merge --no-ff feat/claims-explorer -m "Merge branch 'feat/claims-explorer'"
```

Do not push: pushing `main` deploys to the box.
