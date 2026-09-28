# Phase 3: Claims Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every 30 s of a live session, the backend asks a model which claims were made in the new transcript lines, checks each quote against the transcript by exact match, stores the call and the claims whether or not they verified, and the page shows a claims feed whose every row opens an audit drawer with the window, the prompt version, the raw answer, tokens, cost and latency.

**Architecture:** A third service joins the stack: retina's `llm-proxy`, copied into `proxy/`, which speaks the Anthropic Messages wire in front of `claude -p` on the Claude Code subscription. The backend gets a small fetch client for it, a prompt registry, and one agent, `extract`. A per-session **extractor** in the ingest layer ticks on an interval: it turns stored segments into speaker-attributed lines, selects the lines since its cursor plus a context tail, prepends the last claims as "already extracted", calls the model with a JSON schema, and runs the **evidence check**: the quote, whitespace-normalised, must be a substring of the window's text, and the line it sits in gives the speaker and the time, so the model never chooses who spoke. Every attempt is a row in `llm_calls`; every claim is a row in `claims` with `ok`, `unverified` or `duplicate`. Two new SSE events, `call` and `claims.new`, reach the page, which adds a claims feed beside the video and an audit drawer that fetches `GET /calls/:id`.

**Tech Stack:** as phase 2, plus `proxy/` (Python 3.12, FastAPI, the Claude Code CLI 2.1.278 in its image, unchanged from retina). No new backend dependency: the proxy client is `fetch` and zod.

**Spec:** `docs/superpowers/specs/2026-09-23-live-stream-ingestor-design.md` (sections 3 `proxy/`, 3.4 "Proxy fails", 5 layout `agents/`, 5.1 `llm_calls` and `claims`, 5.3 Extraction, 5.5 `claims.new`, `call`, `GET /sessions/:id/claims`, `GET /calls/:id`, 6 Claims feed and Audit drawer, 7 port 4002, 9 item 3).

### Deviations from the spec, decided while planning

1. **The proxy client is a `fetch`, not the Anthropic SDK.** The spec says copy retina's `llm.ts` and `llm-wire.ts`, which sit on `@anthropic-ai/sdk`. We make one non-streaming call shape and read two response headers; the SDK brought retries, streaming and image blocks we do not use. One file, `backend/src/agents/llm-client.ts`, with zod on the response. The wire is the same: `POST /v1/messages` with `output_config.format.json_schema`, and with a schema the proxy's text block **is** the validated JSON object (`proxy/src/llm_proxy/providers/claude_cli.py`, `_envelope_to_response`).
2. **`llm_calls` gains `attempt`; `claims` keeps the spec's columns.** An answer that does not match the schema gets one more call that shows the model its mistake, as retina does, and each attempt is its own row. The system prompt is not stored: it is `agents/prompts/<step>/<version>.md` in the repo, and a version is never edited, only succeeded.
3. **The evidence check compares whitespace-collapsed text with case and punctuation intact, and the last occurrence wins.** The spec says "whitespace-normalised substring", and this is that and nothing more, so a quote the model tidied (capitalisation, curly quotes, a dropped filler) shows up as unverified, which is the point. When the same words occur twice in the window, the later one is the new lines' and is taken. A quote that starts on one line and ends on the next takes the first line's speaker, the first line's `t0` and the last line's `t1`.
4. **`duplicate` is decided by the backend, not the model.** A claim whose normalised, lower-cased text equals one of the prior claims shown to the model, or whose normalised quote equals one of theirs, is stored with `status = duplicate`. Nothing is dropped.
5. **A failed call does not move the cursor, and the fresh part of a window is capped.** During a proxy outage the unextracted stretch would otherwise grow without bound. The fresh part is the lines since the cursor, but never older than `extract_max_s` (default 120 s) before the newest line; lines that fall out of that were never extracted, and the failed call rows say why.
6. **The snapshot carries the last 50 claims (spec) and the last 10 call summaries (added).** A reload otherwise loses the last failure, and the feed shows the last call's outcome at its head.
7. **The audit drawer is for claims and calls. The speaker side of the drawer (turn list, name proposals) is deferred.** Names are phase 4; the speakers panel already opens onto the match scores.
8. **A claim stores the word's raw `speaker_id`; the page resolves merges** with the same `speakerResolver` the transcript uses, so a later merge recolours claims too.

## Global Constraints

- Every wire format (speech events, REST bodies, SSE payloads) is JSON with **snake_case** keys. TypeScript identifiers are camelCase; repositories map columns to the contract shape and nowhere else.
- Zod (TS) or pydantic (Python) at every boundary: HTTP bodies, socket messages, SSE payloads, env, model answers. Derive types from schemas.
- No `any`. `unknown` at boundaries, narrowed with zod. Named exports; default exports only for Next.js pages and route handlers.
- Files kebab-case (TS), **under 200 lines**. Functions over classes; fakes follow `backend/src/ingest/__fakes__/fake-speech.ts` (a function returning an object).
- Config only from `backend/src/config.ts`; no `process.env` anywhere else in the backend. In the frontend only `lib/api/transport.ts` reads env, and nothing under `components/` imports it.
- Errors: `RetryableError`, `TerminalError`, `UpstreamError` from `backend/src/lib/errors.ts`. Never `catch {}` that swallows; a caught error is logged with its message or turned into one of ours. The one designed absorption is a model answer that is not JSON (`JSON.parse` failing means "the answer is invalid", which is a stored outcome, not an exception).
- Comments say why, never what. No emoji, no em dashes, in code, logs, docs, prompts or UI copy. Unicode glyphs (`▲`, `▼`, `●`, `○`) are not emoji and are allowed where the status bar already uses `●`.
- **Never** delete, truncate, drop or overwrite rows in any database. Migrations are forward-only SQL, expand only. Tests isolate by unique ids and rolled-back transactions (`inRollback` in `backend/test/db.ts`), never by clearing tables. The test database is `yt_stream_test`.
- **No test reaches the proxy or a model.** Backend tests use `fakeLlm` (Task 4) or a local `node:http` server. The only real model calls in this phase are Task 1 Step 6 (one `curl` to the `test` echo alias, which costs nothing) and Task 11's live walk.
- Ports: backend 8092, speech 8100, Postgres 5434 (local compose), **proxy 4002** on host loopback (`llm-proxy:4000` inside compose), everything on loopback.
- **On this machine port 5434 is held by another project's database.** The compose Postgres for this repo is `yt-stream-testdb` on **5435** (`postgres:17-alpine`, password `localdev`). Backend tests: `cd backend && TEST_PG_PORT=5435 pnpm test && pnpm type-check`. `pnpm dev` for a manual check needs `PG_PORT=5435` in `backend/.env` (never commit `.env`).
- The proxy is **copied code**. Do not refactor, reformat or "improve" anything under `proxy/src` or `proxy/tests`; the only edits are the ones Task 1 names. Its tests are not part of this repo's test run.
- `CLAUDE_CODE_OAUTH_TOKEN` is a credential: it lives in `backend/.env` locally and in `~/yt-stream/.env` on the box, and never in a compose file, a doc or a commit.
- Git: work on branch `phase-03-claims`. Conventional commit prefixes (`feat`, `fix`, `test`, `docs`, `chore`) with a scope (`proxy`, `backend`, `frontend`, `deploy`). Plain messages, **no attribution trailers of any kind** (no Co-Authored-By, no "Generated with"). One commit per task unless the task says otherwise; each builds and passes tests. Never commit `.env`. Never push; the controller merges.
- Backend tests: `cd backend && TEST_PG_PORT=5435 pnpm test && pnpm type-check`. Frontend: before writing Next.js code, read the relevant guide under `frontend/node_modules/next/dist/docs/` (route handlers, `params` as a Promise). Tests: `cd frontend && pnpm test && pnpm type-check && pnpm lint`.
- Do not touch the running production stack on the box (`~/yt-stream`, `~/projects/yt-stream`, the compose services, the ngrok tunnel, the speech on port 8100). Task 11 uses the production speech read-only over a tunnel, which is what phase 1 did, and touches nothing else there.

## Review Focus

1. **A quote the model tidied: fixed capitalisation, straightened or curled quotes, a dropped "um", an ellipsis.** A person expects the claim to appear, marked unverified, with no speaker or time guessed, and to see in the drawer that the quote is not in the window. Pinned in Task 3 (`locateQuote answers null when one character differs`) and Task 5 (`an unverifiable quote is stored unverified with no speaker and no time`).
2. **The proxy is down, or its CLI is not logged in.** A person expects the transcript and speakers to keep flowing, a red "last call failed" line in the feed with the reason, and extraction to resume by itself, covering at most the last two minutes, once the proxy is back. Pinned in Task 5 (`a failing call stores an error row and yields no claims`), Task 6 (`a failed tick keeps the cursor and the next tick tries the same lines again`, `the fresh part never reaches back more than extract_max_s`) and Task 4 (`a 503 is retried once, a 400 is not`).
3. **A quote that runs from the end of one speaker's line into the start of the next, or words that occur twice in the window.** A person expects one speaker (the one who started the sentence), a time span that covers both lines, and the more recent occurrence when repeated. Pinned in Task 3 (`a quote across two lines takes the first line's speaker and spans both`, `the last occurrence wins`).
4. **Stop, or the source ending, a few seconds after the last tick.** A person expects the last things said to be extracted once, and nothing to be extracted or published after the session is stopped. Pinned in Task 6 (`release stops the interval and runs one last tick`, `a tick after stop does nothing`) and Task 5 (`a session's claims never point at another session`).
5. **Words that have no speaker yet (the first seconds, or a gap between turns) at extraction time.** A person expects the claim with `--` for its speaker and a correct time, not a dropped claim and not a guessed speaker. Pinned in Task 3 (`a quote on an unlabelled line locates with a null speaker`) and Task 8 (`the feed shows -- for a claim without a speaker`).

## File Structure

```
proxy/                                          NEW  retina/proxy copied: Dockerfile, proxy.yaml, pyproject, src/, tests/, README
backend/
  compose.local.yaml                            ~ llm-proxy service on 127.0.0.1:4002
  .env.example                                  ~ LLM_PROXY_URL, CLAUDE_CODE_OAUTH_TOKEN
  vitest.config.ts                              ~ LLM_PROXY_URL in TEST_ENV
  db/migrations/004_claims.sql                  NEW  llm_calls, claims
  src/config.ts                                 ~ LLM_PROXY_URL
  src/contracts.ts                              ~ Polarity, ClaimStatus, Claim, CallSummary, LlmCall, CallDetail, ExtractConfig, Snapshot.claims/.calls, LiveEvent call/claims.new
  src/agents/llm-client.ts                      NEW  LlmRequest, LlmResponse, LlmClient, toOutputSchema, proxyLlmClient (fetch)
  src/agents/__fakes__/fake-llm.ts              NEW  fakeLlm(replies)
  src/agents/prompts/registry.ts                NEW  Prompt, loadPrompt, listVersions, latestVersion
  src/agents/prompts/extract/v1.md              NEW  the extraction prompt
  src/agents/extract.ts                         NEW  ExtractOutput, runExtraction
  src/pipeline/lines.ts                         NEW  Line, segmentsToLines (pure)
  src/pipeline/window.ts                        NEW  Window, selectWindow, renderLine, renderWindow (pure)
  src/pipeline/evidence.ts                      NEW  normalise, locateQuote, isDuplicate (pure)
  src/repositories/calls.ts                     NEW  insert, get, latest, toSummary
  src/repositories/claims.ts                    NEW  insertMany, list, latest, forCall
  src/ingest/extractor.ts                       NEW  createExtractor, extractorFactory
  src/ingest/session-runner.ts                  ~ optional extractor factory; start on connect, stop and flush on release
  src/index.ts                                  ~ proxyLlmClient, extractorFactory
  src/routes/snapshot.ts                        ~ claims and calls in the snapshot
  src/routes/sessions.routes.ts                 ~ POST validates ExtractConfig and the prompt version
  src/routes/claims.routes.ts                   NEW  GET /sessions/:id/claims
  src/routes/calls.routes.ts                    NEW  GET /calls/:id
  src/app.ts                                    ~ mounts both
  test/contracts.test.ts test/lines.test.ts test/window.test.ts test/evidence.test.ts test/llm-client.test.ts
  test/registry.test.ts test/extract.test.ts test/claims-repo.test.ts test/extractor.test.ts
  test/session-runner.test.ts test/app.test.ts
frontend/
  lib/api/schemas.ts                            ~ mirror of the contract additions
  lib/api/sessions.ts                           ~ getCall
  lib/api/call-detail.ts                        NEW  browser fetch of /api/calls/:id
  lib/session-state.ts                          ~ claims, calls, two applyEvent cases
  lib/claims.ts                                 NEW  polarityGlyph, claimTime, lastCallLine (pure)
  lib/quote-mark.ts                             NEW  markQuote (pure)
  app/api/calls/[id]/route.ts                   NEW  proxies the call detail
  components/session/claims-feed.tsx            NEW
  components/session/audit-drawer.tsx           NEW
  components/session/session-view.tsx           ~ layout with the feed and the drawer
  components/session/use-session-stream.ts      ~ new event types
  lib/session-state.test.ts lib/claims.test.ts lib/quote-mark.test.ts lib/api/schemas.test.ts (NEW)
deploy/compose.yaml                             ~ llm-proxy service, LLM_PROXY_URL for the api
deploy/auto-deploy.sh                           ~ rebuilds llm-proxy when proxy/ changed
deploy/README.md README.md backend/.env.example docs/PROGRESS.md docs/phases/phase-03-claims.md (NEW)
```

---

## Task 1: The proxy package and its wiring

**Files:**
- Create: `proxy/` (copied)
- Modify: `backend/compose.local.yaml`, `backend/.env.example`, `backend/src/config.ts`, `backend/vitest.config.ts`
- Modify: `deploy/compose.yaml`, `deploy/auto-deploy.sh`

**Interfaces:**
- Produces: `config.LLM_PROXY_URL: string` (default `http://127.0.0.1:4002`), consumed by Task 4. The proxy's aliases `sonnet`, `opus`, `haiku`, `test` (from `proxy/proxy.yaml`).

- [ ] **Step 1: Copy the proxy**

From the repo root:

```bash
rsync -a --exclude .venv --exclude __pycache__ --exclude .pytest_cache /root/ai/fiber/retina/proxy/ proxy/
ls proxy   # Dockerfile README.md proxy.yaml pyproject.toml src start.sh tests .dockerignore .gitignore
```

The code under `proxy/src` and `proxy/tests` is not edited. Three text edits, and nothing else:

1. `proxy/pyproject.toml`: `name = "yt-stream-proxy"` and `description = "yt-stream's LLM gateway: the Anthropic Messages API in front of Claude Code"`.
2. `proxy/README.md`: the first paragraph's last sentence becomes "It has no auth, so it is reachable only on the compose network (and on host loopback 4002 in `backend/compose.local.yaml`)." The `Run` section's command becomes `cd ../backend && docker compose -f compose.local.yaml up -d --build llm-proxy   # :4002 on the host`, and "`~/retina/.env` on the box" becomes "`~/yt-stream/.env` on the box". Replace every other "retina" in the README with "yt-stream".
3. `proxy/Dockerfile`: the first comment block's first line becomes `# The llm-proxy, as a service of the compose stack (backend/compose.local.yaml`; the build line becomes `#   docker build -t yt-stream-llm-proxy proxy`.

`proxy.yaml` is kept as is: its `sonnet`, `opus`, `haiku` and `test` aliases are what the spec asks for, plus `opus`, which costs nothing to keep.

- [ ] **Step 2: Local compose and env**

`backend/compose.local.yaml`, add after the `postgres` service and before `volumes:`:

```yaml
  # The llm-proxy (../proxy), the one door to the models. Published on host loopback 4002
  # for `pnpm dev`, which sets LLM_PROXY_URL=http://127.0.0.1:4002. The login is
  # CLAUDE_CODE_OAUTH_TOKEN, which compose reads from backend/.env (make one with
  # `claude setup-token`); without it the proxy starts and refuses every Claude call as
  # "not logged in". Rebuild after changing proxy/:
  #   docker compose -f compose.local.yaml up -d --build llm-proxy
  llm-proxy:
    build: ../proxy
    ports:
      - "127.0.0.1:4002:4000"
    environment:
      CLAUDE_CODE_OAUTH_TOKEN: ${CLAUDE_CODE_OAUTH_TOKEN:-}
```

Update the file's header comment: "Local infrastructure for `pnpm dev` and the tests: Postgres and the llm-proxy."

`backend/.env.example`, append:

```
# The llm-proxy of compose.local.yaml. Inside the box's compose it is http://llm-proxy:4000.
LLM_PROXY_URL=http://127.0.0.1:4002
# The proxy's Claude Code login, read by compose. Make one with `claude setup-token`.
CLAUDE_CODE_OAUTH_TOKEN=
```

- [ ] **Step 3: Backend config**

`backend/src/config.ts`, add to `Env` after `SPEECH_URL`:

```ts
  // The llm-proxy. Host loopback 4002 is where compose.local.yaml publishes it; inside compose it is http://llm-proxy:4000.
  LLM_PROXY_URL: z.url().default("http://127.0.0.1:4002"),
```

`backend/vitest.config.ts`, add to `TEST_ENV` after `SPEECH_URL`: `LLM_PROXY_URL: "http://127.0.0.1:1",` (a port nothing listens on, so a test that reaches for the real proxy fails fast).

- [ ] **Step 4: The box's compose and deploy script**

`deploy/compose.yaml`: add a service between `postgres` and `api`:

```yaml
  # The llm-proxy, built from the clone. No published port: only the api calls it. The
  # login is CLAUDE_CODE_OAUTH_TOKEN in ~/yt-stream/.env; without it the stack still
  # comes up and every extraction call is stored as a failed call.
  llm-proxy:
    build: ../projects/yt-stream/proxy
    image: yt-stream-llm-proxy:local
    restart: unless-stopped
    environment:
      CLAUDE_CODE_OAUTH_TOKEN: ${CLAUDE_CODE_OAUTH_TOKEN:-}
```

In the `api` service: add `LLM_PROXY_URL: http://llm-proxy:4000` to `environment` after `SPEECH_URL`, and under `depends_on` add:

