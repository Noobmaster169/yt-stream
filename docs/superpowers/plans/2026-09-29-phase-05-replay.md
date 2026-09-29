# Replay and Compare Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replay a stored session's audio as a new session with changed settings, and compare two sessions of the same audio on one page.

**Architecture:** Speech learns a third source, `replay_of`, and reads that session's headerless `audio.raw` itself. The
backend's claim and naming loops move from a wall-clock timer to stream time, so a fast replay makes the calls a live
run would; a new `POST /sessions/:id/replay` creates the replay session. The frontend adds a replay panel and banner
on the session page and a `/compare` page built from two existing snapshots.

**Tech Stack:** Python 3.10 + FastAPI + pytest (speech), TypeScript + Express + pg + zod + vitest (backend), Next.js 16 + React + Tailwind + zod + vitest (frontend).

**Spec:** `docs/superpowers/specs/2026-09-29-replay-and-compare-design.md`

## Global Constraints

- Branch `phase-05-replay` (already created, spec committed on it). One commit per task, conventional prefixes as in `git log` (`feat(backend):`, `feat(frontend):`, `feat(speech):`, `docs:`).
- Commit messages have no `Co-Authored-By` or "Generated with" lines.
- Tests only where this plan writes them; QA is manual on the live site. No fixtures, no smoke scripts.
- Backend tests need Postgres: on this machine `TEST_PG_PORT=5435` (already in `backend/.env`). Run `pnpm test` from `backend/`.
- Speech tests: `cd speech && .venv/bin/pytest -q`.
- Frontend checks: `cd frontend && pnpm test && pnpm type-check && pnpm lint && pnpm build`.
- Match the surrounding code: one-line doc comments that say why, zod on both sides of the API, no new dependencies.
- The replay speed default is `0` (as fast as possible). Loop defaults stay: `extract_interval_s` 30, `name_interval_s` 60.
- Claim matching on the compare page: `t0` within 30 s and word Jaccard of the `claim` text >= 0.5, greedy best-first, one-to-one.

## Review Focus

- A replay of a session whose recording is missing (e.g. a session from before speech recorded audio, or speech's data wiped): speech must answer `session.ended` `error` `no recording for <id>`, and the replay session shows that error, not a hang. Pinned in Task 1.
- A replay started while the original is still `live`: 409, and the button is not shown. Pinned in Task 3.
- A fast replay where many interval boundaries pass while one model call is in flight: every boundary runs, in order, none skipped. Pinned in Task 2.
- Replay claims leaking into `/claims` counts or facets. Pinned in Task 3.
- Two claims that match the same claim on the other side: matching must stay one-to-one. Pinned in Task 5.

---

### Task 1: Speech reads a stored recording (`replay_of`)

**Files:**
- Modify: `speech/src/speech/events.py` (StartMessage)
- Modify: `speech/src/speech/source.py` (add `ffmpeg_raw_pcm`)
- Modify: `speech/src/speech/server.py` (`build_source` takes `data_root`)
- Test: `speech/tests/test_server.py`, `speech/tests/test_source.py`

**Interfaces:**
- Produces: start message field `replay_of: str | None` (same pattern as `session_id`); exactly one of `url`, `file`, `replay_of`. Backend Task 3 sends it.

- [ ] **Step 1: Write the failing tests**

Append to `speech/tests/test_source.py`:

```python
def test_raw_pcm_spawn_names_the_input_format(monkeypatch):
    seen = {}

    def fake_popen(cmd, **kwargs):
        seen["cmd"] = cmd
        return FakeProc(b"")

    monkeypatch.setattr("speech.source.subprocess.Popen", fake_popen)
    from speech.source import ffmpeg_raw_pcm

    ffmpeg_raw_pcm("/data/s1/audio.raw")
    cmd = seen["cmd"]
    # The format flags must come before -i: they describe the input, which has no header to probe.
    assert cmd[cmd.index("-i") - 6 : cmd.index("-i")] == ["-f", "s16le", "-ar", "16000", "-ac", "1"]
    assert cmd[cmd.index("-i") + 1] == "/data/s1/audio.raw"
```

Append to `speech/tests/test_server.py`:

```python
def test_start_message_takes_exactly_one_source():
    from pydantic import ValidationError
    from speech.events import StartMessage

    assert StartMessage(session_id="r1", replay_of="orig-1").replay_of == "orig-1"
    with pytest.raises(ValidationError):
        StartMessage(session_id="r1", replay_of="orig-1", url="https://x")
    with pytest.raises(ValidationError):
        StartMessage(session_id="r1", replay_of="../etc")


def test_replay_of_a_missing_recording_is_refused(tmp_path: Path):
    app = create_app(lambda: FakeTranscriber([]), data_root=tmp_path)
    with TestClient(app) as client, client.websocket_connect("/sessions") as ws:
        ws.send_json({"session_id": "r2", "replay_of": "gone", "speed": 0})
        event = parse_event(ws.receive_text())
    assert event.type == "session.ended" and event.reason == "error" and event.message == "no recording for gone"


@needs_ffmpeg
def test_replay_reads_the_original_recording(tmp_path: Path):
    app = create_app(lambda: FakeTranscriber([[Word(w="tone", t0=0.0, t1=1.0, p=1.0)]]), data_root=tmp_path)
    with TestClient(app) as client:
        with client.websocket_connect("/sessions") as ws:
            ws.send_json({"session_id": "orig", "file": FIXTURE, "speed": 0, "config": {"diarize": False}})
            while parse_event(ws.receive_text()).type != "session.ended":
                pass
        with client.websocket_connect("/sessions") as ws:
            ws.send_json({"session_id": "again", "replay_of": "orig", "speed": 0, "config": {"diarize": False}})
            events = []
            while True:
                event = parse_event(ws.receive_text())
                events.append(event)
                if event.type == "session.ended":
                    break
    assert events[-1].reason == "source_ended"
    assert (tmp_path / "again" / "audio.raw").stat().st_size == (tmp_path / "orig" / "audio.raw").stat().st_size
```

Also update the expected message in `test_websocket_rejects_a_bad_start_message` from `"url or file"` to `"url, file or replay_of"`.

- [ ] **Step 2: Run to verify they fail**

Run: `cd speech && .venv/bin/pytest -q tests/test_source.py tests/test_server.py`
Expected: FAIL (`ffmpeg_raw_pcm` missing; `replay_of` rejected as an extra field or ignored).

- [ ] **Step 3: Implement**

`speech/src/speech/events.py`, in `StartMessage`:

```python
    session_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    url: str | None = None
    file: str | None = None
    # A stored session to run again; its id becomes a path under the data root too, hence the same pattern.
    replay_of: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,64}$")
    speed: float = 1.0
    config: SessionConfig = SessionConfig()

    @model_validator(mode="after")
    def exactly_one_source(self) -> "StartMessage":
        if sum(x is not None for x in (self.url, self.file, self.replay_of)) != 1:
            raise ValueError("exactly one of url, file or replay_of")
        return self
```

`speech/src/speech/source.py`, below `ffmpeg_pcm`:

```python
def ffmpeg_raw_pcm(path: str) -> subprocess.Popen:
    """A recording this service wrote: headerless PCM that ffmpeg cannot probe, so its format is given."""
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
        "-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", "1",
        "-i", path, "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-acodec", "pcm_s16le", "-f", "s16le", "-",
    ]
    return subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
```

`speech/src/speech/server.py`:

```python
from speech.source import FileSource, HlsSource, Source, SourceError, ffmpeg_raw_pcm


def build_source(start: StartMessage, data_root: Path) -> Source:
    if start.url is not None:
        return HlsSource(start.url)
    if start.replay_of is not None:
        recording = data_root / start.replay_of / "audio.raw"
        if not recording.is_file():
            raise SourceError(f"no recording for {start.replay_of}")
        return FileSource(str(recording), speed=start.speed, spawn=ffmpeg_raw_pcm)
    assert start.file is not None
    return FileSource(start.file, speed=start.speed)
```

and in the websocket handler `source = build_source(start, data_root)`. The existing `except Exception` around it already turns the `SourceError` into `refuse(ws, str(error))`. Check `SourceError` is exported from `source.py` (it is used by `HlsSource`).

- [ ] **Step 4: Run to verify they pass**

Run: `cd speech && .venv/bin/pytest -q`
Expected: all pass (GPU test skipped).

- [ ] **Step 5: Commit**

```bash
git add speech && git commit -m "feat(speech): replay_of runs a stored recording again, read as raw PCM"
```

---

### Task 2: Loops run on stream time

**Files:**
- Modify: `backend/src/ingest/loop.ts` (rewrite)
- Modify: `backend/src/ingest/extractor.ts`, `backend/src/ingest/namer.ts`, `backend/src/ingest/session-runner.ts`
- Modify: `backend/src/repositories/segments.ts` (add `lastUpTo`)
- Test: `backend/test/loop.test.ts` (rewrite), `backend/test/extractor.test.ts`, `backend/test/namer.test.ts`, `backend/test/session-runner.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Loop {
    advance(t: number): void;              // stream time reached t
    tick(upTo?: number): Promise<void>;    // queue one run over lines with t1 <= upTo (default Infinity)
    flush(): Promise<void>;
    stop(): void;
  }
  export function createLoop(run: (upTo: number) => Promise<void>, opts: { intervalS: number; finalRun: boolean }): Loop;
  ```
  `Timers` and `start()` are removed everywhere (`extractor.ts` re-exports `Timers` today; drop that export and the `timers` deps field of `createExtractor` / `createNamer`).
- `segments.lastUpTo(db, sessionId, upTo: number): Promise<Segment | null>` — the segment with the greatest `t0` among those with `t1 <= upTo`.

- [ ] **Step 1: Rewrite the loop tests**

Replace `backend/test/loop.test.ts` with:

```ts
import { expect, test } from "vitest";

import { createLoop } from "../src/ingest/loop";

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("advance queues one run per boundary passed, in order, each up to its boundary", async () => {
  const seen: number[] = [];
  const loop = createLoop(async (upTo) => void seen.push(upTo), { intervalS: 30, finalRun: false });
  loop.advance(10);
  loop.advance(65);
  loop.advance(89.9);
  loop.advance(90);
  await loop.flush();
  expect(seen).toEqual([30, 60, 90]);
});

test("boundaries passed while a run is in flight all run afterwards; none is skipped", async () => {
  const seen: number[] = [];
  let release: () => void = () => {};
  const loop = createLoop(
    (upTo) => {
      seen.push(upTo);
      return upTo === 30 ? new Promise<void>((resolve) => (release = resolve)) : Promise.resolve();
    },
    { intervalS: 30, finalRun: false },
  );
  loop.advance(30);
  await settle();
  loop.advance(150);
  await settle();
  expect(seen).toEqual([30]);
  release();
  await loop.flush();
  expect(seen).toEqual([30, 60, 90, 120, 150]);
});

test("flush with finalRun runs once more over everything; without it, nothing new", async () => {
  const seen: string[] = [];
  const final = createLoop(async (upTo) => void seen.push(`final ${upTo}`), { intervalS: 30, finalRun: true });
  final.advance(40);
  await final.flush();
  const quiet = createLoop(async (upTo) => void seen.push(`quiet ${upTo}`), { intervalS: 30, finalRun: false });
  await quiet.flush();
  expect(seen).toEqual(["final 30", "final Infinity"]);
});

test("nothing runs after stop, including what was queued", async () => {
  const seen: number[] = [];
  let release: () => void = () => {};
  const loop = createLoop(
    (upTo) => {
      seen.push(upTo);
      return new Promise<void>((resolve) => (release = resolve));
    },
    { intervalS: 30, finalRun: true },
  );
  loop.advance(90);
  await settle();
  loop.stop();
  release();
  await loop.flush();
  loop.advance(200);
  await loop.tick();
  expect(seen).toEqual([30]);
});

test("a run that throws does not stop the queue", async () => {
  const seen: number[] = [];
  const loop = createLoop(
    async (upTo) => {
      seen.push(upTo);
      if (upTo === 30) throw new Error("boom");
    },
    { intervalS: 30, finalRun: false },
  );
  loop.advance(60);
  await loop.flush();
  expect(seen).toEqual([30, 60]);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd backend && pnpm vitest run test/loop.test.ts`
Expected: FAIL (`advance` is not a function).

- [ ] **Step 3: Rewrite `backend/src/ingest/loop.ts`**

```ts
import type { Queryable } from "../db";
import type { Hub } from "../realtime/hub";

export interface Loop {
  /** Stream time reached t: every interval boundary it passed is queued as a run over the lines up to that boundary. */
  advance(t: number): void;
  /** Queues one run over the lines that end by upTo (all of them by default) and resolves when it is done. */
  tick(upTo?: number): Promise<void>;
  /** Waits for the queue; a loop made with finalRun then runs once more over everything, so the tail is not lost. */
  flush(): Promise<void>;
  /** Nothing runs after this, including what is still queued. */
  stop(): void;
}

/** What the session runner is given: one per kind of loop. Null means this session does not run it; a throw refuses the session's config. */
export type LoopFactory = (input: { db: Queryable; hub: Hub; sessionId: string; config: Record<string, unknown> }) => Loop | null;

/**
 * A per-session job on stream time, one run at a time. Runs queue instead of skipping, so a replay faster than
 * the model makes the same calls a live run would, only later.
 */
export function createLoop(run: (upTo: number) => Promise<void>, opts: { intervalS: number; finalRun: boolean }): Loop {
  let queue: Promise<void> = Promise.resolve();
  let next = opts.intervalS;
  let stopped = false;

  function tick(upTo = Number.POSITIVE_INFINITY): Promise<void> {
    // Runs log their own failures; one that throws anyway must not wedge the queue.
    queue = queue.then(() => (stopped ? undefined : run(upTo))).catch(() => undefined);
    return queue;
  }

  return {
    advance(t) {
      while (!stopped && t >= next) {
        void tick(next);
        next += opts.intervalS;
      }
    },
    tick,
    async flush() {
      let seen: Promise<void>;
      do {
        seen = queue;
        await seen;
      } while (seen !== queue);
      if (opts.finalRun && !stopped) await tick();
    },
    stop() {
      stopped = true;
    },
  };
}
```

- [ ] **Step 4: Run loop tests**

Run: `cd backend && pnpm vitest run test/loop.test.ts`
Expected: PASS.

- [ ] **Step 5: Add `segments.lastUpTo`**

In `backend/src/repositories/segments.ts`, after `latest`:

```ts
/** The newest segment that has ended by upTo: what a stream-time run treats as "now". */
export async function lastUpTo(db: Queryable, sessionId: string, upTo: number): Promise<Segment | null> {
  const { rows } = await db.query<Row>(
    `select ${COLUMNS} from segments where session_id = $1 and t1 <= $2 order by t0 desc limit 1`,
    [sessionId, Number.isFinite(upTo) ? upTo : Number.MAX_SAFE_INTEGER],
  );
  return rows[0] ? toSegment(rows[0]) : null;
}
```

- [ ] **Step 6: Extractor and namer take `upTo`**

`backend/src/ingest/extractor.ts`: remove `Timers` from the import and the `export type { Timers };` line, remove `timers?: Timers` from `ExtractorDeps`, and change `run`:

```ts
  async function run(upTo: number): Promise<void> {
    try {
      const from = Math.max(0, cursorT - config.context_tail_s - SEGMENT_MARGIN_S);
      const to = Number.isFinite(upTo) ? upTo : undefined;
      // A line that ends after the boundary belongs to the next run, as it would have live.
      const upToNow = (await segments.list(db, sessionId, { from, to })).filter((s) => s.t1 <= upTo);
      const window = selectWindow(segmentsToLines(upToNow), cursorT, config);
      ...rest unchanged...
```

and `return createLoop(run, { intervalS: config.extract_interval_s, finalRun: true });`. Update the doc comment of `createExtractor` from "every interval" to "every interval of stream time".

`backend/src/ingest/namer.ts`: same removals, and:

```ts
  async function run(upTo: number): Promise<void> {
    try {
      const last = await segments.lastUpTo(db, sessionId, upTo);
      if (!last) return;
      const from = Math.max(0, last.t1 - config.name_window_s - SEGMENT_MARGIN_S);
      const roster = await speakers.list(db, sessionId);
      const recent = (await segments.list(db, sessionId, { from, to: last.t1 })).filter((s) => s.t1 <= upTo);
      const window = selectNameWindow(segmentsToLines(recent), roster, config);
      ...rest unchanged...
```

and `return createLoop(run, { intervalS: config.name_interval_s, finalRun: false });`.

- [ ] **Step 7: The runner advances the loops**

`backend/src/ingest/session-runner.ts`:
- In `case "asr.segment"`, after `hub.publish(...)`: 
  ```ts
        for (const loop of loops.get(sessionId) ?? []) loop.advance(stored.t1);
  ```
- In `connectSession`, replace `for (const loop of own) loop.start();` with nothing (keep `loops.set(sessionId, own)` inside the `if`).

- [ ] **Step 8: Update the existing tests to the new API**

- `backend/test/extractor.test.ts`: delete `fakeTimers` and the `Timers` import; drop `timers: ...` from every `createExtractor` call. Replace the test that calls `extractor.start()` and checks `timers.intervals` (around line 95) with:

  ```ts
  test("a stream-time run only sees lines that ended by its boundary", async () => {
    await inRollback(async (tx) => {
      const hub = createHub(100);
      const s = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
      await say(tx, s.id, 0, "rates will fall"); // ends at 5
      await say(tx, s.id, 8, "oil is up"); // ends at 13
      const requests: LlmRequest[] = [];
      const llm = fakeLlm([claimsAnswer("rates will fall"), claimsAnswer("oil is up")]);
      const spy: LlmClient = { complete: (req) => (requests.push(req), llm.client.complete(req)) };
      const extractor = createExtractor({ db: tx, hub, sessionId: s.id, llm: spy, config });
      await extractor.tick(10);
      expect(requests[0]!.messages.at(-1)!.content).toContain("rates will fall");
      expect(requests[0]!.messages.at(-1)!.content).not.toContain("oil is up");
      await extractor.tick(20);
      expect(requests[1]!.messages.at(-1)!.content).toContain("oil is up");
    });
  });
  ```
  Check `LlmClient`/`LlmRequest` in `src/agents/llm-client.ts` for the exact method and message field names and adapt the spy and the two `content` reads to them; the assertions stay the same.
- `backend/test/namer.test.ts`: delete the `timers` const and drop `timers` from every `createNamer` call.
- `backend/test/session-runner.test.ts`, `fakeExtractors`: replace `start: () => ...` with `advance: (t) => void log.push(\`advance ${sessionId} ${t}\`)` and add `tick: async () => {}` if missing. In "the extractor starts with the link…" expect `[]` after start and `[\`flush ${id}\`, \`stop ${id}\`]` after stop. Add:

  ```ts
  test("a stored segment advances each loop to its end time", async () => {
    await inRollback(async (tx) => {
      const hub = createHub(100);
      const speech = fakeSpeech([started, segment], { closeAfter: false });
      const extractors = fakeExtractors();
      const runner = createSessionRunner({ db: tx, hub, connect: speech.connector, loops: [extractors.factory] });
      const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
      await runner.start(created.id);
      await speech.done;
      expect(extractors.log).toEqual([`advance ${created.id} 1.2`]);
    });
  });
  ```
  (`segment` above ends at `t1: 1.2`.) If `speech.done` resolves before the handler stored the segment, await `new Promise((r) => setImmediate(r))` once more, as the neighbouring tests do.

- [ ] **Step 9: Run the backend suite and type-check**

Run: `cd backend && pnpm test && pnpm type-check`
Expected: all pass. `grep -rn "Timers\|\.start()" src test` finds no loop leftovers (session `runner.start` is fine).

- [ ] **Step 10: Commit**

```bash
git add backend && git commit -m "feat(backend): claim and naming loops run on stream time, queued in order, so a fast replay makes the calls a live run would"
```

---

### Task 3: `POST /sessions/:id/replay`, and replays out of the explorer

**Files:**
- Modify: `backend/src/contracts.ts` (`Session.replay_of`, `StartMessage.replay_of`, `ReplayBody`)
- Modify: `backend/src/repositories/sessions.ts` (column, `NewSession.replayOf`)
- Modify: `backend/src/routes/sessions.routes.ts` (config check shared, replay route)
- Create: `backend/src/lib/replay-config.ts`
- Modify: `backend/src/ingest/session-runner.ts` (`connectSession` sends `replay_of`)
- Modify: `backend/src/repositories/claim-search.ts` (exclude replays)
- Test: `backend/test/claim-search.test.ts`, `backend/test/app.test.ts` (or wherever `POST /sessions` is tested — `grep -n "post(\"/sessions\"" test/*.ts`)

**Interfaces:**
- Consumes: speech `replay_of` (Task 1).
- Produces: `Session.replay_of: string | null` in every session JSON; `POST /sessions/:id/replay` body `{ config?: Record<string, unknown>; speed?: number }` → 201 `Session`; 404 / 409 `{ error: "session is still running" }` / 400 `{ error }`.
  `replayConfig(original: Record<string, unknown>, speed: number, overrides: Record<string, unknown>): Record<string, unknown>`.

- [ ] **Step 1: Write the failing tests**

In `backend/test/claim-search.test.ts`, add:

```ts
test("a replay's claims count nowhere", async () => {
  await inRollback(async (tx) => {
    const orig = await sessions.create(tx, { sourceUrl: "https://www.youtube.com/watch?v=CCCCCCCCCCC", sourceFile: null, config: {} });
    const replay = await sessions.create(tx, { sourceUrl: orig.source_url, sourceFile: null, config: {}, replayOf: orig.id });
    for (const s of [orig, replay]) {
      const c = await calls.insert(tx, s.id, call);
      await claims.insertMany(tx, s.id, c.id, [claim({ speaker: null, t0: 5, topics: ["oil"], polarity: "neutral", claim: "Oil climbs" })]);
    }
    const result = await search(tx, ClaimSearchQuery.parse({ topic: ["oil"] }));
    expect(result.total).toBe(1);
    expect(result.shows.map((s) => s.session_id)).toEqual([orig.id]);
  });
});
```

In the file that tests the sessions routes over HTTP (find it with the grep above; it builds the app with a fake runner), add three tests in its style:

```ts
test("replay makes a new session of the same video with merged config and speed 0 by default", async () => {
  // create an original with config { match_threshold: 0.6, extract_model: "haiku" }, set its status to 'stopped'
  // POST /sessions/:id/replay { config: { match_threshold: 0.65, extract_model: null } }
  // expect 201; body.replay_of === original.id; body.source_url === original.source_url
  // expect body.config toEqual { match_threshold: 0.65, speed: 0 }
});

test("replay of a live session is a 409, of an unknown one a 404", async () => {
  // original with status 'live' → 409 { error: "session is still running" }
  // POST /sessions/00000000-0000-0000-0000-000000000000/replay → 404
});

test("replay refuses a bad merged config with the key named", async () => {
  // POST replay { config: { extract_prompt: "v99" } } → 400, error matches /extract prompt v99/
});
```

Write the bodies with the same helpers the file already uses for `POST /sessions` (request agent, fake runner, `inRollback`). Set status with `sessions.setStatus(tx, id, "stopped")`.

- [ ] **Step 2: Run to verify they fail**

Run: `cd backend && pnpm vitest run test/claim-search.test.ts <routes test file>`
Expected: FAIL (`replayOf` unknown; route 404).

- [ ] **Step 3: Contracts**

`backend/src/contracts.ts`:
- `StartMessage`: add `replay_of: z.string().optional(),` after `file`.
- `Session`: add `replay_of: z.string().nullable(),` after `source_file`.
- After `CreateSessionBody`:
  ```ts
  // A null config value removes the key from the original's config, so the replay falls back to the default.
  export const ReplayBody = z.object({ config: SessionConfig.optional(), speed: z.number().nonnegative().optional() });
  export type ReplayBody = z.infer<typeof ReplayBody>;
  ```

- [ ] **Step 4: Repository**

`backend/src/repositories/sessions.ts`: add `replay_of: string | null` to `Row`; append `, replay_of` to `COLUMNS` (after `source_file`); `NewSession` gains `replayOf?: string | null`; `create` inserts it:

```ts
    `insert into sessions (source_url, source_file, config, replay_of) values ($1, $2, $3, $4) returning ${COLUMNS}`,
    [input.sourceUrl, input.sourceFile, JSON.stringify(input.config), input.replayOf ?? null],
```

- [ ] **Step 5: Config merge**

Create `backend/src/lib/replay-config.ts`:

```ts
/** The original's config, then the replay's speed, then the overrides; a null override removes the key so its default applies. */
export function replayConfig(original: Record<string, unknown>, speed: number, overrides: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...original, speed };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  return merged;
}
```

- [ ] **Step 6: Route**

`backend/src/routes/sessions.routes.ts`: move the four config checks (ExtractConfig parse, extract prompt version, NameConfig parse, name prompt version) out of `POST /` into a function in the same file, and use it in both routes:

```ts
/** The same checks for a new session and a replay: a bad key or an unknown prompt version is named in the refusal. */
function configError(config: Record<string, unknown>): string | null {
  const extract = ExtractConfig.safeParse(config);
  if (!extract.success) {
    const issue = extract.error.issues[0];
    return `config.${issue?.path.join(".")}: ${issue?.message}`;
  }
  if (!listVersions("extract").includes(extract.data.extract_prompt)) return `no extract prompt ${extract.data.extract_prompt}`;
  const naming = NameConfig.safeParse(config);
  if (!naming.success) {
    const issue = naming.error.issues[0];
    return `config.${issue?.path.join(".")}: ${issue?.message}`;
  }
  if (!listVersions("name").includes(naming.data.name_prompt)) return `no name prompt ${naming.data.name_prompt}`;
  return null;
}
```

`POST /` becomes: parse body → url check → build `config` → `const refused = configError(config); if (refused) { res.status(400).json({ error: refused }); return; }` → create → start (unchanged otherwise).

Add after `POST /`:

```ts
  router.post("/:id/replay", async (req, res, next) => {
    try {
      const body = ReplayBody.safeParse(req.body ?? {});
      if (!body.success) {
        res.status(400).json({ error: body.error.issues[0]?.message ?? "invalid body" });
        return;
      }
      const original = await sessions.get(db, req.params.id);
      if (!original) {
        res.status(404).json({ error: "session not found" });
        return;
      }
      // Its recording is still growing: a replay would stop wherever the file happened to end.
      if (original.status === "starting" || original.status === "live") {
        res.status(409).json({ error: "session is still running" });
        return;
      }
      const config = replayConfig(original.config, body.data.speed ?? 0, body.data.config ?? {});
      const refused = configError(config);
      if (refused) {
        res.status(400).json({ error: refused });
        return;
      }
      const created = await sessions.create(db, { sourceUrl: original.source_url, sourceFile: original.source_file, config, replayOf: original.id });
      res.status(201).json(await runner.start(created.id));
    } catch (error) {
      next(error);
    }
  });
```

Imports: `ReplayBody` from `../contracts`, `replayConfig` from `../lib/replay-config`. The route sits before `GET /:id` so it is clear; Express matches by method anyway.

- [ ] **Step 7: Runner sends `replay_of`**

`backend/src/ingest/session-runner.ts`, in `connectSession`:

```ts
    // A replay's url is kept for the page's embed; speech reads the stored recording instead.
    const replayOf = session.replay_of ?? undefined;
    const start: StartMessage = {
      session_id: sessionId,
      url: replayOf ? undefined : (session.source_url ?? undefined),
      file: replayOf ? undefined : (session.source_file ?? undefined),
      replay_of: replayOf,
      speed: typeof speed === "number" ? speed : undefined,
      config: session.config,
    };
```

Check the ws speech client serialises the start message with `JSON.stringify` (undefined fields drop out); if it validates against `StartMessage` first, the contract change covers it.

- [ ] **Step 8: Explorer excludes replays**

`backend/src/repositories/claim-search.ts`, in the `hits` CTE, after the last `left join speakers ...` line add:

```sql
  -- Replays are experiments on the same audio; counting them would double a show's claims.
  where ss.replay_of is null
```

- [ ] **Step 9: Run the suite**

Run: `cd backend && pnpm test && pnpm type-check`
Expected: all pass (fix any other test that builds a `Session` literal by adding `replay_of: null`).

- [ ] **Step 10: Commit**

```bash
git add backend && git commit -m "feat(backend): POST /sessions/:id/replay, the runner sends replay_of, and the claims explorer leaves replays out"
```

---

### Task 4: Compare helpers (`lib/compare.ts`)

**Files:**
- Create: `frontend/lib/compare.ts`
- Test: `frontend/lib/compare.test.ts`
- Modify: `frontend/lib/api/schemas.ts` (`Session.replay_of`)

**Interfaces:**
- Produces:
  ```ts
  export interface ConfigChange { key: string; a: unknown; b: unknown }
  export function configDiff(a: Record<string, unknown>, b: Record<string, unknown>, ignore?: string[]): ConfigChange[]; // ignore defaults to ["speed"]; keys sorted
  export function formatSetting(value: unknown): string;   // undefined → "default", strings bare, else JSON
  export interface ClaimPair { a: Claim | null; b: Claim | null }
  export function matchClaims(a: Claim[], b: Claim[], opts?: { windowS?: number; minOverlap?: number }): ClaimPair[]; // sorted by stream time, unplaced last
  export function pairT0(pair: ClaimPair): number | null;
  export interface SpeakerRun { t0: number; t1: number; speaker: string | null }
  export function speakerRuns(segments: Segment[], resolve: (id: string | null) => string | null): SpeakerRun[];
  export function sameAudio(a: Session, b: Session): boolean;
  ```
  `Session.replay_of: string | null` in the frontend schema.

- [ ] **Step 1: Schema**

`frontend/lib/api/schemas.ts`, `Session`: add after `source_file`:

```ts
  // Older backends omit it; every session before phase 5 is an original.
  replay_of: z.string().nullable().default(null),
```

- [ ] **Step 2: Write the failing tests**

Create `frontend/lib/compare.test.ts`:

```ts
import { describe, expect, test } from "vitest";

import type { Claim } from "./api/schemas";
import { configDiff, matchClaims } from "./compare";

let nextId = 1;
const claim = (t0: number | null, text: string, session = "a"): Claim => ({
  id: nextId++, session_id: session, call_id: 1, speaker_id: "S1", t0, t1: t0 === null ? null : t0 + 3, claim: text, topics: [],
  polarity: "neutral", quote: text, quote_verified: true, status: "ok", created_at: "2026-09-29T00:00:00Z",
});

describe("matchClaims", () => {
  test("pairs near, similar claims and leaves the rest alone, in stream order", () => {
    const a1 = claim(10, "The Fed will cut rates twice this year");
    const a2 = claim(200, "Oil prices will climb");
    const b1 = claim(25, "The Fed will cut rates twice");
    const b2 = claim(90, "Gold is overbought");
    const pairs = matchClaims([a1, a2], [b1, b2]);
    expect(pairs.map((p) => [p.a?.id ?? null, p.b?.id ?? null])).toEqual([
      [a1.id, b1.id],
      [null, b2.id],
      [a2.id, null],
    ]);
  });

  test("a similar claim more than 30 s away is not a match", () => {
    const pairs = matchClaims([claim(10, "Oil prices will climb")], [claim(45, "Oil prices will climb")]);
    expect(pairs).toHaveLength(2);
  });

  test("one-to-one: two near-identical claims on one side take one partner each at most", () => {
    const a1 = claim(10, "Oil prices will climb");
    const b1 = claim(12, "Oil prices will climb");
    const b2 = claim(14, "Oil prices will climb higher");
    const pairs = matchClaims([a1], [b1, b2]);
    expect(pairs.filter((p) => p.a && p.b)).toEqual([{ a: a1, b: b1 }]);
    expect(pairs.filter((p) => !p.a).map((p) => p.b)).toEqual([b2]);
  });
});

test("configDiff lists changed, added and removed keys, sorted, without speed", () => {
  expect(configDiff({ speed: 1, match_threshold: 0.6, extract_model: "haiku" }, { speed: 0, match_threshold: 0.65, name_floor: 0.8 })).toEqual([
    { key: "extract_model", a: "haiku", b: undefined },
    { key: "match_threshold", a: 0.6, b: 0.65 },
    { key: "name_floor", a: undefined, b: 0.8 },
  ]);
});
```

- [ ] **Step 3: Run to verify they fail**

Run: `cd frontend && pnpm vitest run lib/compare.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 4: Implement `frontend/lib/compare.ts`**

```ts
import type { Claim, Segment, Session } from "./api/schemas";

export interface ConfigChange {
  key: string;
  a: unknown;
  b: unknown;
}

/** Keys whose values differ; speed is how fast a replay ran, not a setting that changes what it finds. */
export function configDiff(a: Record<string, unknown>, b: Record<string, unknown>, ignore: string[] = ["speed"]): ConfigChange[] {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !ignore.includes(k)).sort();
  return keys.filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((key) => ({ key, a: a[key], b: b[key] }));
}