```yaml
      llm-proxy:
        condition: service_started
```

Extend the header comment's second paragraph: "The llm-proxy is a third container on the same private network."

`deploy/auto-deploy.sh`: replace the `if ! git diff --quiet "$before" "$after" -- backend deploy/compose.yaml; then ... fi` block with:

```bash
services=""
if ! git diff --quiet "$before" "$after" -- backend deploy/compose.yaml; then services="$services api"; fi
if ! git diff --quiet "$before" "$after" -- proxy; then services="$services llm-proxy"; fi
if [ -n "$services" ]; then
  # shellcheck disable=SC2086
  (cd "$STACK" && docker compose build $services && docker compose up -d) >> "$LOG" 2>&1
  echo "[$(date -Is)] rebuilt and restarted:$services" >> "$LOG"
fi
```

Update the script's header comment: "rebuilds the api image when backend/ changed and the proxy image when proxy/ changed".

- [ ] **Step 5: Type-check**

Run: `cd backend && pnpm type-check`
Expected: PASS.

- [ ] **Step 6: Bring the proxy up locally and prove the wire**

```bash
cd backend && docker compose -f compose.local.yaml up -d --build llm-proxy
curl -s 127.0.0.1:4002/healthz
curl -si 127.0.0.1:4002/v1/messages -H 'content-type: application/json' -H 'x-api-key: yt-stream' \
  -d '{"model":"test","max_tokens":20,"messages":[{"role":"user","content":"ping"}]}'
```

Expected: `healthz` answers 200; the second call answers 200 with `"content":[{"type":"text","text":"echo: ping"}]` and the headers `X-LLM-Proxy-Model`, `X-LLM-Proxy-Project: yt-stream`. The image build downloads Node and the Claude Code CLI, so it takes a few minutes the first time. Nothing here needs a token: `test` is the echo provider.

- [ ] **Step 7: Commit**

```bash
git add proxy backend/compose.local.yaml backend/.env.example backend/src/config.ts backend/vitest.config.ts deploy/compose.yaml deploy/auto-deploy.sh
git commit -m "chore(proxy): the llm-proxy as the stack's third service, on 4002"
```

---

## Task 2: Contract, migration and repositories for calls and claims

**Files:**
- Create: `backend/db/migrations/004_claims.sql`
- Modify: `backend/src/contracts.ts`
- Create: `backend/src/repositories/calls.ts`, `backend/src/repositories/claims.ts`
- Test: `backend/test/contracts.test.ts`, `backend/test/claims-repo.test.ts`

**Interfaces:**
- Produces (TS, used by Tasks 3 to 9):
  - `Polarity = z.enum(["bullish", "bearish", "neutral", "none"])`, `ClaimStatus = z.enum(["ok", "unverified", "duplicate"])`.
  - `Claim { id: number; session_id: string; call_id: number; speaker_id: string | null; t0: number | null; t1: number | null; claim: string; topics: string[]; polarity: Polarity; quote: string; quote_verified: boolean; status: ClaimStatus; created_at: string }`
  - `CallSummary { id: number; session_id: string; step: string; prompt_version: string; model: string; window_t0: number; window_t1: number; attempt: number; input_tokens: number | null; output_tokens: number | null; cost_usd: number | null; latency_ms: number; error: string | null; claim_count: number; created_at: string }`
  - `LlmCall = CallSummary & { input: string; output: string | null; parsed: unknown }`
  - `CallDetail { call: LlmCall; claims: Claim[] }`
  - `ExtractConfig { extract: boolean; extract_interval_s: number; context_tail_s: number; extract_max_s: number; dedupe_n: number; extract_model: string; extract_prompt: string }`, every field with a default, parsed from `session.config`.
  - `Snapshot` gains `claims: Claim[]` and `calls: CallSummary[]`. `LiveEvent` gains `{ type: "call", data: CallSummary }` and `{ type: "claims.new", data: Claim[] }`.
  - `calls.insert(db, sessionId, input: NewCall): Promise<LlmCall>`, `calls.get(db, id: number): Promise<LlmCall | null>`, `calls.latest(db, sessionId, n): Promise<CallSummary[]>` (oldest first), `calls.toSummary(call: LlmCall, claimCount?: number): CallSummary`.
  - `claims.insertMany(db, sessionId, callId: number, items: NewClaim[]): Promise<Claim[]>` (in input order), `claims.list(db, sessionId, { from?, to?, limit? })`, `claims.latest(db, sessionId, n): Promise<Claim[]>` (oldest first), `claims.forCall(db, callId): Promise<Claim[]>`.

- [ ] **Step 1: Write the failing tests**

Append to `backend/test/contracts.test.ts`:

```ts
import { CallSummary, Claim, ExtractConfig, Snapshot } from "../src/contracts";

test("ExtractConfig fills every default from an empty session config and rejects bad values", () => {
  expect(ExtractConfig.parse({})).toEqual({
    extract: true, extract_interval_s: 30, context_tail_s: 60, extract_max_s: 120, dedupe_n: 20, extract_model: "sonnet", extract_prompt: "v1",
  });
  expect(ExtractConfig.parse({ speed: 2, extract_model: "haiku" }).extract_model).toBe("haiku");
  expect(ExtractConfig.safeParse({ extract_interval_s: 0 }).success).toBe(false);
  expect(ExtractConfig.safeParse({ extract_prompt: "latest" }).success).toBe(false);
});

test("claim and call events parse and the snapshot carries both lists", () => {
  const claim = {
    id: 1, session_id: "s", call_id: 7, speaker_id: null, t0: null, t1: null, claim: "x", topics: ["fed"],
    polarity: "none", quote: "x", quote_verified: false, status: "unverified", created_at: "2026-09-28T00:00:00.000Z",
  };
  expect(Claim.parse(claim).status).toBe("unverified");
  expect(Claim.safeParse({ ...claim, polarity: "up" }).success).toBe(false);
  const call = {
    id: 7, session_id: "s", step: "extract", prompt_version: "v1", model: "sonnet", window_t0: 0, window_t1: 30, attempt: 1,
    input_tokens: 10, output_tokens: 5, cost_usd: 0.001, latency_ms: 800, error: null, claim_count: 1, created_at: "2026-09-28T00:00:00.000Z",
  };
  expect(CallSummary.parse(call).claim_count).toBe(1);
  expect(LiveEvent.parse({ seq: 1, type: "claims.new", data: [claim] }).type).toBe("claims.new");
  expect(LiveEvent.parse({ seq: 2, type: "call", data: call }).type).toBe("call");
  expect(Snapshot.safeParse({ session: {}, segments: [], health: null, speakers: [], seq: 0 }).success).toBe(false);
});
```

(`LiveEvent` is already imported at the top of that file.)

Create `backend/test/claims-repo.test.ts`:

```ts
import { afterAll, expect, test } from "vitest";

import { closePool } from "../src/db";
import * as calls from "../src/repositories/calls";
import * as claims from "../src/repositories/claims";
import * as sessions from "../src/repositories/sessions";
import { inRollback } from "./db";

afterAll(closePool);

const URL = "https://www.youtube.com/watch?v=QB5BNdBFujE";
const newSession = (tx: Parameters<typeof sessions.create>[0]) => sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });

const newCall = (error: string | null = null): calls.NewCall => ({
  step: "extract", promptVersion: "v1", model: "sonnet", windowT0: 0, windowT1: 30, attempt: 1,
  input: "## new lines\n[00:01 S1] rates will fall", output: error ? null : '{"claims":[]}', parsed: error ? null : { claims: [] },
  inputTokens: error ? null : 120, outputTokens: error ? null : 9, costUsd: error ? null : 0.002, latencyMs: 750, error,
});
const newClaim = (claim: string, status: claims.NewClaim["status"] = "ok"): claims.NewClaim => ({
  speakerId: status === "ok" ? "S1" : null, t0: status === "ok" ? 1 : null, t1: status === "ok" ? 3 : null,
  claim, topics: ["rates"], polarity: "bearish", quote: "rates will fall", quoteVerified: status === "ok", status,
});

test("insert returns the full call, get finds it, latest lists summaries oldest first with claim counts", async () => {
  await inRollback(async (tx) => {
    const s = await newSession(tx);
    const first = await calls.insert(tx, s.id, newCall());
    expect(first).toMatchObject({ step: "extract", prompt_version: "v1", attempt: 1, claim_count: 0, error: null, parsed: { claims: [] } });
    expect(typeof first.id).toBe("number");
    await claims.insertMany(tx, s.id, first.id, [newClaim("a"), newClaim("b", "unverified")]);
    const failed = await calls.insert(tx, s.id, newCall("llm-proxy unreachable"));
    expect((await calls.get(tx, first.id))?.claim_count).toBe(2);
    expect(await calls.get(tx, 987654321)).toBeNull();
    const summaries = await calls.latest(tx, s.id, 10);
    expect(summaries.map((c) => [c.id, c.claim_count, c.error])).toEqual([[first.id, 2, null], [failed.id, 0, "llm-proxy unreachable"]]);
    expect("input" in summaries[0]!).toBe(false);
    expect(calls.toSummary(first, 2)).toEqual(summaries[0]);
  });
});

test("claims keep input order, list filters by t0 but keeps unverified ones, latest and forCall answer", async () => {
  await inRollback(async (tx) => {
    const s = await newSession(tx);
    const call = await calls.insert(tx, s.id, newCall());
    const stored = await claims.insertMany(tx, s.id, call.id, [
      { ...newClaim("early"), t0: 1, t1: 2 }, { ...newClaim("late"), t0: 50, t1: 52 }, newClaim("nowhere", "unverified"), newClaim("again", "duplicate"),
    ]);
    expect(stored.map((c) => c.claim)).toEqual(["early", "late", "nowhere", "again"]);
    expect(stored[0]).toMatchObject({ call_id: call.id, speaker_id: "S1", topics: ["rates"], polarity: "bearish", quote_verified: true, status: "ok" });
    expect(stored[2]).toMatchObject({ speaker_id: null, t0: null, quote_verified: false, status: "unverified" });
    expect((await claims.list(tx, s.id, { from: 10, to: 60 })).map((c) => c.claim)).toEqual(["late", "nowhere", "again"]);
    expect((await claims.latest(tx, s.id, 2)).map((c) => c.claim)).toEqual(["nowhere", "again"]);
    expect((await claims.forCall(tx, call.id)).length).toBe(4);
    expect(await claims.insertMany(tx, s.id, call.id, [])).toEqual([]);
  });
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd backend && TEST_PG_PORT=5435 pnpm test`
Expected: FAIL. `ExtractConfig`, `Claim`, `CallSummary` are not exported; the repositories do not exist.

- [ ] **Step 3: Migration**

`backend/db/migrations/004_claims.sql`:

```sql
-- Phase 3: claims. Additive only; the previous image never reads these tables.

-- One row per model call, ok or not: the audit trail behind every claim. input is the
-- rendered user message (the window and the prior claims); the system prompt is
-- src/agents/prompts/<step>/<prompt_version>.md in the repo, and a version is never edited.
create table llm_calls (
  id             bigserial primary key,
  session_id     uuid not null references sessions (id),
  step           text not null,
  prompt_version text not null,
  model          text not null,
  window_t0      double precision not null,
  window_t1      double precision not null,
  attempt        integer not null default 1,
  input          text not null,
  output         text,
  parsed         jsonb,
  input_tokens   integer,
  output_tokens  integer,
  cost_usd       double precision,
  latency_ms     integer not null,
  error          text,
  created_at     timestamptz not null default now()
);
create index llm_calls_session_id_idx on llm_calls (session_id, id);

-- One row per claim the model returned, whatever the evidence check said. speaker_id,
-- t0 and t1 come from the transcript line the quote was found in, never from the model,
-- and are null when the quote was not found (status unverified).
create table claims (
  id             bigserial primary key,
  session_id     uuid not null references sessions (id),
  call_id        bigint not null references llm_calls (id),
  speaker_id     text,
  t0             double precision,
  t1             double precision,
  claim          text not null,
  topics         text[] not null default '{}',
  polarity       text not null check (polarity in ('bullish', 'bearish', 'neutral', 'none')),
  quote          text not null,
  quote_verified boolean not null,
  status         text not null check (status in ('ok', 'unverified', 'duplicate')),
  created_at     timestamptz not null default now()
);
create index claims_session_id_idx on claims (session_id, id);
create index claims_call_idx on claims (call_id);
```

- [ ] **Step 4: Contract**

In `backend/src/contracts.ts`, after `TurnsUpdate`:

```ts
export const Polarity = z.enum(["bullish", "bearish", "neutral", "none"]);
export type Polarity = z.infer<typeof Polarity>;

export const ClaimStatus = z.enum(["ok", "unverified", "duplicate"]);
export type ClaimStatus = z.infer<typeof ClaimStatus>;

export const Claim = z.object({
  id: z.number(),
  session_id: z.string(),
  call_id: z.number(),
  speaker_id: z.string().nullable(),
  t0: z.number().nullable(),
  t1: z.number().nullable(),
  claim: z.string(),
  topics: z.array(z.string()),
  polarity: Polarity,
  quote: z.string(),
  quote_verified: z.boolean(),
  status: ClaimStatus,
  created_at: z.string(),
});
export type Claim = z.infer<typeof Claim>;

// What the feed and the SSE ring carry about a call; the texts stay behind GET /calls/:id.
export const CallSummary = z.object({
  id: z.number(),
  session_id: z.string(),
  step: z.string(),
  prompt_version: z.string(),
  model: z.string(),
  window_t0: z.number(),
  window_t1: z.number(),
  attempt: z.number(),
  input_tokens: z.number().nullable(),
  output_tokens: z.number().nullable(),
  cost_usd: z.number().nullable(),
  latency_ms: z.number(),
  error: z.string().nullable(),
  claim_count: z.number(),
  created_at: z.string(),
});
export type CallSummary = z.infer<typeof CallSummary>;

export const LlmCall = CallSummary.extend({ input: z.string(), output: z.string().nullable(), parsed: z.unknown() });
export type LlmCall = z.infer<typeof LlmCall>;

export const CallDetail = z.object({ call: LlmCall, claims: z.array(Claim) });
export type CallDetail = z.infer<typeof CallDetail>;

// Extraction settings, read out of session.config so a replay can change them without a deploy. Unknown keys are ignored.
export const ExtractConfig = z.object({
  extract: z.boolean().default(true),
  extract_interval_s: z.number().positive().default(30),
  context_tail_s: z.number().nonnegative().default(60),
  extract_max_s: z.number().positive().default(120),
  dedupe_n: z.number().int().nonnegative().default(20),
  extract_model: z.string().min(1).default("sonnet"),
  extract_prompt: z.string().regex(/^v\d+$/).default("v1"),
});
export type ExtractConfig = z.infer<typeof ExtractConfig>;
```

`Snapshot` gains `claims: z.array(Claim), calls: z.array(CallSummary),` before `seq`. `LiveEvent` gains two members at the end:

```ts
  z.object({ seq: z.number(), type: z.literal("call"), data: CallSummary }),
  z.object({ seq: z.number(), type: z.literal("claims.new"), data: z.array(Claim) }),
```

`contracts.ts` will pass 200 lines with this. Split it: move `Speaker`, `WindowRecord`, `SpeakerDetail`, `TurnsUpdate`, `Match`, `Turn`, `DiarWindow` and the new claim types out? No: the contract is one file by design in both phases, and the frontend mirrors it by hand. Allow this one file to exceed the limit, and say so in a comment at its top: "One file on purpose: the frontend mirrors it line by line."

- [ ] **Step 5: Repositories**

`backend/src/repositories/calls.ts`:

```ts
import { CallSummary, LlmCall } from "../contracts";
import type { Queryable } from "../db";

interface SummaryRow {
  id: string;
  session_id: string;
  step: string;
  prompt_version: string;
  model: string;
  window_t0: number;
  window_t1: number;
  attempt: number;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd: number | null;
  latency_ms: number;
  error: string | null;
  claim_count: number;
  created_at: Date;
}
interface Row extends SummaryRow {
  input: string;
  output: string | null;
  parsed: unknown;
}

const SUMMARY = `c.id, c.session_id, c.step, c.prompt_version, c.model, c.window_t0, c.window_t1, c.attempt,
  c.input_tokens, c.output_tokens, c.cost_usd, c.latency_ms, c.error, c.created_at,
  (select count(*) from claims where claims.call_id = c.id)::int as claim_count`;
const FULL = `${SUMMARY}, c.input, c.output, c.parsed`;

// bigserial comes back as a string from pg.
const toSummaryRow = (row: SummaryRow): CallSummary => CallSummary.parse({ ...row, id: Number(row.id), created_at: row.created_at.toISOString() });
const toCall = (row: Row): LlmCall => LlmCall.parse({ ...row, id: Number(row.id), created_at: row.created_at.toISOString() });

export interface NewCall {
  step: string;
  promptVersion: string;
  model: string;
  windowT0: number;
  windowT1: number;
  attempt: number;
  input: string;
  output: string | null;
  parsed: unknown;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  latencyMs: number;
  error: string | null;
}

export async function insert(db: Queryable, sessionId: string, input: NewCall): Promise<LlmCall> {
  const { rows } = await db.query<Row>(
    `with c as (
       insert into llm_calls (session_id, step, prompt_version, model, window_t0, window_t1, attempt, input, output, parsed,
                              input_tokens, output_tokens, cost_usd, latency_ms, error)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       returning *
     ) select ${FULL} from c`,
    [
      sessionId, input.step, input.promptVersion, input.model, input.windowT0, input.windowT1, input.attempt, input.input, input.output,
      input.parsed === null || input.parsed === undefined ? null : JSON.stringify(input.parsed),
      input.inputTokens, input.outputTokens, input.costUsd, input.latencyMs, input.error,
    ],
  );
  return toCall(rows[0]!);
}

export async function get(db: Queryable, id: number): Promise<LlmCall | null> {
  const { rows } = await db.query<Row>(`select ${FULL} from llm_calls c where c.id = $1`, [id]);
  return rows[0] ? toCall(rows[0]) : null;
}

/** The last `n` calls of a session, oldest first, so the feed's head is the newest. */
export async function latest(db: Queryable, sessionId: string, n: number): Promise<CallSummary[]> {
  const { rows } = await db.query<SummaryRow>(
    `select * from (select ${SUMMARY} from llm_calls c where c.session_id = $1 order by c.id desc limit $2) recent order by id asc`,
    [sessionId, n],
  );
  return rows.map(toSummaryRow);
}

/** The summary of a call just inserted, with the claim count the caller knows and the row does not yet. */
export function toSummary(call: LlmCall, claimCount: number = call.claim_count): CallSummary {
  const { input: _input, output: _output, parsed: _parsed, ...summary } = call;
  return { ...summary, claim_count: claimCount };
}
```