export function formatSetting(value: unknown): string {
  if (value === undefined) return "default";
  return typeof value === "string" ? value : JSON.stringify(value);
}

export interface ClaimPair {
  a: Claim | null;
  b: Claim | null;
}

const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean));

function overlap(x: Set<string>, y: Set<string>): number {
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  const union = x.size + y.size - shared;
  return union === 0 ? 0 : shared / union;
}

export function pairT0(pair: ClaimPair): number | null {
  const ts = [pair.a?.t0, pair.b?.t0].filter((t): t is number => typeof t === "number");
  return ts.length ? Math.min(...ts) : null;
}

/** The same claim twice is near in time and mostly the same words; best pairs first, each claim used once. */
export function matchClaims(a: Claim[], b: Claim[], opts: { windowS?: number; minOverlap?: number } = {}): ClaimPair[] {
  const windowS = opts.windowS ?? 30;
  const minOverlap = opts.minOverlap ?? 0.5;
  const bWords = b.map((c) => wordsOf(c.claim));
  const candidates: { i: number; j: number; score: number; dt: number }[] = [];
  a.forEach((ca, i) => {
    if (ca.t0 === null) return;
    const aw = wordsOf(ca.claim);
    b.forEach((cb, j) => {
      if (cb.t0 === null) return;
      const dt = Math.abs(ca.t0! - cb.t0);
      if (dt > windowS) return;
      const score = overlap(aw, bWords[j]!);
      if (score >= minOverlap) candidates.push({ i, j, score, dt });
    });
  });
  candidates.sort((x, y) => y.score - x.score || x.dt - y.dt);
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  const pairs: ClaimPair[] = [];
  for (const c of candidates) {
    if (usedA.has(c.i) || usedB.has(c.j)) continue;
    usedA.add(c.i);
    usedB.add(c.j);
    pairs.push({ a: a[c.i]!, b: b[c.j]! });
  }
  a.forEach((ca, i) => usedA.has(i) || pairs.push({ a: ca, b: null }));
  b.forEach((cb, j) => usedB.has(j) || pairs.push({ a: null, b: cb }));
  return pairs.sort((x, y) => (pairT0(x) ?? Infinity) - (pairT0(y) ?? Infinity));
}

export interface SpeakerRun {
  t0: number;
  t1: number;
  speaker: string | null;
}

// Words of one speaker closer than this read as one stretch on the strip.
const JOIN_GAP_S = 2;

/** Who spoke when, as runs of the resolved speaker over the words, for a strip over the stream's length. */
export function speakerRuns(segments: Segment[], resolve: (id: string | null) => string | null): SpeakerRun[] {
  const runs: SpeakerRun[] = [];
  for (const segment of segments) {
    for (const word of segment.words) {
      const speaker = resolve(word.speaker_id);
      const last = runs.at(-1);
      if (last && last.speaker === speaker && word.t0 - last.t1 <= JOIN_GAP_S) last.t1 = Math.max(last.t1, word.t1);
      else runs.push({ t0: word.t0, t1: word.t1, speaker });
    }
  }
  return runs;
}

/** One is a replay of the other, or both replay the same original. */
export function sameAudio(a: Session, b: Session): boolean {
  return a.id === b.replay_of || b.id === a.replay_of || (a.replay_of !== null && a.replay_of === b.replay_of);
}
```

- [ ] **Step 5: Run to verify they pass**

Run: `cd frontend && pnpm vitest run lib/compare.test.ts && pnpm type-check`
Expected: PASS. (If `Segment.words` is not in stream order within a segment, it is; segments come ordered by `t0` in the snapshot.)

- [ ] **Step 6: Commit**

```bash
git add frontend && git commit -m "feat(frontend): compare helpers: config diff, claim matching, speaker runs; sessions carry replay_of"
```

---

### Task 5: Replay panel, replay banner, home tag

**Files:**
- Modify: `frontend/lib/api/sessions.ts` (`replaySession`)
- Modify: `frontend/app/actions/sessions.ts` (`replaySessionAction`)
- Create: `frontend/lib/replay-settings.ts` (the known settings list)
- Create: `frontend/components/session/session-bar.tsx` (banner + replay panel)
- Modify: `frontend/components/session/session-view.tsx` (render the bar, one more grid row)
- Modify: `frontend/app/session/[id]/page.tsx` (load the original's session and title)
- Modify: `frontend/app/page.tsx` (replay tag)

**Interfaces:**
- Consumes: `configDiff`, `formatSetting` (Task 4); `POST /sessions/:id/replay` (Task 3).
- Produces: `replaySession(id: string, body: { config?: Record<string, unknown>; speed?: number }): Promise<Session>`; `replaySessionAction(prev: ReplayState, formData: FormData): Promise<ReplayState>` with `ReplayState = { error: string | null }`.

- [ ] **Step 1: API function**

`frontend/lib/api/sessions.ts`:

```ts
export async function replaySession(id: string, body: { config?: Record<string, unknown>; speed?: number }): Promise<Session> {
  const response = await request(`/sessions/${encodeURIComponent(id)}/replay`, { method: "POST", body: JSON.stringify(body), timeoutMs: 30_000 });
  if (!response.ok) throw new BackendError(await refusalMessage(response), response.status);
  return parseAs(Session, response, "POST /sessions/:id/replay");
}
```

- [ ] **Step 2: Server action**

`frontend/app/actions/sessions.ts` (import `replaySession`):

```ts
export interface ReplayState {
  error: string | null;
}