`backend/src/repositories/claims.ts`:

```ts
import { Claim, type ClaimStatus, type Polarity } from "../contracts";
import type { Queryable } from "../db";

interface Row {
  id: string;
  session_id: string;
  call_id: string;
  speaker_id: string | null;
  t0: number | null;
  t1: number | null;
  claim: string;
  topics: string[];
  polarity: string;
  quote: string;
  quote_verified: boolean;
  status: string;
  created_at: Date;
}

const COLUMNS = "id, session_id, call_id, speaker_id, t0, t1, claim, topics, polarity, quote, quote_verified, status, created_at";
// bigserial and bigint come back as strings from pg.
const toClaim = (row: Row): Claim => Claim.parse({ ...row, id: Number(row.id), call_id: Number(row.call_id), created_at: row.created_at.toISOString() });

export interface NewClaim {
  speakerId: string | null;
  t0: number | null;
  t1: number | null;
  claim: string;
  topics: string[];
  polarity: Polarity;
  quote: string;
  quoteVerified: boolean;
  status: ClaimStatus;
}

/** Stores the claims of one call in the order the model gave them; ids follow that order. */
export async function insertMany(db: Queryable, sessionId: string, callId: number, items: NewClaim[]): Promise<Claim[]> {
  const stored: Claim[] = [];
  for (const item of items) {
    const { rows } = await db.query<Row>(
      `insert into claims (session_id, call_id, speaker_id, t0, t1, claim, topics, polarity, quote, quote_verified, status)
       values ($1, $2, $3, $4, $5, $6, $7::text[], $8, $9, $10, $11) returning ${COLUMNS}`,
      [sessionId, callId, item.speakerId, item.t0, item.t1, item.claim, item.topics, item.polarity, item.quote, item.quoteVerified, item.status],
    );
    stored.push(toClaim(rows[0]!));
  }
  return stored;
}

/** Claims by stream time. An unverified claim has no time and is always included: hiding it would hide a failure. */
export async function list(db: Queryable, sessionId: string, range: { from?: number; to?: number; limit?: number }): Promise<Claim[]> {
  const { rows } = await db.query<Row>(
    `select ${COLUMNS} from claims
     where session_id = $1 and (t0 is null or (t0 >= $2 and t0 <= $3))
     order by id asc limit $4`,
    [sessionId, range.from ?? 0, range.to ?? Number.MAX_SAFE_INTEGER, range.limit ?? 1000],
  );
  return rows.map(toClaim);
}

/** The last `n` claims, oldest first. */
export async function latest(db: Queryable, sessionId: string, n: number): Promise<Claim[]> {
  const { rows } = await db.query<Row>(
    `select ${COLUMNS} from (select ${COLUMNS} from claims where session_id = $1 order by id desc limit $2) recent order by id asc`,
    [sessionId, n],
  );
  return rows.map(toClaim);
}

export async function forCall(db: Queryable, callId: number): Promise<Claim[]> {
  const { rows } = await db.query<Row>(`select ${COLUMNS} from claims where call_id = $1 order by id asc`, [callId]);
  return rows.map(toClaim);
}
```

- [ ] **Step 6: Run to verify they pass**

Run: `cd backend && TEST_PG_PORT=5435 pnpm test && pnpm type-check`
Expected: the two new test files PASS. `app.test.ts` and `session-runner.test.ts` may now fail type-check where they build a `Snapshot`; the snapshot route is Task 7, so for now `buildSnapshot` must return the new fields: add `claims: await claims.latest(db, session.id, 50)` and `calls: await calls.latest(db, session.id, 10)` to `backend/src/routes/snapshot.ts` here (with constants `SNAPSHOT_CLAIMS = 50`, `SNAPSHOT_CALLS = 10`), so the branch type-checks at every commit. Task 7 tests it.

- [ ] **Step 7: Commit**

```bash
git add backend/db/migrations/004_claims.sql backend/src/contracts.ts backend/src/repositories/calls.ts backend/src/repositories/claims.ts backend/src/routes/snapshot.ts backend/test/contracts.test.ts backend/test/claims-repo.test.ts
git commit -m "feat(backend): llm_calls and claims schema, contract and repositories"
```

---

## Task 3: Pure pipeline: lines, window, evidence

**Files:**
- Create: `backend/src/pipeline/lines.ts`, `backend/src/pipeline/window.ts`, `backend/src/pipeline/evidence.ts`
- Test: `backend/test/lines.test.ts`, `backend/test/window.test.ts`, `backend/test/evidence.test.ts`

**Interfaces:**
- Consumes: `Segment`, `Claim` from Task 2's contract.
- Produces (used by Tasks 5 and 6):
  - `Line { segment_id: number; t0: number; t1: number; speaker_id: string | null; text: string }`
  - `segmentsToLines(segments: Segment[]): Line[]`: one line per run of words with the same speaker inside a segment, unlabelled words folded into their neighbour the way the frontend's `transcript-lines.ts` does; a segment without words is one unlabelled line with the segment text.
  - `Window { context: Line[]; fresh: Line[]; t0: number; t1: number }`
  - `selectWindow(lines: Line[], cursorT: number, cfg: { context_tail_s: number; extract_max_s: number }): Window | null`: null when nothing is fresh.
  - `mmss(t: number): string`, `renderLine(line: Line): string` gives `[mm:ss S3] text` (`--` when unlabelled), `renderWindow(window: Window, prior: { claim: string }[]): string`.
  - `normalise(text: string): string` (whitespace runs to one space, trimmed).
  - `Located { speaker_id: string | null; t0: number; t1: number }`, `locateQuote(lines: Line[], quote: string): Located | null`.
  - `isDuplicate(candidate: { claim: string; quote: string }, prior: { claim: string; quote: string }[]): boolean`.

- [ ] **Step 1: Write the failing tests**

`backend/test/lines.test.ts`:

```ts
import { expect, test } from "vitest";

import type { Segment } from "../src/contracts";
import { segmentsToLines } from "../src/pipeline/lines";

const w = (text: string, t0: number, speaker_id: string | null) => ({ w: text, t0, t1: t0 + 0.4, p: 1, speaker_id });
const segment = (id: number, words: Segment["words"], text = words.map((x) => x.w).join(" ")): Segment => ({
  id, session_id: "s", t0: words[0]?.t0 ?? 0, t1: words.at(-1)?.t1 ?? 1, text, words,
});

test("a segment splits into runs of the same speaker with the run's time span", () => {
  const lines = segmentsToLines([segment(1, [w("a", 0, "S1"), w("b", 1, "S1"), w("c", 2, "S2")])]);
  expect(lines).toEqual([
    { segment_id: 1, t0: 0, t1: 1.4, speaker_id: "S1", text: "a b" },
    { segment_id: 1, t0: 2, t1: 2.4, speaker_id: "S2", text: "c" },
  ]);
});

test("an unlabelled word joins its previous neighbour, or the first labelled one when it leads", () => {
  const lines = segmentsToLines([segment(1, [w("um", 0, null), w("a", 1, "S1"), w("b", 2, null), w("c", 3, "S2")])]);
  expect(lines.map((l) => [l.speaker_id, l.text])).toEqual([["S1", "um a b"], ["S2", "c"]]);
});

test("a segment with no labels at all is one unlabelled line, and one without words uses the segment text", () => {
  expect(segmentsToLines([segment(2, [w("a", 0, null), w("b", 1, null)])])).toEqual([{ segment_id: 2, t0: 0, t1: 1.4, speaker_id: null, text: "a b" }]);
  expect(segmentsToLines([segment(3, [], "raw text")])).toEqual([{ segment_id: 3, t0: 0, t1: 1, speaker_id: null, text: "raw text" }]);
});
```

`backend/test/window.test.ts`:

```ts
import { expect, test } from "vitest";

import type { Line } from "../src/pipeline/lines";
import { mmss, renderLine, renderWindow, selectWindow } from "../src/pipeline/window";

const line = (t0: number, t1: number, text: string, speaker_id: string | null = "S1"): Line => ({ segment_id: 1, t0, t1, speaker_id, text });
const cfg = { context_tail_s: 60, extract_max_s: 120 };
const minute = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => line((from + i) * 10, (from + i) * 10 + 9, `line ${from + i}`));

test("at the start everything is fresh and there is no context", () => {
  const window = selectWindow(minute(0, 3), 0, cfg);
  expect(window).toEqual({ context: [], fresh: minute(0, 3), t0: 0, t1: 29 });
});

test("lines ending at or before the cursor are context within the tail, later ones are fresh", () => {
  const lines = minute(0, 12); // t 0 to 119
  const window = selectWindow(lines, 60, cfg)!;
  expect(window.fresh.map((l) => l.t0)).toEqual([60, 70, 80, 90, 100, 110]);
  expect(window.context.map((l) => l.t0)).toEqual([0, 10, 20, 30, 40, 50]);
  expect([window.t0, window.t1]).toEqual([0, 119]);
});

test("nothing fresh means no window", () => {
  expect(selectWindow(minute(0, 3), 29, cfg)).toBeNull();
  expect(selectWindow([], 0, cfg)).toBeNull();
});

test("the fresh part never reaches back more than extract_max_s", () => {
  const lines = minute(0, 30); // t 0 to 299, cursor still at 0 after a long outage
  const window = selectWindow(lines, 0, cfg)!;
  expect(window.fresh[0]?.t0).toBe(180);
  expect(window.context.map((l) => l.t0)).toEqual([120, 130, 140, 150, 160, 170]);
});

test("rendering: mm:ss, the speaker tag, the sections", () => {
  expect([mmss(0), mmss(65.7), mmss(3600)]).toEqual(["00:00", "01:05", "60:00"]);
  expect(renderLine(line(65.7, 70, "hello there", "S3"))).toBe("[01:05 S3] hello there");
  expect(renderLine(line(1, 2, "x", null))).toBe("[00:01 --] x");
  const rendered = renderWindow({ context: [line(0, 5, "before")], fresh: [line(60, 65, "after", "S2")], t0: 0, t1: 65 }, [{ claim: "Rates will fall." }]);
  expect(rendered).toBe(
    "## already extracted\n- Rates will fall.\n\n## context (already handled, for reference only)\n[00:00 S1] before\n\n## new lines (extract from these)\n[01:00 S2] after",
  );
  expect(renderWindow({ context: [], fresh: [line(0, 1, "a")], t0: 0, t1: 1 }, [])).toContain("## already extracted\n(none)\n\n## context (already handled, for reference only)\n(none)");
});
```

`backend/test/evidence.test.ts`:

```ts
import { expect, test } from "vitest";

import { isDuplicate, locateQuote, normalise } from "../src/pipeline/evidence";
import type { Line } from "../src/pipeline/lines";

const line = (t0: number, t1: number, text: string, speaker_id: string | null = "S1"): Line => ({ segment_id: 1, t0, t1, speaker_id, text });
const lines = [
  line(0, 4, "Welcome back to Bloomberg This Weekend.", "S8"),
  line(4, 9, "The Fed will cut in   December, I think", "S11"),
  line(9, 12, "rates are heading lower.", "S11"),
  line(12, 15, "rates are heading lower, you said?", "S8"),
];

test("normalise collapses whitespace and trims, nothing else", () => {
  expect(normalise("  The Fed\twill\n cut  ")).toBe("The Fed will cut");
  expect(normalise("Rates")).not.toBe("rates");
});

test("a quote inside one line gives that line's speaker and time", () => {
  expect(locateQuote(lines, "The Fed will cut in December")).toEqual({ speaker_id: "S11", t0: 4, t1: 9 });
});

test("a quote across two lines takes the first line's speaker and spans both", () => {
  expect(locateQuote(lines, "I think rates are heading lower.")).toEqual({ speaker_id: "S11", t0: 4, t1: 12 });
});

test("the last occurrence wins", () => {
  expect(locateQuote(lines, "rates are heading lower")).toEqual({ speaker_id: "S8", t0: 12, t1: 15 });
});

test("locateQuote answers null when one character differs, and for an empty quote", () => {
  expect(locateQuote(lines, "the Fed will cut in December")).toBeNull();
  expect(locateQuote(lines, "The Fed will cut in December...")).toBeNull();
  expect(locateQuote(lines, "   ")).toBeNull();
  expect(locateQuote([], "anything")).toBeNull();
});

test("a quote on an unlabelled line locates with a null speaker", () => {
  expect(locateQuote([line(0, 2, "oil to ninety dollars", null)], "oil to ninety")).toEqual({ speaker_id: null, t0: 0, t1: 2 });
});

test("isDuplicate matches a prior claim's text or quote after normalising and lower-casing, and never on an empty quote", () => {
  const prior = [{ claim: "The Fed will cut in December.", quote: "The Fed will cut in   December" }];
  expect(isDuplicate({ claim: "the fed will cut in december.", quote: "something else" }, prior)).toBe(true);
  expect(isDuplicate({ claim: "A different claim", quote: "The Fed will cut in December" }, prior)).toBe(true);
  expect(isDuplicate({ claim: "A different claim", quote: "other words" }, prior)).toBe(false);
  expect(isDuplicate({ claim: "A different claim", quote: "" }, [{ claim: "x", quote: "" }])).toBe(false);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd backend && TEST_PG_PORT=5435 pnpm test -- lines window evidence`
Expected: FAIL, modules missing.

- [ ] **Step 3: Implement**

`backend/src/pipeline/lines.ts`:

```ts
import type { Segment } from "../contracts";

export interface Line {
  segment_id: number;
  t0: number;
  t1: number;
  speaker_id: string | null;
  text: string;
}

/** An unlabelled word takes its previous neighbour's speaker, or the first labelled one when it leads, so a filler never splits a sentence. Mirrors frontend/lib/transcript-lines.ts. */
function fold(ids: (string | null)[]): (string | null)[] {
  const first = ids.find((id) => id !== null) ?? null;
  let previous: string | null = null;
  return ids.map((id) => {
    previous = id ?? previous;
    return previous ?? first;
  });
}

/** One line per run of words by the same speaker, the unit the model quotes from and the evidence check attributes to. */
export function segmentsToLines(segments: Segment[]): Line[] {
  return segments.flatMap((segment) => {
    if (segment.words.length === 0) return [{ segment_id: segment.id, t0: segment.t0, t1: segment.t1, speaker_id: null, text: segment.text }];
    const ids = fold(segment.words.map((word) => word.speaker_id));
    const lines: Line[] = [];
    segment.words.forEach((word, i) => {
      const speaker = ids[i] ?? null;
      const last = lines.at(-1);
      if (last && last.speaker_id === speaker) {
        last.text = `${last.text} ${word.w}`;
        last.t1 = word.t1;
        return;
      }
      lines.push({ segment_id: segment.id, t0: word.t0, t1: word.t1, speaker_id: speaker, text: word.w });
    });
    return lines;
  });
}
```

`backend/src/pipeline/window.ts`:

```ts
import type { Line } from "./lines";

export interface Window {
  context: Line[];
  fresh: Line[];
  t0: number;
  t1: number;
}

export interface WindowConfig {
  context_tail_s: number;
  extract_max_s: number;
}

/**
 * The lines since the cursor (fresh), preceded by the tail before them (context). The fresh
 * part never reaches back more than extract_max_s, so an outage cannot grow one call without bound.
 */
export function selectWindow(lines: Line[], cursorT: number, cfg: WindowConfig): Window | null {
  const last = lines.at(-1);
  if (!last) return null;
  const bound = Math.max(cursorT, last.t1 - cfg.extract_max_s);
  const fresh = lines.filter((line) => line.t1 > bound);
  if (fresh.length === 0) return null;
  const context = lines.filter((line) => line.t1 <= bound && line.t1 > bound - cfg.context_tail_s);
  const first = context[0] ?? fresh[0]!;
  return { context, fresh, t0: first.t0, t1: fresh.at(-1)!.t1 };
}

/** Stream seconds as mm:ss; minutes keep counting past an hour, since the model only needs an order. */
export function mmss(t: number): string {
  const whole = Math.floor(t);
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

export function renderLine(line: Line): string {
  return `[${mmss(line.t0)} ${line.speaker_id ?? "--"}] ${line.text}`;
}

const NONE = "(none)";

/** The user message: the sections the prompt (agents/prompts/extract) names, in this order. */
export function renderWindow(window: Window, prior: { claim: string }[]): string {
  const already = prior.length > 0 ? prior.map((c) => `- ${c.claim}`).join("\n") : NONE;
  const context = window.context.length > 0 ? window.context.map(renderLine).join("\n") : NONE;
  const fresh = window.fresh.map(renderLine).join("\n");
  return `## already extracted\n${already}\n\n## context (already handled, for reference only)\n${context}\n\n## new lines (extract from these)\n${fresh}`;
}
```

`backend/src/pipeline/evidence.ts`:

```ts
import type { Line } from "./lines";