/** Starts a replay and opens it; a refusal comes back to the form instead of leaving the page. */
export async function replaySessionAction(_prev: ReplayState, formData: FormData): Promise<ReplayState> {
  const id = formData.get("id");
  const speed = Number(formData.get("speed"));
  const raw = formData.get("config");
  if (typeof id !== "string" || typeof raw !== "string" || !Number.isFinite(speed)) return { error: "Incomplete form" };
  let config: unknown;
  try {
    config = raw.trim() === "" ? {} : JSON.parse(raw);
  } catch {
    return { error: "Config is not valid JSON" };
  }
  if (typeof config !== "object" || config === null || Array.isArray(config)) return { error: "Config must be a JSON object" };
  let replay: string;
  try {
    replay = (await replaySession(id, { config: config as Record<string, unknown>, speed })).id;
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Could not start the replay" };
  }
  redirect(`/session/${replay}`);
}
```

The form sends the **whole** edited config as overrides. The box is pre-filled with the original's config, so a key the user deletes from the box must fall back to its default: the form carries the pre-filled config as a hidden `original` field (JSON), and the action sets `null` for each of its keys missing from the edited config, just before `replaySession`:

```ts
  const original = JSON.parse(String(formData.get("original") ?? "{}")) as Record<string, unknown>;
  const overrides: Record<string, unknown> = { ...(config as Record<string, unknown>) };
  for (const key of Object.keys(original)) if (!(key in overrides)) overrides[key] = null;