export function normalise(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export interface Located {
  speaker_id: string | null;
  t0: number;
  t1: number;
}

/**
 * The evidence check. The quote must be a substring of the lines' text with only whitespace
 * forgiven; the line it starts in names the speaker, so the model never chooses who spoke.
 * The last occurrence wins: the new lines come after the context, and a repeat is theirs.
 */
export function locateQuote(lines: Line[], quote: string): Located | null {
  const needle = normalise(quote);
  if (needle === "") return null;
  const spans: { start: number; end: number }[] = [];
  let joined = "";
  for (const line of lines) {
    const text = normalise(line.text);
    if (joined !== "") joined += " ";
    spans.push({ start: joined.length, end: joined.length + text.length });
    joined += text;
  }
  const at = joined.lastIndexOf(needle);
  if (at === -1) return null;
  const end = at + needle.length;
  const hit = lines.filter((_, i) => spans[i]!.end > at && spans[i]!.start < end);
  const first = hit[0];
  const last = hit.at(-1);
  if (!first || !last) return null;
  return { speaker_id: first.speaker_id, t0: first.t0, t1: last.t1 };
}

const key = (text: string): string => normalise(text).toLowerCase();

/** A claim already shown to the model as extracted, or one whose quote is the same words. */
export function isDuplicate(candidate: { claim: string; quote: string }, prior: { claim: string; quote: string }[]): boolean {
  const claim = key(candidate.claim);
  const quote = key(candidate.quote);
  return prior.some((p) => key(p.claim) === claim || (quote !== "" && key(p.quote) === quote));
}
```

- [ ] **Step 4: Run to verify they pass**

Run: `cd backend && TEST_PG_PORT=5435 pnpm test -- lines window evidence && pnpm type-check`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/pipeline/lines.ts backend/src/pipeline/window.ts backend/src/pipeline/evidence.ts backend/test/lines.test.ts backend/test/window.test.ts backend/test/evidence.test.ts
git commit -m "feat(backend): transcript lines, extraction window and the evidence check"
```

---

## Task 4: The proxy client, its fake, the prompt registry and the extraction prompt

**Files:**
- Create: `backend/src/agents/llm-client.ts`, `backend/src/agents/__fakes__/fake-llm.ts`
- Create: `backend/src/agents/prompts/registry.ts`, `backend/src/agents/prompts/extract/v1.md`
- Test: `backend/test/llm-client.test.ts`, `backend/test/registry.test.ts`

**Interfaces:**
- Consumes: `config.LLM_PROXY_URL` (Task 1), `RetryableError`, `UpstreamError`, `isTransient`, `TerminalError` from `lib/errors.ts`.
- Produces (used by Tasks 5 and 6):
  - `LlmRequest { model: string; system: string; user: string; maxTokens?: number; outputSchema?: Record<string, unknown> }`
  - `LlmResponse { text: string; model: string | null; stopReason: string | null; usage: { inputTokens: number; outputTokens: number }; costUsd: number | null; latencyMs: number }`
  - `LlmClient { complete(request: LlmRequest): Promise<LlmResponse> }`
  - `toOutputSchema(schema: z.ZodType): Record<string, unknown>`
  - `proxyLlmClient(options?: { baseUrl?: string; timeoutMs?: number; retryDelayMs?: number; sleep?: (ms: number) => Promise<void> }): LlmClient`
  - `fakeLlm(replies: Reply | Reply[]): { client: LlmClient; requests: LlmRequest[] }` where `Reply = string | Error | ((request: LlmRequest) => string)`; the last reply repeats.
  - `Prompt { step: string; version: string; model: string; maxTokens?: number; text: string }`, `loadPrompt(step, version, dir?)`, `listVersions(step, dir?)` (newest first), `latestVersion(step, dir?)`.

- [ ] **Step 1: Write the failing tests**

`backend/test/llm-client.test.ts`:

```ts
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { z } from "zod";
import { afterEach, expect, test } from "vitest";

import { proxyLlmClient, toOutputSchema } from "../src/agents/llm-client";
import { UpstreamError } from "../src/lib/errors";

interface Scripted {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

/** A stand-in proxy: answers the scripted responses in order and records what it was sent. */
function proxy(script: Scripted[]): Promise<{ url: string; server: Server; received: unknown[] }> {
  const received: unknown[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString()));
    req.on("end", () => {
      received.push({ path: req.url, headers: req.headers, body: JSON.parse(raw) });
      const next = script.shift() ?? { status: 500, body: { error: { message: "script exhausted" } } };
      res.writeHead(next.status, { "content-type": "application/json", ...next.headers });
      res.end(JSON.stringify(next.body));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server, received })));
}

const ok = (text: string): Scripted => ({
  status: 200,
  body: { id: "m", type: "message", role: "assistant", model: "claude-sonnet", content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: 40, output_tokens: 7 } },
  headers: { "x-llm-proxy-cost-usd": "0.0042", "x-llm-proxy-model": "claudecli/sonnet" },
});
const noSleep = async () => undefined;
let running: Server | null = null;
afterEach(() => running?.close());

test("a call sends the Messages shape with the schema and reads text, usage and the cost header", async () => {
  const { url, server, received } = await proxy([ok('{"claims":[]}')]);
  running = server;
  const client = proxyLlmClient({ baseUrl: url, sleep: noSleep });
  const schema = { type: "object", properties: { claims: { type: "array" } } };
  const response = await client.complete({ model: "sonnet", system: "sys", user: "usr", outputSchema: schema });
  expect(response).toMatchObject({ text: '{"claims":[]}', model: "claudecli/sonnet", stopReason: "end_turn", usage: { inputTokens: 40, outputTokens: 7 }, costUsd: 0.0042 });
  expect(response.latencyMs).toBeGreaterThanOrEqual(0);
  expect(received[0]).toMatchObject({
    path: "/v1/messages",
    headers: { "x-api-key": "yt-stream", "content-type": "application/json" },
    body: { model: "sonnet", system: "sys", messages: [{ role: "user", content: "usr" }], max_tokens: 8000, output_config: { format: { type: "json_schema", schema } } },
  });
});

test("a 503 is retried once, a 400 is not, and the proxy's retryable verdict is kept", async () => {
  const { url, server, received } = await proxy([
    { status: 503, body: { error: { message: "provider restarting", retryable: true } } },
    ok("second time lucky"),
    { status: 400, body: { error: { message: "bad request", retryable: false } } },
  ]);
  running = server;
  const client = proxyLlmClient({ baseUrl: url, sleep: noSleep });
  expect((await client.complete({ model: "sonnet", system: "s", user: "u" })).text).toBe("second time lucky");
  await expect(client.complete({ model: "sonnet", system: "s", user: "u" })).rejects.toMatchObject({ status: 400, retryable: false, message: expect.stringMatching(/bad request/) });
  expect(received).toHaveLength(3);
});

test("a 502 marked not retryable (the CLI is not logged in) is not retried", async () => {
  const { url, server, received } = await proxy([{ status: 502, body: { error: { message: "provider_not_logged_in", retryable: false } } }]);
  running = server;
  await expect(proxyLlmClient({ baseUrl: url, sleep: noSleep }).complete({ model: "sonnet", system: "s", user: "u" })).rejects.toBeInstanceOf(UpstreamError);
  expect(received).toHaveLength(1);
});

test("an unreachable proxy is a retryable 503 after one retry, and a non-Messages body is a 502", async () => {
  await expect(proxyLlmClient({ baseUrl: "http://127.0.0.1:1", sleep: noSleep }).complete({ model: "sonnet", system: "s", user: "u" })).rejects.toMatchObject({ status: 503, retryable: true });
  const { url, server } = await proxy([{ status: 200, body: { hello: "world" } }, { status: 200, body: { hello: "world" } }]);
  running = server;
  await expect(proxyLlmClient({ baseUrl: url, sleep: noSleep }).complete({ model: "sonnet", system: "s", user: "u" })).rejects.toMatchObject({ status: 502 });
});

test("toOutputSchema is plain JSON Schema without the dialect marker", () => {
  const schema = toOutputSchema(z.object({ claims: z.array(z.object({ claim: z.string() })) }));
  expect(schema).not.toHaveProperty("$schema");
  expect(schema).toMatchObject({ type: "object", properties: { claims: { type: "array" } }, required: ["claims"] });
});
```

`backend/test/registry.test.ts`:

```ts
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "vitest";

import { latestVersion, listVersions, loadPrompt } from "../src/agents/prompts/registry";

test("the shipped extract prompt loads with its frontmatter and schema slot", () => {
  const prompt = loadPrompt("extract", "v1");
  expect(prompt).toMatchObject({ step: "extract", version: "v1", model: "sonnet" });
  expect(prompt.text).toContain("{{schema}}");
  expect(prompt.text).toContain("## new lines");
  expect(listVersions("extract")).toContain("v1");
  expect(latestVersion("extract")).toMatch(/^v\d+$/);
});

test("versions sort numerically, and a bad file or version is a terminal error naming it", () => {
  const dir = mkdtempSync(join(tmpdir(), "prompts-"));
  mkdirSync(join(dir, "name"));
  writeFileSync(join(dir, "name", "v2.md"), "---\nstep: name\nversion: v2\nmodel: haiku\nmax_tokens: 400\n---\nSecond.");
  writeFileSync(join(dir, "name", "v10.md"), "---\nstep: name\nversion: v10\nmodel: haiku\n---\nTenth.");
  writeFileSync(join(dir, "name", "v3.md"), "---\nstep: extract\nversion: v3\nmodel: haiku\n---\nWrong step.");
  writeFileSync(join(dir, "name", "notes.md"), "not a prompt");
  expect(listVersions("name", dir)).toEqual(["v10", "v3", "v2"]);
  expect(latestVersion("name", dir)).toBe("v10");
  expect(loadPrompt("name", "v2", dir)).toEqual({ step: "name", version: "v2", model: "haiku", maxTokens: 400, text: "Second." });
  expect(() => loadPrompt("name", "v3", dir)).toThrow(/says it is for step "extract"/);
  expect(() => loadPrompt("name", "v9", dir)).toThrow(/no prompt name\/v9/);
  expect(() => loadPrompt("name", "latest", dir)).toThrow(/not a prompt version/);
  expect(() => listVersions("missing", dir)).toThrow(/no prompts for step "missing"/);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd backend && TEST_PG_PORT=5435 pnpm test -- llm-client registry`
Expected: FAIL, modules missing.

- [ ] **Step 3: The client**

`backend/src/agents/llm-client.ts`:

```ts
import { z } from "zod";

import { config } from "../config";
import { isTransient, RetryableError, UpstreamError } from "../lib/errors";
import { childLogger } from "../lib/logger";

const log = childLogger({ module: "llm-client" });

// Not a credential: the proxy reads it as the project the call is attributed to.
const PROJECT = "yt-stream";
// The wire requires a cap; this is generous, not a budget. `claude -p` ignores it.
const DEFAULT_MAX_TOKENS = 8000;
const REQUEST_TIMEOUT_MS = 300_000;
const RETRY_DELAY_MS = 2000;

export interface LlmRequest {
  /** A proxy alias from proxy/proxy.yaml (sonnet, opus, haiku, test), never a provider model id. */
  model: string;
  system: string;
  user: string;
  maxTokens?: number;
  /** JSON Schema the answer must match, enforced by the provider: with it the text that comes back is that object. */
  outputSchema?: Record<string, unknown>;
}

export interface LlmResponse {
  text: string;
  /** What the proxy resolved the alias to, when it says. */
  model: string | null;
  stopReason: string | null;
  usage: { inputTokens: number; outputTokens: number };
  costUsd: number | null;
  latencyMs: number;
}

/** Every model call goes through this. Tests hand in fakeLlm; nothing in a test reaches the proxy. */
export interface LlmClient {
  complete(request: LlmRequest): Promise<LlmResponse>;
}

const MessageBody = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  model: z.string().nullish(),
  stop_reason: z.string().nullish(),
  usage: z.object({ input_tokens: z.number().default(0), output_tokens: z.number().default(0) }),
});

const ErrorBody = z.object({ error: z.object({ message: z.string().optional(), retryable: z.boolean().optional() }).optional() });

/** The schema as the provider takes it: plain JSON Schema, without the dialect marker some reject. */
export function toOutputSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema);
  return rest;
}

export interface ProxyClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export function proxyLlmClient(options: ProxyClientOptions = {}): LlmClient {
  const baseUrl = (options.baseUrl ?? config.LLM_PROXY_URL).replace(/\/+$/, "");
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  async function once(request: LlmRequest): Promise<LlmResponse> {
    const started = Date.now();
    const body = {
      model: request.model,
      max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
      system: request.system,
      messages: [{ role: "user", content: request.user }],
      ...(request.outputSchema ? { output_config: { format: { type: "json_schema", schema: request.outputSchema } } } : {}),
    };
    let response: Response;
    try {
      response = await fetch(`${baseUrl}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": PROJECT, "anthropic-version": "2023-06-01" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new RetryableError(`llm-proxy gave no answer within ${timeoutMs / 1000} s`, { cause: error });
      }
      throw new UpstreamError(503, `llm-proxy unreachable at ${baseUrl}`, { cause: error, retryable: true });
    }
    const json: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const parsed = ErrorBody.safeParse(json);
      const message = parsed.success ? parsed.data.error?.message : undefined;
      throw new UpstreamError(response.status, `llm-proxy returned ${response.status}: ${message ?? "no message"}`, {
        retryable: parsed.success ? (parsed.data.error?.retryable ?? null) : null,
      });
    }
    const parsed = MessageBody.safeParse(json);
    if (!parsed.success) throw new UpstreamError(502, "llm-proxy answered outside the Messages shape", { retryable: false });
    const costHeader = response.headers.get("x-llm-proxy-cost-usd");
    const cost = Number(costHeader);
    return {
      text: parsed.data.content.filter((block) => block.type === "text").map((block) => block.text ?? "").join("").trim(),
      model: response.headers.get("x-llm-proxy-model") ?? parsed.data.model ?? null,
      stopReason: parsed.data.stop_reason ?? null,
      usage: { inputTokens: parsed.data.usage.input_tokens, outputTokens: parsed.data.usage.output_tokens },
      costUsd: costHeader !== null && Number.isFinite(cost) ? cost : null,
      latencyMs: Date.now() - started,
    };
  }

  return {
    async complete(request) {
      try {
        return await once(request);
      } catch (error) {
        // One retry for what the proxy itself calls transient; a typo'd alias or a missing login fails the same way every time.
        const transient = error instanceof RetryableError || (error instanceof UpstreamError && isTransient(error));
        if (!transient) throw error;
        log.warn({ model: request.model, err: error instanceof Error ? error.message : String(error) }, "transient model failure, retrying once");
        await sleep(retryDelayMs);
        return once(request);
      }
    },
  };
}
```

- [ ] **Step 4: The fake**

`backend/src/agents/__fakes__/fake-llm.ts`:

```ts
import type { LlmClient, LlmRequest, LlmResponse } from "../llm-client";

/** A string is the model's text; an Error is thrown, as the proxy client would; a function answers per request. */
export type Reply = string | Error | ((request: LlmRequest) => string);

export interface FakeLlm {
  client: LlmClient;
  /** Every request made, in order. */
  requests: LlmRequest[];
}

/** Answers from a queue of replies; the last one repeats, so one reply serves any number of calls. */
export function fakeLlm(replies: Reply | Reply[]): FakeLlm {
  const queue = Array.isArray(replies) ? [...replies] : [replies];
  const requests: LlmRequest[] = [];
  const client: LlmClient = {
    async complete(request): Promise<LlmResponse> {
      requests.push(request);
      const reply = queue.length > 1 ? queue.shift() : queue[0];
      if (reply === undefined) throw new Error("fakeLlm has no reply");
      if (reply instanceof Error) throw reply;
      const text = typeof reply === "function" ? reply(request) : reply;
      return { text, model: `fake/${request.model}`, stopReason: "end_turn", usage: { inputTokens: 100, outputTokens: 20 }, costUsd: 0.001, latencyMs: 5 };
    },
  };
  return { client, requests };
}
```

- [ ] **Step 5: The registry**

`backend/src/agents/prompts/registry.ts`:

```ts
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { TerminalError } from "../../lib/errors";

const PROMPTS_DIR = dirname(fileURLToPath(import.meta.url));

const Frontmatter = z.object({
  step: z.string().min(1),
  version: z.string().regex(/^v\d+$/),
  /** A proxy alias. The session config may name another. */
  model: z.string().min(1),
  /** Only for a step with a reason to cap its answer. */
  max_tokens: z.coerce.number().int().positive().optional(),
});

export interface Prompt {
  step: string;
  version: string;
  model: string;
  maxTokens?: number;
  /** The system text, with `{{schema}}` still in place. */
  text: string;
}

/** The file is `---`, `key: value` lines, `---`, then the prompt. Nothing here needs more YAML than that. */
function parsePromptFile(path: string): Prompt {
  const raw = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw new TerminalError(`${path} has no frontmatter`);
  const fields = Object.fromEntries(
    match[1]!
      .split("\n")
      .filter((line) => line.includes(":"))
      .map((line) => [line.slice(0, line.indexOf(":")).trim(), line.slice(line.indexOf(":") + 1).trim()]),
  );
  const parsed = Frontmatter.safeParse(fields);
  if (!parsed.success) throw new TerminalError(`${path} has bad frontmatter: ${parsed.error.issues[0]?.message}`, { cause: parsed.error });
  const { step, version, model, max_tokens: maxTokens } = parsed.data;
  return maxTokens === undefined ? { step, version, model, text: match[2]!.trim() } : { step, version, model, maxTokens, text: match[2]!.trim() };
}

const versionNumber = (version: string): number => Number(version.slice(1));

/** Every version of a step's prompt on disk, newest first. */
export function listVersions(step: string, dir = PROMPTS_DIR): string[] {
  let files: string[];
  try {
    files = readdirSync(join(dir, step)).filter((name) => /^v\d+\.md$/.test(name));
  } catch (error) {
    throw new TerminalError(`no prompts for step "${step}"`, { cause: error });
  }
  if (files.length === 0) throw new TerminalError(`no prompts for step "${step}"`);
  return files.map((name) => name.slice(0, -3)).sort((a, b) => versionNumber(b) - versionNumber(a));
}

export function latestVersion(step: string, dir = PROMPTS_DIR): string {
  return listVersions(step, dir)[0]!;
}

export function loadPrompt(step: string, version: string, dir = PROMPTS_DIR): Prompt {
  if (!/^v\d+$/.test(version)) throw new TerminalError(`"${version}" is not a prompt version`);
  const path = join(dir, step, `${version}.md`);
  if (!existsSync(path)) throw new TerminalError(`no prompt ${step}/${version}`);
  const prompt = parsePromptFile(path);
  if (prompt.step !== step) throw new TerminalError(`${step}/${version} says it is for step "${prompt.step}"`);
  if (prompt.version !== version) throw new TerminalError(`${step}/${version}.md says it is version "${prompt.version}"`);
  return prompt;
}
```

The prompt files must reach the container: `backend/Dockerfile` copies `src` whole, so `.md` files under `src/agents/prompts` are already included. Check `backend/.dockerignore` does not exclude `*.md`; if it does, add `!src/agents/prompts/**/*.md` after that line.

- [ ] **Step 6: The prompt**

`backend/src/agents/prompts/extract/v1.md`:

```markdown
---
step: extract
version: v1
model: sonnet
---
You watch a live financial news stream with a rolling transcript. Every 30 seconds you are shown the lines transcribed since the last time, with a little earlier context, and you pull out the claims made in the new lines.