```

and pass `overrides` as `config`.

- [ ] **Step 3: Known settings**

Create `frontend/lib/replay-settings.ts`:

```ts
/**
 * Settings worth changing on a replay, with their defaults. Diarization defaults live in speech/src/speech/events.py
 * (SessionConfig); claim and naming defaults in backend/src/contracts.ts (ExtractConfig, NameConfig).
 */
export const REPLAY_SETTINGS: { group: string; items: [key: string, fallback: string][] }[] = [
  { group: "speakers", items: [["match_threshold", "0.6"], ["merge_threshold", "0.75"], ["min_speech_s", "1.5"], ["diar_window_s", "60"], ["diar_step_s", "10"], ["merge_every_s", "120"]] },
  { group: "claims", items: [["extract_model", "sonnet"], ["extract_prompt", "v2"], ["extract_interval_s", "30"], ["extract_max_s", "120"], ["context_tail_s", "60"]] },
  { group: "names", items: [["name_model", "sonnet"], ["name_prompt", "v1"], ["name_interval_s", "60"], ["name_window_s", "180"], ["name_floor", "0.7"]] },
];

export const REPLAY_SPEEDS = [
  { value: 0, label: "max" },
  { value: 4, label: "4×" },
  { value: 1, label: "1×" },
] as const;
```

- [ ] **Step 4: The session bar**

Create `frontend/components/session/session-bar.tsx` (client component). Props:

```ts
interface Props {
  session: Session;                       // the live state's session, so the Replay button appears when it stops
  original: { id: string; title: string; config: Record<string, unknown> } | null;
}
```

Render one thin row (`bg-panel px-4 py-1 text-sm`, always rendered so the grid rows stay fixed):
- If `original`: `Replay of <Link href=/session/{original.id}>{original.title}</Link>` · the `configDiff(original.config, session.config)` as `key a → b` (via `formatSetting`, `text-ink-dim`, "same settings" when empty) · `<Link href=/compare?a={original.id}&b={session.id}>Compare</Link>`.
- Otherwise `<Link href="/">← sessions</Link>`.
- At the right (`ml-auto`), when `session.status` is `stopped` or `degraded`: a `<details>` with `<summary>Replay</summary>`, whose body (absolutely positioned panel under the bar, `z-10`, `bg-panel border border-line p-3`, `w-[min(32rem,calc(100vw-2rem))]`, right-aligned) holds a form using `useActionState(replaySessionAction, { error: null })`:
  - hidden `id` = `session.id`;
  - speed radio group from `REPLAY_SPEEDS`, default `0`;
  - `<textarea name="config" rows={8} className="font-mono ...">` default value `JSON.stringify(session.config minus "speed", null, 2)`;
  - the `REPLAY_SETTINGS` list as a small two-column `key default` grid under the textarea, grouped;
  - a submit button `Start replay` (disabled while pending, text `Starting…`);
  - hidden `original` = the same pre-filled JSON (the config minus `speed`), for the action's null-filling;
  - `state.error` in `text-bad` under the textarea.

- [ ] **Step 5: Wire it in**

`frontend/components/session/session-view.tsx`: props gain `original: Props["original"]` (import the type or redeclare it); render `<SessionBar session={state.session} original={original} />` as the first child of `<main>`; change the grid rows to `grid-rows-[auto_auto_auto_auto_auto]` and `lg:grid-rows-[auto_minmax(0,1fr)_auto]`.

`frontend/app/session/[id]/page.tsx`:

```tsx
  const snapshot = await getSnapshot(id);
  if (!snapshot) notFound();
  const replayOf = snapshot.session.replay_of;
  const originalSnapshot = replayOf ? await getSnapshot(replayOf) : null;
  const titles = originalSnapshot ? await videoTitles([originalSnapshot.session.video_id]) : {};
  const original = originalSnapshot
    ? {
        id: originalSnapshot.session.id,
        title: titles[originalSnapshot.session.video_id ?? ""]?.title ?? originalSnapshot.session.video_id ?? originalSnapshot.session.id,
        config: originalSnapshot.session.config,
      }
    : null;
  return <SessionView snapshot={snapshot} original={original} error={...unchanged} />;