Transcript lines are formatted `[mm:ss S3] text`: the stream time, the speaker id the diarizer assigned (`--` when it assigned none), then the words. Speech recognition is imperfect: capitalisation is inconsistent, punctuation is guessed, names may be misspelt, and a promo or a jingle may produce fragments. Read through that.

A claim is a checkable assertion about the world made by a speaker: a statement about a market, a company, an asset, an economy, a policy, a person or an event that could in principle turn out true or false, or a clear forecast or recommendation. Examples: "the Fed will cut in December", "Nvidia's data centre revenue doubled year on year", "oil is heading to 90 dollars", "we are underweight European banks".

Not a claim: a question, a greeting or a hand-off between hosts, a description of what is on screen, a promo or a sponsor read, filler, and a statement so vague that nothing could contradict it ("markets are interesting right now").

For each claim:

- `claim`: one sentence in your own words, in the third person, specific enough to be checked later, under 200 characters. Name the subject; do not write "he said" or "the guest thinks".
- `topics`: one to three short lowercase tags for what the claim is about, such as `fed`, `rates`, `inflation`, `nvidia`, `oil`, `china`, `earnings`, `dollar`, `treasuries`, `ai`. Use a company's common name, not its ticker.
- `polarity`: `bullish` when the claim is positive for the asset, sector or economy it is about (prices up, growth, easing, beats); `bearish` when negative (prices down, contraction, tightening, misses, risk); `neutral` when it is about markets but takes no direction (a level, a date, a fact); `none` when it is not a market statement at all.
- `quote`: the exact words from the transcript that carry the claim, copied character for character from one line, or from the end of one line into the start of the next. Do not fix spelling, capitalisation or grammar, do not add or drop a word, do not use an ellipsis, do not include the `[mm:ss S3]` prefix. The quote is checked by exact match against the transcript, and a quote that does not match is shown as unverified, so shorter and exact beats longer and tidy. Ten to forty words is typical.

Rules:

- Extract only from the section headed "new lines". The "context" section is there so you understand what the new lines refer to; anything said there was already handled.
- Do not repeat a claim listed under "already extracted", and do not restate one of them from a new angle unless the new lines add something checkable.
- One claim per assertion. A speaker who makes three points gets three claims, each with its own quote.
- When nobody makes a claim in the new lines, return an empty list. An empty list is a good answer; an invented claim is a bad one.

Your answer is a single JSON object that matches this schema. The output is constrained to it, so write nothing outside the object:

{{schema}}
```

- [ ] **Step 7: Run to verify they pass**

Run: `cd backend && TEST_PG_PORT=5435 pnpm test -- llm-client registry && pnpm type-check`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add backend/src/agents backend/test/llm-client.test.ts backend/test/registry.test.ts
git commit -m "feat(backend): proxy client, prompt registry and the extraction prompt"
```

---

## Task 5: The extract agent

**Files:**
- Create: `backend/src/agents/extract.ts`
- Test: `backend/test/extract.test.ts`

**Interfaces:**
- Consumes: Task 2 (`Polarity`, `Claim`, `CallSummary`, `calls.*`, `claims.*`), Task 3 (`Window`, `renderWindow`, `locateQuote`, `isDuplicate`), Task 4 (`LlmClient`, `toOutputSchema`, `Prompt`).
- Produces (used by Task 6):
  - `ExtractOutput = z.object({ claims: z.array(z.object({ claim: z.string().min(1), topics: z.array(z.string()), polarity: Polarity, quote: z.string() })) })`
  - `ExtractDeps { db: Queryable; llm: LlmClient; sessionId: string; prompt: Prompt }`
  - `ExtractResult { call: CallSummary; claims: Claim[] }`
  - `runExtraction(deps: ExtractDeps, window: Window, prior: Claim[]): Promise<ExtractResult>`: never throws for a model failure (the failure is a stored call with `error` set and no claims); a database failure still throws.

- [ ] **Step 1: Write the failing tests**

`backend/test/extract.test.ts`:

```ts
import { afterAll, expect, test } from "vitest";

import { fakeLlm } from "../src/agents/__fakes__/fake-llm";
import { runExtraction } from "../src/agents/extract";
import { loadPrompt } from "../src/agents/prompts/registry";
import type { Claim } from "../src/contracts";
import { closePool } from "../src/db";
import type { Line } from "../src/pipeline/lines";
import type { Window } from "../src/pipeline/window";
import * as calls from "../src/repositories/calls";
import * as claims from "../src/repositories/claims";
import * as sessions from "../src/repositories/sessions";
import { inRollback } from "./db";

afterAll(closePool);

const URL = "https://www.youtube.com/watch?v=QB5BNdBFujE";
const prompt = loadPrompt("extract", "v1");
const line = (t0: number, t1: number, text: string, speaker_id: string | null = "S1"): Line => ({ segment_id: 1, t0, t1, speaker_id, text });
const window: Window = {
  context: [line(0, 4, "Welcome back.", "S8")],
  fresh: [line(30, 36, "The Fed will cut in December, I think", "S11"), line(36, 40, "and oil is heading to ninety dollars.", null)],
  t0: 0,
  t1: 40,
};
const answer = (items: object[]) => JSON.stringify({ claims: items });
const fed = { claim: "The Fed will cut rates in December.", topics: ["fed", "rates"], polarity: "bearish", quote: "The Fed will cut in December" };

test("a verified quote gives the claim its speaker and time from the line, and every part is stored and published", async () => {
  await inRollback(async (tx) => {
    const s = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    const llm = fakeLlm(answer([fed, { claim: "Oil will reach 90 dollars.", topics: ["oil"], polarity: "bullish", quote: "oil is heading to ninety dollars." }]));
    const result = await runExtraction({ db: tx, llm: llm.client, sessionId: s.id, prompt }, window, []);

    expect(result.call).toMatchObject({ session_id: s.id, step: "extract", prompt_version: "v1", model: "fake/sonnet", window_t0: 0, window_t1: 40, attempt: 1, error: null, claim_count: 2, input_tokens: 100, cost_usd: 0.001 });
    expect(result.claims.map((c) => [c.speaker_id, c.t0, c.t1, c.status, c.quote_verified])).toEqual([["S11", 30, 36, "ok", true], [null, 36, 40, "ok", true]]);
    expect(llm.requests[0]).toMatchObject({ model: "sonnet", outputSchema: { type: "object" } });
    expect(llm.requests[0]?.system).not.toContain("{{schema}}");
    expect(llm.requests[0]?.user).toBe("## already extracted\n(none)\n\n## context (already handled, for reference only)\n[00:00 S8] Welcome back.\n\n## new lines (extract from these)\n[00:30 S11] The Fed will cut in December, I think\n[00:36 --] and oil is heading to ninety dollars.");
    const stored = await calls.get(tx, result.call.id);
    expect(stored?.input).toBe(llm.requests[0]?.user);
    expect(stored?.parsed).toEqual(JSON.parse(answer([fed, { claim: "Oil will reach 90 dollars.", topics: ["oil"], polarity: "bullish", quote: "oil is heading to ninety dollars." }])));
    expect(await claims.forCall(tx, result.call.id)).toEqual(result.claims);
  });
});

test("an unverifiable quote is stored unverified with no speaker and no time; a repeat of a prior claim is a duplicate", async () => {
  await inRollback(async (tx) => {
    const s = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    const prior: Claim = {
      id: 1, session_id: s.id, call_id: 1, speaker_id: "S11", t0: 30, t1: 36, claim: fed.claim, topics: fed.topics, polarity: "bearish",
      quote: fed.quote, quote_verified: true, status: "ok", created_at: "2026-09-28T00:00:00.000Z",
    };
    const llm = fakeLlm(answer([
      { ...fed, quote: "the Fed will cut in December" },
      { claim: "Oil will reach 90 dollars.", topics: ["oil"], polarity: "bullish", quote: "oil is heading to ninety dollars" },
    ]));
    const result = await runExtraction({ db: tx, llm: llm.client, sessionId: s.id, prompt }, window, [prior]);
    expect(result.claims.map((c) => [c.status, c.quote_verified, c.speaker_id, c.t0])).toEqual([["duplicate", false, null, null], ["ok", true, null, 36]]);
    expect(llm.requests[0]?.user).toContain(`## already extracted\n- ${fed.claim}`);
  });
});

test("a failing call stores an error row and yields no claims, without throwing", async () => {
  await inRollback(async (tx) => {
    const s = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    const llm = fakeLlm(new Error("llm-proxy returned 502: provider_not_logged_in"));
    const result = await runExtraction({ db: tx, llm: llm.client, sessionId: s.id, prompt }, window, []);
    expect(result.claims).toEqual([]);
    expect(result.call).toMatchObject({ error: "llm-proxy returned 502: provider_not_logged_in", claim_count: 0, input_tokens: null, cost_usd: null, model: "sonnet" });
    expect((await calls.get(tx, result.call.id))?.output).toBeNull();
  });
});

test("an answer outside the schema gets one more attempt that shows the mistake; each attempt is a row", async () => {
  await inRollback(async (tx) => {
    const s = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    const llm = fakeLlm(['{"claims":[{"claim":"x","topics":[],"polarity":"up","quote":"x"}]}', answer([fed])]);
    const result = await runExtraction({ db: tx, llm: llm.client, sessionId: s.id, prompt }, window, []);
    expect(result.call.attempt).toBe(2);
    expect(result.claims).toHaveLength(1);
    expect(llm.requests[1]?.user).toMatch(/## your previous answer\n.*"polarity":"up".*\n\n## what was wrong with it\nclaims\.0\.polarity/s);
    const rows = await calls.latest(tx, s.id, 10);
    expect(rows.map((c) => [c.attempt, c.error === null])).toEqual([[1, false], [2, true]]);
  });
});

test("two bad answers end with the second row's error and no claims", async () => {
  await inRollback(async (tx) => {
    const s = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    const llm = fakeLlm("not json at all");
    const result = await runExtraction({ db: tx, llm: llm.client, sessionId: s.id, prompt }, window, []);
    expect(llm.requests).toHaveLength(2);
    expect(result.claims).toEqual([]);
    expect(result.call).toMatchObject({ attempt: 2, claim_count: 0 });
    expect(result.call.error).toMatch(/\(root\)/);
  });
});

test("a session's claims never point at another session", async () => {
  await inRollback(async (tx) => {
    const a = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    const b = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    const llm = fakeLlm(answer([fed]));
    await runExtraction({ db: tx, llm: llm.client, sessionId: a.id, prompt }, window, []);
    expect(await claims.latest(tx, b.id, 10)).toEqual([]);
    expect((await claims.latest(tx, a.id, 10)).map((c) => c.session_id)).toEqual([a.id]);
  });
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd backend && TEST_PG_PORT=5435 pnpm test -- extract`
Expected: FAIL, module missing.

- [ ] **Step 3: Implement**

`backend/src/agents/extract.ts`:

```ts
import { z } from "zod";

import { type CallSummary, type Claim, Polarity } from "../contracts";
import type { Queryable } from "../db";
import { childLogger } from "../lib/logger";
import { isDuplicate, locateQuote } from "../pipeline/evidence";
import { renderWindow, type Window } from "../pipeline/window";
import * as calls from "../repositories/calls";
import * as claims from "../repositories/claims";
import { type LlmClient, type LlmResponse, toOutputSchema } from "./llm-client";
import type { Prompt } from "./prompts/registry";

const log = childLogger({ module: "extract" });

export const ExtractOutput = z.object({
  claims: z.array(z.object({ claim: z.string().min(1), topics: z.array(z.string()), polarity: Polarity, quote: z.string() })),
});
export type ExtractOutput = z.infer<typeof ExtractOutput>;

export interface ExtractDeps {
  db: Queryable;
  llm: LlmClient;
  sessionId: string;
  prompt: Prompt;
}

export interface ExtractResult {
  call: CallSummary;
  claims: Claim[];
}

// The second attempt shows the model its mistake; a third would repeat the second.
const MAX_ATTEMPTS = 2;

/** Not JSON is an invalid answer, which is a stored outcome and not an exception. */
function parseAnswer(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

const describe = (error: z.ZodError): string => error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ");

/** The evidence check: the line the quote sits in decides speaker and time, and a prior claim decides duplicate. */
function toClaims(output: ExtractOutput, window: Window, prior: Claim[]): claims.NewClaim[] {
  const lines = [...window.context, ...window.fresh];
  return output.claims.map((item): claims.NewClaim => {
    const located = locateQuote(lines, item.quote);
    const duplicate = isDuplicate(item, prior);
    return {
      speakerId: duplicate ? null : (located?.speaker_id ?? null),
      t0: duplicate ? null : (located?.t0 ?? null),
      t1: duplicate ? null : (located?.t1 ?? null),
      claim: item.claim,
      topics: item.topics,
      polarity: item.polarity,
      quote: item.quote,
      quoteVerified: !duplicate && located !== null,
      status: duplicate ? "duplicate" : located ? "ok" : "unverified",
    };
  });
}

/** One extraction over a window. Every attempt is a row in llm_calls, ok or not; a model failure returns no claims and never throws. */
export async function runExtraction(deps: ExtractDeps, window: Window, prior: Claim[]): Promise<ExtractResult> {
  const { db, llm, sessionId, prompt } = deps;
  const outputSchema = toOutputSchema(ExtractOutput);
  const system = prompt.text.replace("{{schema}}", JSON.stringify(outputSchema, null, 2));
  const input = renderWindow(window, prior);
  const base = { step: prompt.step, promptVersion: prompt.version, windowT0: window.t0, windowT1: window.t1 };
  let user = input;
  for (let attempt = 1; ; attempt++) {
    const started = Date.now();
    let response: LlmResponse;
    try {
      response = await llm.complete({ model: prompt.model, system, user, maxTokens: prompt.maxTokens, outputSchema });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.warn({ sessionId, attempt, err: message }, "extraction call failed");
      const call = await calls.insert(db, sessionId, {
        ...base, model: prompt.model, attempt, input: user, output: null, parsed: null,
        inputTokens: null, outputTokens: null, costUsd: null, latencyMs: Date.now() - started, error: message,
      });
      return { call: calls.toSummary(call, 0), claims: [] };
    }
    const parsed = ExtractOutput.safeParse(parseAnswer(response.text));
    const call = await calls.insert(db, sessionId, {
      ...base,
      model: response.model ?? prompt.model,
      attempt,
      input: user,
      output: response.text,
      parsed: parsed.success ? parsed.data : null,
      inputTokens: response.usage.inputTokens,
      outputTokens: response.usage.outputTokens,
      costUsd: response.costUsd,
      latencyMs: response.latencyMs,
      error: parsed.success ? null : describe(parsed.error),
    });
    log.info({ sessionId, attempt, ok: parsed.success, latencyMs: response.latencyMs, costUsd: response.costUsd }, "extraction call");
    if (parsed.success) {
      const stored = await claims.insertMany(db, sessionId, call.id, toClaims(parsed.data, window, prior));
      return { call: calls.toSummary(call, stored.length), claims: stored };
    }
    if (attempt >= MAX_ATTEMPTS) return { call: calls.toSummary(call, 0), claims: [] };
    user = `${input}\n\n## your previous answer\n${response.text}\n\n## what was wrong with it\n${describe(parsed.error)}\n\nReturn only the corrected JSON object.`;
  }
}
```

- [ ] **Step 4: Run to verify they pass**

Run: `cd backend && TEST_PG_PORT=5435 pnpm test -- extract && pnpm type-check`
Expected: PASS. If the second test's duplicate row surprises you: a duplicate is stored with null speaker and time on purpose, so the feed never shows the same words twice as two timed claims; its quote is still in the row.

- [ ] **Step 5: Commit**

```bash
git add backend/src/agents/extract.ts backend/test/extract.test.ts
git commit -m "feat(backend): claim extraction with the evidence check and a call ledger"
```

---

## Task 6: The extractor loop in the session runner

**Files:**
- Create: `backend/src/ingest/extractor.ts`
- Modify: `backend/src/ingest/session-runner.ts`, `backend/src/index.ts`
- Test: `backend/test/extractor.test.ts`, `backend/test/session-runner.test.ts`

**Interfaces:**
- Consumes: Task 2 (`ExtractConfig`, `segments.list`, `claims.latest`), Task 3 (`segmentsToLines`, `selectWindow`), Task 4 (`LlmClient`, `loadPrompt`), Task 5 (`runExtraction`).
- Produces:
  - `Extractor { tick(): Promise<void>; start(): void; stop(): void }`
  - `Timers { setInterval(fn: () => void, ms: number): unknown; clearInterval(handle: unknown): void }`
  - `createExtractor(deps: { db: Queryable; hub: Hub; sessionId: string; llm: LlmClient; config: ExtractConfig; timers?: Timers }): Extractor`
  - `ExtractorFactory = (input: { db: Queryable; hub: Hub; sessionId: string; config: Record<string, unknown> }) => Extractor | null` (null when `extract` is false)
  - `extractorFactory(llm: LlmClient): ExtractorFactory`
  - `createSessionRunner(deps: { db; hub; connect; extractor?: ExtractorFactory })`: unchanged when `extractor` is absent, which is what every existing test passes.

Behaviour:
- `tick()`: skips while a tick is in flight or after `stop()`. Reads segments from `max(0, cursorT - context_tail_s - 30)` (a segment can start before the window and still end in it; 30 s covers the longest chunk), builds lines, selects the window; without a fresh part it returns. Reads the last `dedupe_n` claims, runs the extraction, publishes `call` always and `claims.new` when there are claims, and moves the cursor to the window's `t1` only when the call had no error. A thrown error (database) is logged and the tick ends; the interval fires again.
- `start()`: one interval every `extract_interval_s` seconds. Idempotent.
- `stop()`: clears the interval. After it, `tick()` is a no-op, except the one flush the runner asks for **before** calling `stop()`.
- Runner: creates the extractor in `connectSession` before opening the socket (a bad config or a missing prompt version fails the start, and no socket is opened), starts it once the link is set. `release()` runs the extractor's `tick()` once more, detached and logged on failure, then `stop()`s it. That covers `stop()`, `session.ended` and a dropped socket.

- [ ] **Step 1: Write the failing tests**

`backend/test/extractor.test.ts`:

```ts
import { afterAll, expect, test } from "vitest";

import { fakeLlm } from "../src/agents/__fakes__/fake-llm";
import { ExtractConfig, type LiveEvent } from "../src/contracts";
import { closePool } from "../src/db";
import { createExtractor, extractorFactory, type Timers } from "../src/ingest/extractor";
import { createHub } from "../src/realtime/hub";
import * as calls from "../src/repositories/calls";
import * as segments from "../src/repositories/segments";
import * as sessions from "../src/repositories/sessions";
import { inRollback } from "./db";

afterAll(closePool);

const URL = "https://www.youtube.com/watch?v=QB5BNdBFujE";
const config = ExtractConfig.parse({ extract_interval_s: 1, context_tail_s: 60, extract_max_s: 120 });
const say = (db: Parameters<typeof segments.insert>[0], sessionId: string, t0: number, text: string, speaker: string | null = "S1") =>
  segments.insert(db, sessionId, { t0, t1: t0 + 5, text, words: text.split(" ").map((w, i) => ({ w, t0: t0 + i, t1: t0 + i + 0.5, p: 1, speaker_id: speaker })) });
const claimsAnswer = (quote: string) => JSON.stringify({ claims: [{ claim: `Claim about ${quote}`, topics: ["t"], polarity: "neutral", quote }] });

function fakeTimers(): Timers & { intervals: { fn: () => void; ms: number }[]; cleared: unknown[] } {
  const intervals: { fn: () => void; ms: number }[] = [];
  const cleared: unknown[] = [];
  return {
    intervals,
    cleared,
    setInterval(fn, ms) {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval(handle) {
      cleared.push(handle);
    },
  };
}

test("a tick extracts the fresh lines, publishes call and claims.new, and the next tick skips what it already covered", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const seen: LiveEvent[] = [];
    const s = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    hub.subscribe(s.id, (e) => seen.push(e));
    await say(tx, s.id, 0, "rates will fall");
    const llm = fakeLlm([claimsAnswer("rates will fall"), claimsAnswer("oil is up")]);
    const extractor = createExtractor({ db: tx, hub, sessionId: s.id, llm: llm.client, config, timers: fakeTimers() });

    await extractor.tick();
    expect(seen.map((e) => e.type)).toEqual(["call", "claims.new"]);
    expect(seen[0]?.type === "call" && seen[0].data).toMatchObject({ window_t0: 0, window_t1: 2.5, claim_count: 1, error: null });
    expect(seen[1]?.type === "claims.new" && seen[1].data.map((c) => [c.speaker_id, c.t0, c.status])).toEqual([["S1", 0, "ok"]]);
    expect(llm.requests[0]?.user).toContain("## new lines (extract from these)\n[00:00 S1] rates will fall");

    await extractor.tick();
    expect(llm.requests).toHaveLength(1);

    await say(tx, s.id, 30, "oil is up");
    await extractor.tick();
    expect(llm.requests).toHaveLength(2);
    expect(llm.requests[1]?.user).toContain("## context (already handled, for reference only)\n[00:00 S1] rates will fall\n\n## new lines (extract from these)\n[00:30 S1] oil is up");
    expect(llm.requests[1]?.user).toContain("## already extracted\n- Claim about rates will fall");
    expect((await calls.latest(tx, s.id, 10)).map((c) => c.claim_count)).toEqual([1, 1]);
  });
});

test("a failed tick keeps the cursor and the next tick tries the same lines again; the fresh part never reaches back more than extract_max_s", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const seen: LiveEvent[] = [];
    const s = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    hub.subscribe(s.id, (e) => seen.push(e));
    await say(tx, s.id, 0, "first words");
    const llm = fakeLlm([new Error("llm-proxy unreachable"), claimsAnswer("late words")]);
    const extractor = createExtractor({ db: tx, hub, sessionId: s.id, llm: llm.client, config, timers: fakeTimers() });

    await extractor.tick();
    expect(seen.map((e) => e.type)).toEqual(["call"]);
    expect(seen[0]?.type === "call" && seen[0].data.error).toBe("llm-proxy unreachable");

    await say(tx, s.id, 200, "late words");
    await extractor.tick();
    expect(llm.requests).toHaveLength(2);
    expect(llm.requests[1]?.user).not.toContain("first words");
    expect(llm.requests[1]?.user).toContain("[03:20 S1] late words");
    expect(seen.map((e) => e.type)).toEqual(["call", "call", "claims.new"]);
  });
});

test("start sets one interval at the configured period, stop clears it, and a tick after stop does nothing", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const s = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    await say(tx, s.id, 0, "words");
    const timers = fakeTimers();
    const llm = fakeLlm(claimsAnswer("words"));
    const extractor = createExtractor({ db: tx, hub, sessionId: s.id, llm: llm.client, config, timers });
    extractor.start();
    extractor.start();
    expect(timers.intervals.map((i) => i.ms)).toEqual([1000]);
    extractor.stop();
    expect(timers.cleared).toEqual([1]);
    await extractor.tick();
    expect(llm.requests).toHaveLength(0);
  });
});

test("the factory reads the session config, answers null when extraction is off, and refuses a missing prompt version", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(10);
    const s = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    const factory = extractorFactory(fakeLlm("x").client);
    expect(factory({ db: tx, hub, sessionId: s.id, config: { extract: false } })).toBeNull();
    expect(factory({ db: tx, hub, sessionId: s.id, config: { speed: 2 } })).not.toBeNull();
    expect(() => factory({ db: tx, hub, sessionId: s.id, config: { extract_prompt: "v99" } })).toThrow(/no prompt extract\/v99/);
    expect(() => factory({ db: tx, hub, sessionId: s.id, config: { extract_interval_s: -1 } })).toThrow();
  });
});
```

Append to `backend/test/session-runner.test.ts`:

```ts
import type { Extractor, ExtractorFactory } from "../src/ingest/extractor";

function fakeExtractors() {
  const log: string[] = [];
  const configs: Record<string, unknown>[] = [];
  const factory: ExtractorFactory = ({ sessionId, config }) => {
    configs.push(config);
    const extractor: Extractor = {
      tick: async () => void log.push(`tick ${sessionId}`),
      start: () => void log.push(`start ${sessionId}`),
      stop: () => void log.push(`stop ${sessionId}`),
    };
    return extractor;
  };
  return { factory, log, configs };
}

test("the extractor starts with the link, and stop flushes it once before stopping it", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const speech = fakeSpeech([started], { closeAfter: false });
    const extractors = fakeExtractors();
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector, extractor: extractors.factory });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: { extract_model: "haiku" } });
    await runner.start(created.id);
    await speech.done;
    expect(extractors.configs).toEqual([{ extract_model: "haiku" }]);
    expect(extractors.log).toEqual([`start ${created.id}`]);
    await runner.stop(created.id);
    await new Promise((resolve) => setImmediate(resolve));
    expect(extractors.log).toEqual([`start ${created.id}`, `tick ${created.id}`, `stop ${created.id}`]);
  });
});

test("a session speech ends, or drops, flushes and stops the extractor too", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const ended = fakeSpeech([started, { type: "session.ended", reason: "source_ended", message: "" }]);
    const extractors = fakeExtractors();
    const runner = createSessionRunner({ db: tx, hub, connect: ended.connector, extractor: extractors.factory });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    await runner.start(created.id);
    await ended.done;
    await new Promise((resolve) => setImmediate(resolve));
    expect(extractors.log).toEqual([`start ${created.id}`, `tick ${created.id}`, `stop ${created.id}`]);
  });
});

test("a factory that refuses the config fails the start before any socket opens", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const speech = fakeSpeech([started], { closeAfter: false });
    const runner = createSessionRunner({
      db: tx,
      hub,
      connect: speech.connector,
      extractor: () => {
        throw new TerminalError("no prompt extract/v99");
      },
    });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: { extract_prompt: "v99" } });
    await expect(runner.start(created.id)).rejects.toThrow(/v99/);
    expect(speech.starts).toHaveLength(0);
    expect((await sessions.get(tx, created.id))?.status).toBe("degraded");
  });
});
```

Add `import { TerminalError } from "../src/lib/errors";` at the top of that file.

- [ ] **Step 2: Run to verify they fail**

Run: `cd backend && TEST_PG_PORT=5435 pnpm test -- extractor session-runner`
Expected: FAIL. `extractor.ts` is missing and the runner does not take `extractor`.

- [ ] **Step 3: The extractor**

`backend/src/ingest/extractor.ts`:

```ts
import { runExtraction } from "../agents/extract";
import type { LlmClient } from "../agents/llm-client";
import { loadPrompt } from "../agents/prompts/registry";
import { ExtractConfig } from "../contracts";
import type { Queryable } from "../db";
import { childLogger } from "../lib/logger";
import { segmentsToLines } from "../pipeline/lines";
import { selectWindow } from "../pipeline/window";
import type { Hub } from "../realtime/hub";
import * as claims from "../repositories/claims";
import * as segments from "../repositories/segments";

const log = childLogger({ module: "extractor" });

// A segment can start before the window's first line and still end inside it; this covers the longest chunk.
const SEGMENT_MARGIN_S = 30;

export interface Extractor {
  tick(): Promise<void>;
  start(): void;
  stop(): void;
}

/** Injected so a test can see the interval without waiting for it. */
export interface Timers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface ExtractorDeps {
  db: Queryable;
  hub: Hub;
  sessionId: string;
  llm: LlmClient;
  config: ExtractConfig;
  timers?: Timers;
}

/** One per live session: every interval, the lines since the cursor go to the model, and the cursor moves only on a call that answered. */
export function createExtractor(deps: ExtractorDeps): Extractor {
  const { db, hub, sessionId, llm, config } = deps;
  const timers: Timers = deps.timers ?? { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout) };
  const prompt = { ...loadPrompt("extract", config.extract_prompt), model: config.extract_model };
  let cursorT = 0;
  let inFlight = false;
  let stopped = false;
  let handle: unknown = null;

  async function tick(): Promise<void> {
    if (inFlight || stopped) return;
    inFlight = true;
    try {
      const from = Math.max(0, cursorT - config.context_tail_s - SEGMENT_MARGIN_S);
      const window = selectWindow(segmentsToLines(await segments.list(db, sessionId, { from })), cursorT, config);
      if (!window) return;
      const prior = await claims.latest(db, sessionId, config.dedupe_n);
      const result = await runExtraction({ db, llm, sessionId, prompt }, window, prior);
      hub.publish(sessionId, { type: "call", data: result.call });
      if (result.claims.length > 0) hub.publish(sessionId, { type: "claims.new", data: result.claims });
      if (result.call.error === null) cursorT = window.t1;
    } catch (error) {
      log.error({ sessionId, err: error instanceof Error ? error.message : String(error) }, "extraction tick failed");
    } finally {
      inFlight = false;
    }
  }

  return {
    tick,
    start() {
      if (handle !== null) return;
      handle = timers.setInterval(() => void tick(), config.extract_interval_s * 1000);
    },
    stop() {
      if (handle !== null) timers.clearInterval(handle);
      handle = null;
      stopped = true;
    },
  };
}

export type ExtractorFactory = (input: { db: Queryable; hub: Hub; sessionId: string; config: Record<string, unknown> }) => Extractor | null;

/** Reads the session's extraction settings; null means this session does not extract. Throws on a bad config or an unknown prompt version. */
export function extractorFactory(llm: LlmClient): ExtractorFactory {
  return ({ db, hub, sessionId, config }) => {
    const parsed = ExtractConfig.parse(config);
    if (!parsed.extract) return null;
    return createExtractor({ db, hub, sessionId, llm, config: parsed });
  };
}
```

`ExtractConfig.parse` throws a `ZodError`, not a `TerminalError`; the route (Task 7) validates the config first so a bad one is a 400 there, and the runner's catch marks the session degraded either way. Keep the throw as is.

- [ ] **Step 4: The runner**

In `backend/src/ingest/session-runner.ts`:

- Import `type { Extractor, ExtractorFactory } from "./extractor"`.
- `createSessionRunner(deps: { db: Queryable; hub: Hub; connect: SpeechConnector; extractor?: ExtractorFactory })`, and `const { db, hub, connect, extractor } = deps;`.
- Add `const extractors = new Map<string, Extractor>();`.
- `release` becomes:

```ts
  const release = (sessionId: string): boolean => {
    seqs.delete(sessionId);
    trackers.delete(sessionId);
    const ex = extractors.get(sessionId);
    extractors.delete(sessionId);
    if (ex) {
      // The tail since the last tick is extracted once more, detached: a stop must not wait on a model.
      ex.tick()
        .catch((error: unknown) => log.error({ sessionId, err: error instanceof Error ? error.message : String(error) }, "final extraction failed"))
        .finally(() => ex.stop());
    }
    return links.delete(sessionId);
  };
```

- In `connectSession`, before `seqs.set(...)`:

```ts
    // Built before the socket opens: a bad config or a missing prompt version fails the start with nothing to clean up.
    let ex: Extractor | null = null;
    try {
      ex = extractor?.({ db, hub, sessionId, config: session.config }) ?? null;
    } catch (error) {
      publishSession(await sessions.setStatus(db, sessionId, "degraded"));
      throw error;
    }
```

and after `links.set(sessionId, link);`:

```ts
      if (ex) {
        extractors.set(sessionId, ex);
        ex.start();
      }
```

The existing `catch` around `connect(...)` stays as is.

The fake extractor's `tick` resolves on the microtask queue, which is why the tests wait one `setImmediate` before reading the log.

- [ ] **Step 5: The entrypoint**

`backend/src/index.ts`: import `proxyLlmClient` from `./agents/llm-client` and `extractorFactory` from `./ingest/extractor`, and build the runner as:

```ts
const runner = createSessionRunner({ db, hub, connect: wsSpeechConnector(config.SPEECH_URL), extractor: extractorFactory(proxyLlmClient()) });
```

Add `proxy: config.LLM_PROXY_URL` to the "api listening" log line's fields.

- [ ] **Step 6: Run to verify they pass**

Run: `cd backend && TEST_PG_PORT=5435 pnpm test && pnpm type-check`
Expected: all PASS, including every earlier runner test (they pass no factory).

- [ ] **Step 7: Commit**

```bash
git add backend/src/ingest/extractor.ts backend/src/ingest/session-runner.ts backend/src/index.ts backend/test/extractor.test.ts backend/test/session-runner.test.ts
git commit -m "feat(backend): per-session extraction loop, started with the link and flushed on release"
```

---

## Task 7: Claims and calls over HTTP and in the snapshot

**Files:**
- Create: `backend/src/routes/claims.routes.ts`, `backend/src/routes/calls.routes.ts`
- Modify: `backend/src/routes/snapshot.ts` (done in Task 2 Step 6; verify), `backend/src/routes/sessions.routes.ts`, `backend/src/app.ts`
- Test: `backend/test/app.test.ts`

**Interfaces:**
- Consumes: Task 2 (`claims.list`, `claims.forCall`, `calls.get`, `ExtractConfig`), Task 4 (`listVersions`).
- Produces (the frontend mirrors these in Task 8):
  - `GET /sessions/:id/claims?from&to` answers `Claim[]`; 404 `{ error: "session not found" }`; 400 `{ error: "from and to must be numbers" }`.
  - `GET /calls/:id` answers `CallDetail { call, claims }`; 404 `{ error: "call not found" }` for an unknown or non-numeric id.
  - `POST /sessions` answers 400 `{ error }` when `config` fails `ExtractConfig` or names a prompt version that is not on disk.
  - The snapshot's `claims` (last 50, oldest first) and `calls` (last 10, oldest first).

- [ ] **Step 1: Write the failing tests**

Append to `backend/test/app.test.ts` (it already imports `sessions`, `randomUUID`, `request`, `getPool`, `auth`, `URL`):

```ts
import * as calls from "../src/repositories/calls";
import * as claims from "../src/repositories/claims";

const seedCall = async (sessionId: string, error: string | null = null) =>
  calls.insert(getPool(), sessionId, {
    step: "extract", promptVersion: "v1", model: "sonnet", windowT0: 0, windowT1: 30, attempt: 1, input: "## new lines\n[00:01 S1] rates will fall",
    output: error ? null : '{"claims":[]}', parsed: error ? null : { claims: [] }, inputTokens: error ? null : 10, outputTokens: error ? null : 2,
    costUsd: error ? null : 0.001, latencyMs: 500, error,
  });

test("GET /sessions/:id/claims filters by time and keeps unverified ones; the snapshot carries claims and calls", async () => {
  const row = await sessions.create(getPool(), { sourceUrl: URL, sourceFile: null, config: {} });
  const call = await seedCall(row.id);
  await claims.insertMany(getPool(), row.id, call.id, [
    { speakerId: "S1", t0: 1, t1: 3, claim: "early", topics: ["rates"], polarity: "bearish", quote: "rates will fall", quoteVerified: true, status: "ok" },
    { speakerId: "S1", t0: 40, t1: 42, claim: "late", topics: [], polarity: "none", quote: "x", quoteVerified: true, status: "ok" },
    { speakerId: null, t0: null, t1: null, claim: "nowhere", topics: [], polarity: "none", quote: "y", quoteVerified: false, status: "unverified" },
  ]);
  await seedCall(row.id, "llm-proxy unreachable");

  const all = await request(app).get(`/sessions/${row.id}/claims`).set(auth);
  expect(all.status).toBe(200);
  expect(all.body.map((c: { claim: string }) => c.claim)).toEqual(["early", "late", "nowhere"]);
  const some = await request(app).get(`/sessions/${row.id}/claims?from=10&to=50`).set(auth);
  expect(some.body.map((c: { claim: string }) => c.claim)).toEqual(["late", "nowhere"]);
  expect((await request(app).get(`/sessions/${row.id}/claims?from=abc`).set(auth)).status).toBe(400);
  expect((await request(app).get(`/sessions/${randomUUID()}/claims`).set(auth)).status).toBe(404);

  const snapshot = await request(app).get(`/sessions/${row.id}`).set(auth);
  expect(snapshot.body.claims.map((c: { claim: string }) => c.claim)).toEqual(["early", "late", "nowhere"]);
  expect(snapshot.body.calls.map((c: { claim_count: number; error: string | null }) => [c.claim_count, c.error])).toEqual([[3, null], [0, "llm-proxy unreachable"]]);
});