```

Import `videoTitles` from `@/lib/video-title` (check its export name and return shape; it maps video id → `{ title, author }`).

`frontend/app/page.tsx`: after the session link text, `{s.replay_of && <span className="ml-2 rounded border border-line px-1 text-xs text-ink-dim">replay</span>}`.

- [ ] **Step 6: Check**

Run: `cd frontend && pnpm test && pnpm type-check && pnpm lint && pnpm build`
Expected: all green.

- [ ] **Step 7: Commit**

```bash
git add frontend && git commit -m "feat(frontend): replay panel on a stopped session, replay banner with the changed settings, replay tag on the home list"
```

---

### Task 6: The compare page

**Files:**
- Create: `frontend/app/compare/page.tsx`
- Create: `frontend/components/compare/compare-view.tsx`
- Create: `frontend/components/compare/speaker-strip.tsx`

**Interfaces:**
- Consumes: `getSnapshot`, `videoTitles`, `matchClaims`, `pairT0`, `configDiff`, `formatSetting`, `speakerRuns`, `sameAudio` (Task 4), `speakerLabeller`, `speakerResolver`, `speakerColor`, `formatT`, `AuditDrawer`, `Nav`.

- [ ] **Step 1: Server page**

`frontend/app/compare/page.tsx`:

```tsx
import Link from "next/link";

import { CompareView } from "@/components/compare/compare-view";
import { Nav } from "@/components/nav";
import { getSnapshot } from "@/lib/api-client";
import { videoTitles } from "@/lib/video-title";

export const dynamic = "force-dynamic";

export default async function ComparePage({ searchParams }: PageProps<"/compare">) {
  const { a, b } = await searchParams;
  const [left, right] = typeof a === "string" && typeof b === "string" ? await Promise.all([getSnapshot(a), getSnapshot(b)]) : [null, null];
  if (!left || !right) {
    return (
      <>
        <Nav current="sessions" />
        <main className="mx-auto max-w-3xl p-6 text-ink-dim">
          Pick two sessions to compare. <Link href="/" className="text-accent">Sessions</Link>
        </main>
      </>
    );
  }
  const titles = await videoTitles([left.session.video_id, right.session.video_id]);
  const titleOf = (s: typeof left.session) => titles[s.video_id ?? ""]?.title ?? s.video_id ?? s.source_file ?? s.id;
  return (
    <>
      <Nav current="sessions" />
      <CompareView a={left} b={right} titles={{ a: titleOf(left.session), b: titleOf(right.session) }} />
    </>
  );
}
```

- [ ] **Step 2: Speaker strip**

`frontend/components/compare/speaker-strip.tsx`: props `{ label: string; runs: SpeakerRun[]; durationS: number; labelOf: (id: string | null) => SpeakerLabel }`. Renders:
- a label line (`A`/`B` + title);
- a `relative h-5 w-full rounded bg-panel overflow-hidden` bar; each run an absolutely positioned `div` with `left: t0/duration %`, `width: max((t1-t0)/duration %, 0.15%)`, `background: speakerColor(run.speaker)`, `title` = `formatT(t0)–formatT(t1) · name or id`;
- a legend: unique speakers of the runs in first-seen order, a colour swatch and `name ?? id`.

And export a `TimeAxis({ durationS })` rendering ticks every 5 min (every 1 min when `durationS < 600`) as `formatT` labels positioned by percent.

- [ ] **Step 3: Compare view**

`frontend/components/compare/compare-view.tsx` (`"use client"`), props `{ a: Snapshot; b: Snapshot; titles: { a: string; b: string } }`:

1. **Warning**: if `!sameAudio(a.session, b.session)`, a `text-bad` line "These sessions are not replays of the same audio; stream times may not line up."
2. **Header**: a two-column grid (stacking under `sm`) with, for each side: `A`/`B`, title linking to `/session/{id}`, created time (`toLocaleString`), status, `models` values joined, `$cost_usd.toFixed(2)`, speakers `speakers.filter(s => s.merged_into === null).length`, named (of those, `name !== null`), claims (`status === "ok"`). Below: "settings" — `configDiff(a.session.config, b.session.config)` rows `key: formatSetting(a) → formatSetting(b)`, or "same settings".
3. **Strips**: `durationS = max(last segment t1 of a, of b, 1)`; `SpeakerStrip` for A and B with `speakerRuns(snapshot.segments, speakerResolver(snapshot.speakers))` and `speakerLabeller(snapshot.speakers)`; `TimeAxis` under them.
4. **Claims**: `pairs = matchClaims(okA, okB)` (ok = `status === "ok"`), memoised. A filter row of four buttons `all | matched | only A | only B` with counts; state in `useState`. Rows grouped by minute (`Math.floor(pairT0(p) / 60)`, `null` last under "no time"), a minute heading `formatT(minute*60)`, then each pair as `grid gap-2 sm:grid-cols-2`: a cell per side, empty cell rendered as a faint dash; a cell shows `formatT(t0)`, the speaker label (`speakerLabeller` of that side, `name ?? id`), the claim text, and a tag (`matched` / `only A` / `only B`). A cell is a `<button>` that sets `target = { side, callId: claim.call_id, claimId: claim.id }`.
5. **Drawer**: `<AuditDrawer target={target && { callId: target.callId, claimId: target.claimId }} speakers={(target?.side === "b" ? b : a).speakers} onClose={() => setTarget(null)} />`.

Wrap in `<main className="mx-auto max-w-6xl space-y-6 p-4">`. No horizontal scroll at 390 px: long claim text wraps (`break-words`), the strips are percent-width.

- [ ] **Step 4: Check**

Run: `cd frontend && pnpm test && pnpm type-check && pnpm lint && pnpm build`
Expected: all green.

- [ ] **Step 5: Look at it locally**

With the local backend and database (see memory `local-env-quirks`: Postgres on 5435, backend `PORT=8093`, a frontend copy on 3001 when the dev servers on 8092/3000 are running), open `/compare?a=<id>&b=<id>` for two local sessions of the same video (the phase 3 and 4 walk sessions), at desktop width and at 390 px, with the gstack playwright-core script. Expect: header, two strips, claim rows, drawer opens. There are no local replays (speech is on the box); `sameAudio` will warn, which is correct for those two.

- [ ] **Step 6: Commit**

```bash
git add frontend && git commit -m "feat(frontend): compare page: settings diff, speaker strips and claims matched by minute"
```

---

### Task 7: Phase note and progress

**Files:**
- Create: `docs/phases/phase-05-replay.md`
- Modify: `docs/PROGRESS.md`

- [ ] **Step 1: Phase note**

`docs/phases/phase-05-replay.md`, in the style of `docs/phases/phase-05b-claims-explorer.md`: Spec and Plan lines; Scope (a paragraph: replay source in speech, stream-time loops, replay route, explorer excludes replays, replay panel and banner, compare page; the fixture and smoke script dropped by decision on 2026-09-29, QA manual on the live site); Exit checklist:

```markdown
- [ ] `pytest` in `speech/`; `pnpm test` and `pnpm type-check` in `backend/`; `pnpm test`, `pnpm type-check`, `pnpm lint`, `pnpm build` in `frontend/`.
- [ ] Live: a stopped session replays at `max` with `match_threshold` changed, runs to the end, and its claims keep arriving after it stops.
- [ ] Live: the replay's banner shows the changed setting and links to the compare page.
- [ ] Live: the compare page shows both speaker strips and matched / only A / only B claims; a claim opens the drawer.
- [ ] Live: a replay with no change produces roughly the claims of its original.
- [ ] Live: `/claims` counts are unchanged after a replay.
- [ ] Live: no Replay button on a live session; the API answers 409 there.
- [ ] `docs/PROGRESS.md` updated; the branch merged to `main` with `--no-ff`.
```

Tick the first line with the counts after running the suites; leave the live lines for the user's QA. Add an `## Observed` section with what Task 6 Step 5 showed.

- [ ] **Step 2: PROGRESS.md**

- Phase 5 line: `5. Replay and deploy: file input, replay, compare page, compose on the box. Done 2026-09-29 (live QA pending).` and drop the sentence about what is left and `sessions.replay_of` being unread.
- "Current phase" line: `Phases 1 to 5 and 5b are done (docs/phases/); no phase is current.`
- Under Deferred add: `A fast replay runs its claim and naming calls behind the audio, while diarization has already relabelled later lines; a run can see a speaker label a live run would only have got later. Minor for comparisons; note it when a replay's speakers disagree with its claims.`

- [ ] **Step 3: Commit**

```bash
git add docs && git commit -m "docs: phase 5 replay and compare note and progress"
```