test("GET /calls/:id answers the call with its claims, 404 otherwise", async () => {
  const row = await sessions.create(getPool(), { sourceUrl: URL, sourceFile: null, config: {} });
  const call = await seedCall(row.id);
  await claims.insertMany(getPool(), row.id, call.id, [
    { speakerId: "S1", t0: 1, t1: 3, claim: "early", topics: ["rates"], polarity: "bearish", quote: "rates will fall", quoteVerified: true, status: "ok" },
  ]);
  const found = await request(app).get(`/calls/${call.id}`).set(auth);
  expect(found.status).toBe(200);
  expect(found.body.call).toMatchObject({ id: call.id, input: "## new lines\n[00:01 S1] rates will fall", output: '{"claims":[]}', claim_count: 1 });
  expect(found.body.claims.map((c: { claim: string }) => c.claim)).toEqual(["early"]);
  expect((await request(app).get("/calls/987654321").set(auth)).status).toBe(404);
  expect((await request(app).get("/calls/abc").set(auth)).status).toBe(404);
  expect((await request(app).get(`/calls/${call.id}`)).status).toBe(401);
});

test("POST /sessions rejects an extraction config it cannot honour", async () => {
  const badValue = await request(app).post("/sessions").set(auth).send({ url: URL, config: { extract_interval_s: 0 } });
  expect(badValue.status).toBe(400);
  expect(badValue.body.error).toMatch(/extract_interval_s/);
  const badPrompt = await request(app).post("/sessions").set(auth).send({ url: URL, config: { extract_prompt: "v99" } });
  expect(badPrompt.status).toBe(400);
  expect(badPrompt.body.error).toMatch(/v99/);
});
```

Also, in the existing "a session lives" test, after `expect(snapshot.body.speakers).toEqual([]);` add `expect(snapshot.body.claims).toEqual([]); expect(snapshot.body.calls).toEqual([]);`.

- [ ] **Step 2: Run to verify they fail**

Run: `cd backend && TEST_PG_PORT=5435 pnpm test -- app`
Expected: FAIL on the three new tests (404 for the routes, 201 for the bad config).

- [ ] **Step 3: Implement**

`backend/src/routes/claims.routes.ts`:

```ts
import { Router } from "express";

import type { Queryable } from "../db";
import * as claims from "../repositories/claims";
import * as sessions from "../repositories/sessions";

/** GET /sessions/:id/claims?from&to: claims by stream time; an unverified claim has no time and is always included. */
export function claimsRouter({ db }: { db: Queryable }): Router {
  const router = Router();
  router.get("/:id/claims", async (req, res, next) => {
    try {
      const session = await sessions.get(db, req.params.id);
      if (!session) {
        res.status(404).json({ error: "session not found" });
        return;
      }
      const from = Number(req.query.from ?? 0);
      const to = Number(req.query.to ?? Number.MAX_SAFE_INTEGER);
      if (!Number.isFinite(from) || !Number.isFinite(to)) {
        res.status(400).json({ error: "from and to must be numbers" });
        return;
      }
      res.json(await claims.list(db, session.id, { from, to }));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
```

`backend/src/routes/calls.routes.ts`:

```ts
import { Router } from "express";

import type { Queryable } from "../db";
import * as calls from "../repositories/calls";
import * as claims from "../repositories/claims";

/** GET /calls/:id: the whole call (input, output, parse result, tokens, cost, latency) and the claims it produced. */
export function callsRouter({ db }: { db: Queryable }): Router {
  const router = Router();
  router.get("/:id", async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const call = Number.isInteger(id) && id > 0 ? await calls.get(db, id) : null;
      if (!call) {
        res.status(404).json({ error: "call not found" });
        return;
      }
      res.json({ call, claims: await claims.forCall(db, call.id) });
    } catch (error) {
      next(error);
    }
  });
  return router;
}
```


`backend/src/app.ts`: import both routers; add `app.use("/sessions", claimsRouter(deps));` after the speakers router and `app.use("/calls", callsRouter(deps));` after it.

`backend/src/routes/sessions.routes.ts`, in `POST /`, after the `config` object is built and before `sessions.create`:

```ts
      const extract = ExtractConfig.safeParse(config);
      if (!extract.success) {
        const issue = extract.error.issues[0];
        res.status(400).json({ error: `config.${issue?.path.join(".")}: ${issue?.message}` });
        return;
      }
      if (!listVersions("extract").includes(extract.data.extract_prompt)) {
        res.status(400).json({ error: `no extract prompt ${extract.data.extract_prompt}` });
        return;
      }
```

with `ExtractConfig` imported from `../contracts` and `listVersions` from `../agents/prompts/registry`.

`backend/src/routes/snapshot.ts` must read, in full:

```ts
import type { Session, Snapshot } from "../contracts";
import type { Queryable } from "../db";
import type { Hub } from "../realtime/hub";
import * as calls from "../repositories/calls";
import * as claims from "../repositories/claims";
import * as segments from "../repositories/segments";
import * as speakers from "../repositories/speakers";

const SNAPSHOT_SEGMENTS = 200;
const SNAPSHOT_CLAIMS = 50;
// Enough for the feed's head to show the last outcome after a reload, not a history.
const SNAPSHOT_CALLS = 10;

/** What a page needs to render before the first live event, stamped with the seq it is current to. */
export async function buildSnapshot(db: Queryable, hub: Hub, session: Session): Promise<Snapshot> {
  const seq = hub.lastSeq(session.id);
  const latestHealth = hub.latest(session.id, "health");
  // The row was read before the caller subscribed; a session event since then is newer and would not be replayed.
  const latestSession = hub.latest(session.id, "session");
  return {
    session: latestSession?.type === "session" ? latestSession.data : session,
    segments: await segments.latest(db, session.id, SNAPSHOT_SEGMENTS),
    health: latestHealth?.type === "health" ? latestHealth.data : null,
    speakers: await speakers.list(db, session.id),
    claims: await claims.latest(db, session.id, SNAPSHOT_CLAIMS),
    calls: await calls.latest(db, session.id, SNAPSHOT_CALLS),
    seq,
  };
}
```

- [ ] **Step 4: Run to verify they pass**

Run: `cd backend && TEST_PG_PORT=5435 pnpm test && pnpm type-check`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/routes backend/src/app.ts backend/test/app.test.ts
git commit -m "feat(backend): claims and call routes, extraction config checked on create"
```

---

## Task 8: Frontend state for claims and calls

**Files:**
- Modify: `frontend/lib/api/schemas.ts`, `frontend/lib/api/sessions.ts`, `frontend/lib/session-state.ts`, `frontend/components/session/use-session-stream.ts`
- Create: `frontend/lib/api/call-detail.ts`, `frontend/lib/claims.ts`, `frontend/lib/quote-mark.ts`
- Test: `frontend/lib/session-state.test.ts`, `frontend/lib/claims.test.ts`, `frontend/lib/quote-mark.test.ts`, `frontend/lib/api/schemas.test.ts`

**Interfaces:**
- Consumes: the contract of Task 2 and the routes of Task 7.
- Produces (used by Task 9):
  - `schemas.ts`: `Polarity`, `ClaimStatus`, `Claim`, `CallSummary`, `LlmCall`, `CallDetail`, `Snapshot.claims`, `Snapshot.calls`, `LiveEvent` with `call` and `claims.new`, mirrored line for line from `backend/src/contracts.ts`.
  - `getCall(id: number): Promise<CallDetail | null>` (server side, in `lib/api/sessions.ts`).
  - `fetchCallDetail(id: number, signal: AbortSignal): Promise<CallDetail>` (browser side, reads `/api/calls/:id`).
  - `SessionState` gains `claims: Claim[]` (oldest first, at most 500) and `calls: CallSummary[]` (oldest first, at most 10).
  - `polarityGlyph(p: Polarity): { glyph: string; label: string; tone: "live" | "bad" | "dim" | "faint" }`
  - `claimTime(claim: Claim): string` gives `mm:ss` from `t0`, or `--:--` when null.
  - `lastCallLine(call: CallSummary | undefined): { text: string; failed: boolean } | null`
  - `markQuote(text: string, quote: string): { before: string; hit: string; after: string } | null`

- [ ] **Step 1: Write the failing tests**

Create `frontend/lib/api/schemas.test.ts`:

```ts
import { expect, test } from "vitest";

import { CallDetail, Claim, LiveEvent, Snapshot } from "./schemas";

const claim = {
  id: 1, session_id: "s", call_id: 7, speaker_id: "S1", t0: 12, t1: 15, claim: "Rates will fall.", topics: ["rates"],
  polarity: "bearish", quote: "rates will fall", quote_verified: true, status: "ok", created_at: "2026-09-28T00:00:00.000Z",
};
const call = {
  id: 7, session_id: "s", step: "extract", prompt_version: "v1", model: "sonnet", window_t0: 0, window_t1: 30, attempt: 1,
  input_tokens: 10, output_tokens: 5, cost_usd: 0.001, latency_ms: 800, error: null, claim_count: 1, created_at: "2026-09-28T00:00:00.000Z",
};

test("claims, calls and the two new events parse like the backend's contract", () => {
  expect(Claim.parse(claim).polarity).toBe("bearish");
  expect(LiveEvent.parse({ seq: 1, type: "claims.new", data: [claim] }).type).toBe("claims.new");
  expect(LiveEvent.parse({ seq: 2, type: "call", data: call }).type).toBe("call");
  expect(CallDetail.parse({ call: { ...call, input: "in", output: null, parsed: null }, claims: [claim] }).call.input).toBe("in");
  expect(Snapshot.safeParse({ session: {}, segments: [], health: null, speakers: [], seq: 0 }).success).toBe(false);
});
```

In `frontend/lib/session-state.test.ts`, extend the `snapshot` constant with `claims: [], calls: []` and append:

```ts
import type { CallSummary, Claim } from "./api/schemas";

const claimAt = (id: number, t0: number | null): Claim => ({
  id, session_id: "s", call_id: 1, speaker_id: t0 === null ? null : "S1", t0, t1: t0 === null ? null : t0 + 2, claim: `c${id}`, topics: [],
  polarity: "none", quote: "q", quote_verified: t0 !== null, status: t0 === null ? "unverified" : "ok", created_at: "2026-09-28T00:00:00.000Z",
});
const callAt = (id: number, error: string | null = null): CallSummary => ({
  id, session_id: "s", step: "extract", prompt_version: "v1", model: "sonnet", window_t0: 0, window_t1: 30, attempt: 1,
  input_tokens: 10, output_tokens: 5, cost_usd: 0.001, latency_ms: 800, error, claim_count: error ? 0 : 1, created_at: "2026-09-28T00:00:00.000Z",
});

test("claims.new appends new claims once, oldest first, and a call event keeps the last ten", () => {
  let state = initialState({ ...snapshot, claims: [claimAt(1, 5)], calls: [callAt(1)] });
  state = applyEvent(state, { seq: 3, type: "claims.new", data: [claimAt(2, 30), claimAt(3, null)] });
  state = applyEvent(state, { seq: 4, type: "claims.new", data: [claimAt(2, 30)] });
  expect(state.claims.map((c) => c.id)).toEqual([1, 2, 3]);
  for (let i = 2; i <= 12; i++) state = applyEvent(state, { seq: 4 + i, type: "call", data: callAt(i, i === 12 ? "boom" : null) });
  expect(state.calls.map((c) => c.id)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  expect(state.calls.at(-1)?.error).toBe("boom");
  expect(state.seq).toBe(16);
});

test("a snapshot event replaces claims and calls too", () => {
  let state = initialState({ ...snapshot, claims: [claimAt(1, 5)], calls: [callAt(1)] });
  state = applyEvent(state, { seq: 9, type: "snapshot", data: { ...snapshot, claims: [claimAt(7, 90)], calls: [], seq: 9 } });
  expect(state.claims.map((c) => c.id)).toEqual([7]);
  expect(state.calls).toEqual([]);
});
```

Create `frontend/lib/claims.test.ts`:

```ts
import { expect, test } from "vitest";

import type { CallSummary, Claim } from "./api/schemas";
import { claimTime, lastCallLine, polarityGlyph } from "./claims";

const claim = (t0: number | null): Claim => ({
  id: 1, session_id: "s", call_id: 1, speaker_id: null, t0, t1: t0, claim: "c", topics: [], polarity: "none", quote: "q",
  quote_verified: t0 !== null, status: t0 === null ? "unverified" : "ok", created_at: "2026-09-28T00:00:00.000Z",
});
const call = (over: Partial<CallSummary>): CallSummary => ({
  id: 3, session_id: "s", step: "extract", prompt_version: "v1", model: "sonnet", window_t0: 0, window_t1: 30, attempt: 1,
  input_tokens: 10, output_tokens: 5, cost_usd: 0.0123, latency_ms: 2140, error: null, claim_count: 2, created_at: "2026-09-28T00:00:00.000Z", ...over,
});

test("polarity glyphs and tones", () => {
  expect(polarityGlyph("bullish")).toEqual({ glyph: "▲", label: "bullish", tone: "live" });
  expect(polarityGlyph("bearish")).toEqual({ glyph: "▼", label: "bearish", tone: "bad" });
  expect(polarityGlyph("neutral")).toEqual({ glyph: "●", label: "neutral", tone: "dim" });
  expect(polarityGlyph("none")).toEqual({ glyph: "○", label: "no polarity", tone: "faint" });
});

test("claimTime is the stream time or a placeholder", () => {
  expect(claimTime(claim(65))).toBe("01:05");
  expect(claimTime(claim(null))).toBe("--:--");
});

test("lastCallLine summarises the last call, names a failure, and is null before any call", () => {
  expect(lastCallLine(undefined)).toBeNull();
  expect(lastCallLine(call({}))).toEqual({ text: "last call 00:00-00:30 · 2 claims · 2.1s · $0.0123", failed: false });
  expect(lastCallLine(call({ claim_count: 1, cost_usd: null }))).toEqual({ text: "last call 00:00-00:30 · 1 claim · 2.1s", failed: false });
  expect(lastCallLine(call({ error: "llm-proxy unreachable at http://llm-proxy:4000", claim_count: 0 }))).toEqual({
    text: "last call 00:00-00:30 failed: llm-proxy unreachable at http://llm-proxy:4000",
    failed: true,
  });
});
```

Create `frontend/lib/quote-mark.test.ts`:

```ts
import { expect, test } from "vitest";

import { markQuote } from "./quote-mark";

const text = "## new lines\n[00:30 S11] The Fed will cut in   December, I think\n[00:36 --] and oil is heading higher.";

test("marks the quote where it sits, forgiving whitespace differences in both", () => {
  expect(markQuote(text, "The Fed will cut in December")).toEqual({
    before: "## new lines\n[00:30 S11] ",
    hit: "The Fed will cut in   December",
    after: ", I think\n[00:36 --] and oil is heading higher.",
  });
});

test("a quote across a line break is marked across it, prefix included, the last occurrence wins, and a miss is null", () => {
  expect(markQuote(text, "I think and oil")?.hit).toBe("I think\n[00:36 --] and oil");
  expect(markQuote(text, "S11] The Fed")).toBeNull();
  expect(markQuote("oil up. oil up.", "oil up")).toEqual({ before: "oil up. ", hit: "oil up", after: "." });
  expect(markQuote(text, "the Fed will cut")).toBeNull();
  expect(markQuote(text, "   ")).toBeNull();
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd frontend && pnpm test`
Expected: FAIL. The schemas lack the new types; the modules are missing.

- [ ] **Step 3: Implement**

`frontend/lib/api/schemas.ts`: add, after `TurnsUpdate`, the exact `Polarity`, `ClaimStatus`, `Claim`, `CallSummary`, `LlmCall`, `CallDetail` blocks from Task 2 Step 4 (not `ExtractConfig`: the page never reads it). `Snapshot` gains `claims: z.array(Claim), calls: z.array(CallSummary),` before `seq`. `LiveEvent` gains the two members. Keep the header comment.

`frontend/lib/api/sessions.ts`, add:

```ts
export async function getCall(id: number): Promise<CallDetail | null> {
  const response = await request(`/calls/${id}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new BackendError(await refusalMessage(response), response.status);
  return parseAs(CallDetail, response, "GET /calls/:id");
}
```

with `CallDetail` added to the `./schemas` import.

`frontend/lib/api/call-detail.ts`:

```ts
/** Browser side: reads the app's own route, never the backend, so it stays clear of the server-only transport. */
import { CallDetail } from "./schemas";

export async function fetchCallDetail(id: number, signal: AbortSignal): Promise<CallDetail> {
  const response = await fetch(`/api/calls/${id}`, { signal, cache: "no-store" });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
    throw new Error(typeof message === "string" ? message : `The call detail answered ${response.status}.`);
  }
  const parsed = CallDetail.safeParse(body);
  if (!parsed.success) throw new Error("The call detail answered outside the contract.");
  return parsed.data;
}
```

`frontend/lib/session-state.ts`:
- Import `CallSummary`, `Claim` types. `SessionState` gains `claims: Claim[]; calls: CallSummary[];`. `initialState` sets `claims: snapshot.claims, calls: snapshot.calls`.
- Constants `const MAX_CLAIMS = 500; const MAX_CALLS = 10;`.
- New cases in `applyEvent`:

```ts
    case "claims.new": {
      const known = new Set(state.claims.map((c) => c.id));
      const added = event.data.filter((c) => !known.has(c.id));
      return { ...state, seq, claims: [...state.claims, ...added].slice(-MAX_CLAIMS) };
    }
    case "call":
      return { ...state, seq, calls: [...state.calls.filter((c) => c.id !== event.data.id), event.data].slice(-MAX_CALLS) };
```

`frontend/lib/claims.ts`:

```ts
import type { CallSummary, Claim, Polarity } from "./api/schemas";
import { formatT } from "./format";

export type Tone = "live" | "bad" | "dim" | "faint";

const GLYPHS: Record<Polarity, { glyph: string; label: string; tone: Tone }> = {
  bullish: { glyph: "▲", label: "bullish", tone: "live" },
  bearish: { glyph: "▼", label: "bearish", tone: "bad" },
  neutral: { glyph: "●", label: "neutral", tone: "dim" },
  none: { glyph: "○", label: "no polarity", tone: "faint" },
};

export function polarityGlyph(polarity: Polarity): { glyph: string; label: string; tone: Tone } {
  return GLYPHS[polarity];
}

/** An unverified claim has no time: the quote was not found, so nothing placed it. */
export function claimTime(claim: Claim): string {
  return claim.t0 === null ? "--:--" : formatT(claim.t0);
}

/** One line at the head of the feed: what the last extraction did, or why it failed. */
export function lastCallLine(call: CallSummary | undefined): { text: string; failed: boolean } | null {
  if (!call) return null;
  const span = `${formatT(call.window_t0)}-${formatT(call.window_t1)}`;
  if (call.error !== null) return { text: `last call ${span} failed: ${call.error}`, failed: true };
  const parts = [`${call.claim_count} ${call.claim_count === 1 ? "claim" : "claims"}`, `${(call.latency_ms / 1000).toFixed(1)}s`];
  if (call.cost_usd !== null) parts.push(`$${call.cost_usd.toFixed(4)}`);
  return { text: `last call ${span} · ${parts.join(" · ")}`, failed: false };
}
```

`frontend/lib/quote-mark.ts`:

```ts
export interface Marked {
  before: string;
  hit: string;
  after: string;
}

// A transcript line's prefix in the rendered window (backend/src/pipeline/window.ts renderLine).
const LINE_PREFIX = /^\[\d{2,}:\d{2} [^\]]*\] /gm;

/**
 * Where a quote sits in a text, with only whitespace forgiven on either side, so the drawer
 * marks exactly what the backend's evidence check matched (pipeline/evidence.ts: last occurrence
 * wins). The backend joins line texts without their `[mm:ss S3] ` prefixes, so a prefix counts
 * as whitespace here too, and a quote that runs across two lines is still found.
 */
export function markQuote(text: string, quote: string): Marked | null {
  const needle = quote.replace(/\s+/g, " ").trim();
  if (needle === "") return null;
  const skip = new Uint8Array(text.length);
  for (const match of text.matchAll(LINE_PREFIX)) skip.fill(1, match.index, match.index + match[0].length);
  // Walk the text once, collapsing whitespace runs, and remember where each kept character came from.
  let collapsed = "";
  const origin: number[] = [];
  let pendingSpace = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (skip[i] === 1 || /\s/.test(char)) {
      pendingSpace = collapsed.length > 0;
      continue;
    }
    if (pendingSpace) {
      collapsed += " ";
      origin.push(i - 1);
      pendingSpace = false;
    }
    collapsed += char;
    origin.push(i);
  }
  const at = collapsed.lastIndexOf(needle);
  if (at === -1) return null;
  const start = origin[at]!;
  const end = origin[at + needle.length - 1]! + 1;
  return { before: text.slice(0, start), hit: text.slice(start, end), after: text.slice(end) };
}
```

`frontend/components/session/use-session-stream.ts`: `TYPES` becomes `["snapshot", "segment", "segment.updated", "turns", "speaker", "health", "session", "call", "claims.new"] as const`.

- [ ] **Step 4: Run to verify they pass**

Run: `cd frontend && pnpm test && pnpm type-check`
Expected: all PASS. Type-check may flag other tests or components that build a `Snapshot`; fix each by adding `claims: []` and `calls: []`, never by loosening the schema.

- [ ] **Step 5: Commit**

```bash
git add frontend/lib frontend/components/session/use-session-stream.ts
git commit -m "feat(frontend): claims and calls in session state, quote marking"
```

---

## Task 9: Claims feed, audit drawer and layout

**Files:**
- Create: `frontend/app/api/calls/[id]/route.ts`
- Create: `frontend/components/session/claims-feed.tsx`, `frontend/components/session/audit-drawer.tsx`
- Modify: `frontend/components/session/session-view.tsx`

**Interfaces:**
- Consumes: Task 8 (`SessionState.claims`, `.calls`, `polarityGlyph`, `claimTime`, `lastCallLine`, `markQuote`, `fetchCallDetail`, `getCall`), phase 2 (`speakerResolver`, `speakerColor`, `formatT`).
- Produces: UI only.

Read first: `frontend/node_modules/next/dist/docs/` on route handlers; copy the shape of `frontend/app/api/sessions/[id]/speakers/[sid]/route.ts` (`RouteContext`, `params` as a Promise, `BackendError` to a status).

- [ ] **Step 1: The route**

`frontend/app/api/calls/[id]/route.ts`:

```ts
import { getCall } from "@/lib/api/sessions";
import { BackendError } from "@/lib/api/transport";

/** One model call in full, for the audit drawer. */
export async function GET(_request: Request, ctx: RouteContext<"/api/calls/[id]">) {
  const { id } = await ctx.params;
  const callId = Number(id);
  if (!Number.isInteger(callId) || callId <= 0) return Response.json({ error: "Call not found." }, { status: 404 });
  try {
    const detail = await getCall(callId);
    if (!detail) return Response.json({ error: "Call not found." }, { status: 404 });
    return Response.json(detail);
  } catch (error) {
    const status = error instanceof BackendError ? error.status : 502;
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status });
  }
}
```

`pnpm type-check` runs `next typegen`, which generates the `RouteContext<"/api/calls/[id]">` type once the file exists.

- [ ] **Step 2: The claims feed**

`frontend/components/session/claims-feed.tsx` (client), props `{ state: SessionState; onOpen: (target: { callId: number; claimId: number | null }) => void }`:

- Heading, sticky like the speakers panel's: `claims N` where N is `state.claims.length` (`claims` when 0).
- Under the heading, `lastCallLine(state.calls.at(-1))`: a full-width `<button>` row in `text-ink-faint` (or `text-bad` when `failed`) that opens the drawer on that call (`onOpen({ callId, claimId: null })`). Truncate with `truncate` and put the whole text in `title`.
- Empty state: "No claims yet. The first extraction runs 30 s after the first words."
- The list is `state.claims` newest first (`[...state.claims].reverse()`), each row a `<button type="button">` with `min-h-10`, `w-full`, `text-left`, `hover:bg-panel-raised`, the same focus ring as the speakers panel, calling `onOpen({ callId: claim.call_id, claimId: claim.id })`:
  - line 1: `claimTime(claim)` in `w-14 text-ink-faint tabular-nums`; the resolved speaker id (`speakerResolver(state.speakers)(claim.speaker_id) ?? "--"`) in `w-8` coloured with `speakerColor`; the polarity glyph with `title={label}` and `aria-label={label}` coloured by tone (`text-live`, `text-bad`, `text-ink-dim`, `text-ink-faint`); then the claim text in `text-ink`.
  - line 2, indented under the text: the topics as `text-ink-dim` chips (`rounded border border-line px-1`), then the quote in `text-ink-faint` between straight double quotes, truncated to one line.
  - `status === "unverified"`: the row is `opacity-60` and a `text-warn` marker `unverified` sits after the glyph. `status === "duplicate"`: `opacity-50` and a `text-ink-faint` marker `dup`.
- Build the resolver once per render, outside the map.

- [ ] **Step 3: The audit drawer**

`frontend/components/session/audit-drawer.tsx` (client), props `{ target: { callId: number; claimId: number | null } | null; speakers: Speaker[]; onClose: () => void }`:

- Renders nothing when `target` is null. Otherwise a backdrop (`fixed inset-0 z-20 bg-bg/70`, click closes) and a panel `fixed inset-y-0 right-0 z-30 w-full max-w-2xl overflow-y-auto border-l border-line bg-panel` with `role="dialog"`, `aria-modal="true"`, `aria-labelledby` the heading. Escape closes (a `keydown` listener on `window` added in an effect, removed on cleanup). The close button gets focus on open (`autoFocus`).
- Loads with `fetchCallDetail(target.callId, signal)` in an effect keyed on `target.callId`, with the same `Load` union and Retry button as `speaker-detail.tsx`.
- When ready, with `detail.call` as `call` and `selected = detail.claims.find((c) => c.id === target.claimId) ?? null`:
  - Heading: `call #${call.id} · ${call.step} ${call.prompt_version} · ${call.model} · ${formatT(call.window_t0)}-${formatT(call.window_t1)}` and `attempt N` when `call.attempt > 1`.
  - Meta row, `text-ink-dim tabular-nums`, each as `label value`: `tokens in/out`, `cost $x.xxxx` (or `--`), `latency 2.1s`, `created` as a local time. When `call.error` is set: a `text-bad` paragraph with the error.
  - Section `claims from this call`: one line per claim (same row rendering as the feed's line 1, without the button), the selected one on `bg-panel-raised`. `(none)` when empty.
  - Section `input`: a `<pre className="whitespace-pre-wrap break-words text-xs">`. When `selected` and `markQuote(call.input, selected.quote)` hits, render `before`, `<mark className="bg-accent/30 text-ink">{hit}</mark>`, `after`. When `selected` and it misses, a `text-warn` line above the pre: `quote not found in the window: "${selected.quote}"`.
  - Section `output`: `<pre>` of `call.output ?? "(no answer)"`.
  - Section `parsed`: `<pre>` of `JSON.stringify(call.parsed, null, 2)` or `(did not parse)` when `call.parsed` is null or undefined.
- Section headings are `text-ink-faint` and small; nothing in the drawer uses colours beyond the tokens in `globals.css`.

- [ ] **Step 4: Layout**

`frontend/components/session/session-view.tsx`:

```tsx
"use client";

import { useState } from "react";

import type { Snapshot } from "@/lib/api/schemas";

import { AuditDrawer } from "./audit-drawer";
import { ClaimsFeed } from "./claims-feed";
import { SpeakersPanel } from "./speakers-panel";
import { StatusBar } from "./status-bar";
import { Transcript } from "./transcript";
import { useSessionStream } from "./use-session-stream";
import { VideoEmbed } from "./video-embed";

export function SessionView({ snapshot, error }: { snapshot: Snapshot; error?: string }) {
  const state = useSessionStream(snapshot);
  const [target, setTarget] = useState<{ callId: number; claimId: number | null } | null>(null);
  return (
    <main className="grid h-screen grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] gap-px bg-line">
      {/* The top band is the video's height: speakers scroll under it on the left, claims scroll beside it on the right. */}
      <div className="grid grid-cols-1 gap-px lg:h-[calc(40vh+1.5rem+14rem)] lg:grid-cols-[minmax(0,3fr)_minmax(20rem,2fr)]">
        <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-px">
          <section className="bg-bg p-3">
            <VideoEmbed videoId={state.session.video_id} />
          </section>
          <div className="max-h-[25vh] min-h-0 overflow-y-auto bg-bg lg:max-h-none">
            <SpeakersPanel state={state} />
          </div>
        </div>
        <div className="max-h-[35vh] min-h-0 overflow-y-auto bg-bg lg:max-h-none">
          <ClaimsFeed state={state} onOpen={setTarget} />
        </div>
      </div>
      <section className="min-h-0 bg-bg">
        <Transcript state={state} />
      </section>
      <div>
        {error && <p className="truncate bg-panel px-4 py-1 text-bad">{error}</p>}
        <StatusBar state={state} />
      </div>
      <AuditDrawer target={target} speakers={state.speakers} onClose={() => setTarget(null)} />
    </main>
  );
}
```

Below `lg` everything stacks: video, speakers (capped), claims (capped), transcript, status bar.

- [ ] **Step 5: Verify**

Run: `cd frontend && pnpm test && pnpm type-check && pnpm lint`
Expected: all PASS.

Then render it against seeded data, not the box or a model:
1. `cd backend && docker compose -f compose.local.yaml up -d` and `pnpm dev` with `PG_PORT=5435` in `backend/.env` (tests and dev share `yt-stream-testdb` on this machine). Create the dev database once if it is missing, `docker exec yt-stream-testdb psql -U postgres -tc "select 1 from pg_database where datname = 'yt_stream'" | grep -q 1 || docker exec yt-stream-testdb psql -U postgres -c 'create database yt_stream'`, then `pnpm db:migrate`.
2. Seed one session with a few labelled segments, two calls (one failed) and four claims (ok, ok with a two-line quote, unverified, duplicate) with a short `node --import tsx` script in the scratchpad directory that calls the repositories. Do not commit it.
3. `cd frontend && pnpm dev`, log in, open `/session/<id>`.
4. With the playwright tools: the feed shows the claims newest first with glyphs and markers; the last-call line is red for the failed call; clicking a claim opens the drawer with the quote marked in the input; clicking the unverified one shows the "quote not found" line; Escape closes; a 400 px wide viewport stacks the panels without horizontal scroll. Save screenshots as `phase3-feed.png`, `phase3-drawer.png`, `phase3-narrow.png` under `.superpowers/sdd/2026-09-28-phase-03-claims/`.

- [ ] **Step 6: Commit**

```bash
git add frontend/app/api/calls frontend/components/session
git commit -m "feat(frontend): claims feed and audit drawer beside the video"
```

---

## Task 10: Docs and runbook for phase 3

**Files:**
- Create: `docs/phases/phase-03-claims.md`
- Modify: `docs/PROGRESS.md`, `README.md`, `deploy/README.md`

- [ ] **Step 1:** `docs/phases/phase-03-claims.md`, in the shape of `phase-02-speakers.md`:

```markdown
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
```

- [ ] **Step 2:** `docs/PROGRESS.md`: "Current phase: **3, claims**. In progress." Under Deferred, add:
  - The speaker side of the audit drawer (turn list, name proposals) waits for names in phase 4; the speakers panel's scores stand in.
  - Session cost in the status bar needs a per-session total from the API; phase 4.
  - Prompt names are not substituted into the window until phase 4 gives speakers names.
  - A claim keeps the speaker its quote's line had at extraction time; a later relabel of that line does not re-attribute the claim. The drawer shows the window as it was.

- [ ] **Step 3:** `README.md`: the package table gains a row `proxy/ | Python. The Anthropic wire in front of claude -p. | 4002`. Development gains, after the backend's compose line, "The compose stack now includes the llm-proxy; set `CLAUDE_CODE_OAUTH_TOKEN` in `backend/.env` (`claude setup-token`) or every extraction call is stored as failed." Tests line: unchanged.

  `deploy/README.md`: the table gains `llm-proxy | compose service, built on the box from the clone, Claude Code CLI inside | nothing published, api reaches it as llm-proxy:4000`. Add under "First-time setup" a step 7: "Phase 3: add `CLAUDE_CODE_OAUTH_TOKEN=<token>` to `~/yt-stream/.env` (the same kind of token retina's stack uses; make one with `claude setup-token` on a logged-in machine), then `docker compose build llm-proxy && docker compose up -d`." Under "Day to day", add `../vps/monash.sh 'cd ~/yt-stream && docker compose exec llm-proxy curl -s 127.0.0.1:4000/healthz'`. The deploy paragraph: "rebuilds the api image when `backend/` changed, the proxy image when `proxy/` changed".

- [ ] **Step 4: Commit**

```bash
git add docs README.md deploy/README.md
git commit -m "docs: phase 3 checklist, progress and the proxy in the runbook"
```

---

## Task 11: Live walk and exit (controller)

Run by the controller, not a subagent. Speech is unchanged in this phase, so the walk uses the production speech on the box over a tunnel, exactly as phase 1 did; nothing else on the box is touched until the merge is pushed.

- [ ] **Step 1: Local stack.** `cd backend && docker compose -f compose.local.yaml up -d --build` with `CLAUDE_CODE_OAUTH_TOKEN` set in `backend/.env` (`claude setup-token` on this machine; the local `claude` is 2.1.283). Check `curl -s 127.0.0.1:4002/healthz`, then one real call to prove the login: `curl -s 127.0.0.1:4002/v1/messages -H 'content-type: application/json' -H 'x-api-key: yt-stream' -d '{"model":"haiku","max_tokens":20,"messages":[{"role":"user","content":"Say ok."}]}'`. A `provider_not_logged_in` here means the token is missing or stale; fix that before going on.
- [ ] **Step 2: Tunnel and run.** `/root/ai/fiber/vps/monash.sh -N -L 8100:172.17.0.1:8100` in the background. Backend with `SPEECH_URL=ws://127.0.0.1:8100/sessions`, `LLM_PROXY_URL=http://127.0.0.1:4002`, `PG_PORT=5435`, migrated; then the frontend.
- [ ] **Step 3: Walk.** Start a session from the dashboard on the Bloomberg live URL (`https://www.youtube.com/watch?v=QB5BNdBFujE`). Walk every exit checklist item, with screenshots (playwright) under `.superpowers/sdd/2026-09-28-phase-03-claims/` (`phase3-t2min.png`, `phase3-t10min.png`, `phase3-drawer.png`, `phase3-proxy-down.png`). For the proxy outage item: `docker compose -f compose.local.yaml stop llm-proxy`, wait one interval, screenshot, `start llm-proxy`, wait one interval. Record in the phase doc's Observed section:
  - time from the first transcript line to the first claim
  - calls, claims, verified, unverified and duplicate counts at 2, 5 and 10 minutes (`select status, count(*) from claims where session_id = ... group by 1`)
  - mean and max `latency_ms`, total `cost_usd`, tokens per call
  - three verified claims checked by hand against the transcript line (speaker and time)
  - every unverified claim, and what the model changed in the quote
  - what the feed showed during the outage and how long resumption took
- [ ] **Step 4: Tidy.** Stop the session from the dashboard. Close the tunnel. Leave the local proxy running or stop it; nothing on the box changed.
- [ ] **Step 5: Exit.** Tick the checklist, commit the docs, run the final whole-branch review, then `git switch main && git merge --no-ff phase-03-claims`. Push only when the user asks: a push to `main` deploys to the box within three minutes, and the api will fail every extraction call as "not logged in" until `CLAUDE_CODE_OAUTH_TOKEN` is in `~/yt-stream/.env` and the proxy image is built there (deploy/README.md step 7). Do that step by hand on the box before or right after the push.
