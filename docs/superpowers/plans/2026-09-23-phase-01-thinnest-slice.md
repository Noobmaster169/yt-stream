# Phase 1: Thinnest Slice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Paste a live YouTube URL into the dashboard and watch its transcript scroll under the video, produced by our own ASR on the GPU box, persisted in Postgres, and delivered to the browser over SSE.

**Architecture:** Three packages. `speech/` (Python) pulls the stream's audio with yt-dlp and ffmpeg, cuts it into chunks at silence, transcribes each chunk with faster-whisper on CUDA, and pushes typed JSON events over one WebSocket. `backend/` (TypeScript, Express, Postgres) opens that socket per session, stores every event and segment, and fans live events out to browsers over SSE with a replayable per-session ring. `frontend/` (Next.js 16) renders the YouTube embed, the transcript and a status bar, and proxies the SSE stream so the backend secret never reaches the browser. No diarization, no LLM in this phase: those are phases 2 and 3.

**Tech Stack:** Python 3.11+ (pydantic 2, FastAPI, uvicorn, numpy, faster-whisper 1.2, yt-dlp, ffmpeg binary, pytest); TypeScript strict (Express 5, pg, zod 4, ws, pino, vitest 5, supertest, tsx); Next.js 16 (React 19, Tailwind 4, SWR, zod 4); Postgres 17 via docker compose.

**Spec:** `docs/superpowers/specs/2026-09-23-live-stream-ingestor-design.md` (sections 3, 4 without diarization, 5 without agents, 6 transcript and status bar only, 7, 9 item 1).

## Global Constraints

- Every wire format (speech events, REST bodies, SSE payloads) is JSON with **snake_case** keys. TypeScript identifiers are camelCase; repositories map columns to the contract shape and nowhere else.
- Zod (TS) or pydantic (Python) at every boundary: HTTP bodies, socket messages, SSE payloads, env. Derive types from schemas.
- No `any`. `unknown` at boundaries, narrowed with zod. Named exports; default exports only for Next.js pages and route handlers.
- Files kebab-case, under 200 lines. Functions over classes; classes only for stateful clients.
- Config only from `backend/src/config.ts`; no `process.env` anywhere else in the backend. In the frontend only `lib/api/transport.ts` reads env.
- Errors: `RetryableError`, `TerminalError`, `UpstreamError` from `backend/src/lib/errors.ts`. Never `catch {}`.
- Comments say why, never what. No emoji, no em dashes, in code, logs, docs or UI copy.
- **Never** delete, truncate, drop or overwrite rows in any database. Migrations are forward-only SQL, expand only. Tests isolate by unique ids and rolled-back transactions, never by clearing tables. The test database is `yt_stream_test` and the global setup refuses any other name.
- Ports: backend 8092, speech 8100, Postgres 5434 (local compose), everything on loopback.
- Git: conventional commit prefixes (`feat`, `fix`, `test`, `docs`, `chore`). Plain messages, **no attribution trailers of any kind**. Small commits that build and pass tests. Never commit `.env`.
- Speech service runs, in this phase, inside the existing `diarize` conda env on the Monash box (Python 3.11, torch 2.8 cu128, faster-whisper 1.2.1, yt-dlp 2026.08.19, ffmpeg on PATH). Reach the box with `../vps/monash.sh`. Local unit tests need no GPU and no models.
- Frontend: before writing any Next.js code, read the relevant guide under `frontend/node_modules/next/dist/docs/` (route handlers, server actions, `params` as a Promise). This Next.js version differs from training data.

## Review Focus

1. **The HLS manifest expires or ffmpeg exits mid-session.** A person expects the transcript to resume on its own with the clock still monotonic. Pinned in Task 4 (`test_hls_source_reconnects_and_keeps_going`).
2. **A chunk that is entirely silence (an ad break, a dead mic).** A person expects no hallucinated text. Pinned in Task 3 (`test_all_silent_chunk_is_dropped`) and Task 5 (`test_to_segment_returns_none_for_no_words`).
3. **The browser tab sleeps and reconnects after the ring has moved on.** A person expects the transcript to refill from a snapshot, not to show a gap silently. Pinned in Task 11 (`since returns null when seq is older than the ring`) and Task 13 (the stale `Last-Event-ID` step of `a session lives`, which must answer a snapshot first).
4. **The speech service disconnects while the session is live.** A person expects the status bar to go red and what was stored to stay readable. Pinned in Task 12 (`marks the session degraded when speech closes unexpectedly`).
5. **A URL that is not a YouTube watch URL, or a session id that does not exist.** A person expects a 400 or 404 naming the problem, not a 500. Pinned in Task 9 (`videoIdFromUrl` table) and Task 13 (`POST /sessions rejects a body with neither url nor file`, `GET /sessions/:id answers 404 for an unknown id`).

## File Structure

```
yt-stream/
  README.md                          how to run the three packages in development
  docs/PROGRESS.md                   which phase is current, what is left, deferred items
  docs/phases/phase-01-thinnest-slice.md   this phase's exit checklist
  speech/
    pyproject.toml                   package, deps, pytest config
    README.md                        run on the box, tunnel, smoke test
    src/speech/__init__.py
    src/speech/events.py             pydantic models: StartMessage, SessionConfig, every event
    src/speech/clock.py              StreamClock: samples in, stream seconds out
    src/speech/chunker.py            Chunker: frames in, chunks cut at silence out
    src/speech/source.py             Source protocol, HlsSource, FileSource, ffmpeg and yt-dlp wrappers
    src/speech/asr.py                Transcriber protocol, WhisperTranscriber, FakeTranscriber, to_segment
    src/speech/recorder.py           audio.raw and events.jsonl per session
    src/speech/session.py            run_session: the generator that ties the above together
    src/speech/server.py             FastAPI: GET /healthz, WS /sessions
    tests/test_events.py tests/test_clock.py tests/test_chunker.py tests/test_source.py
    tests/test_asr.py tests/test_session.py tests/test_server.py
    tests/fixtures/tone-3s.wav       generated by tests/make_fixture.py, not a real recording
  backend/
    package.json tsconfig.json vitest.config.ts compose.local.yaml .env.example
    db/migrate.mjs db/migrations/001_sessions.sql
    src/config.ts src/db.ts src/auth.ts src/app.ts src/index.ts src/contracts.ts
    src/lib/errors.ts src/lib/logger.ts src/lib/youtube-id.ts
    src/repositories/sessions.ts src/repositories/segments.ts src/repositories/events.ts
    src/realtime/ring.ts src/realtime/hub.ts
    src/ingest/speech-client.ts src/ingest/session-runner.ts src/ingest/__fakes__/fake-speech.ts
    src/routes/sessions.routes.ts src/routes/events.routes.ts
    test/global-setup.ts test/db.ts and one test file per module above
  frontend/
    package.json next.config.ts .env.example
    app/layout.tsx app/globals.css app/page.tsx
    app/actions/sessions.ts
    app/session/[id]/page.tsx
    app/api/sessions/[id]/events/route.ts
    lib/api/transport.ts lib/api/schemas.ts lib/api/sessions.ts lib/api-client.ts
    lib/session-state.ts lib/format.ts
    components/session/session-view.tsx video-embed.tsx transcript.tsx status-bar.tsx use-session-stream.ts
    lib/session-state.test.ts lib/format.test.ts lib/api/sessions.test.ts
```

---

### Task 1: Repository scaffolding and phase docs

**Files:**
- Create: `README.md`, `docs/PROGRESS.md`, `docs/phases/phase-01-thinnest-slice.md`
- Modify: `.gitignore`

**Interfaces:**
- Produces: the phase exit checklist every later task ticks.

- [ ] **Step 1: Write the root README**

````markdown
# yt-stream

A live YouTube stream ingestor: the video beside a transcript, speakers and claims,
every one of them auditable. Design: `docs/superpowers/specs/2026-09-23-live-stream-ingestor-design.md`.

Three packages, run from inside each. Never run commands at the root.

| Package | What | Port |
| --- | --- | --- |
| `speech/` | Python. Audio in, transcript events out. Needs the GPU box. | 8100 |
| `backend/` | TypeScript. Sessions, storage, SSE. | 8092 |
| `frontend/` | Next.js. The dashboard. | 3000 |

## Development

```bash
# speech, on the Monash box (../vps/monash.sh), inside the diarize conda env
cd ~/yt-stream/speech && pip install -e ".[dev]" && python -m speech.server
# on your machine, a tunnel so the backend reaches it as localhost:8100
../vps/monash.sh -N -L 8100:127.0.0.1:8100

# backend
cd backend && docker compose -f compose.local.yaml up -d && pnpm install && pnpm db:migrate && pnpm dev

# frontend
cd frontend && pnpm install && pnpm dev
```

Tests: `pytest` in `speech/`, `pnpm test` in `backend/` (needs the compose Postgres), `pnpm test` in `frontend/`.

Progress and the current phase: `docs/PROGRESS.md`.
````

- [ ] **Step 2: Write PROGRESS.md and the phase file**

`docs/PROGRESS.md`:

```markdown
# Progress

Current phase: **1, thinnest slice** (`docs/phases/phase-01-thinnest-slice.md`).

## Phases

1. Thinnest slice: ASR only, transcript under the video. In progress.
2. Speakers: windowed diarization, registry, turns, speakers panel. Not started.
3. Claims: extraction, evidence check, claims feed, audit drawer. Not started.
4. Names and polish: naming, merges, topics, delay slider, status bar. Not started.
5. Replay and deploy: file input, compare page, compose on the box. Not started.

## Deferred

(Nothing yet. Anything found outside the current phase's scope is written here, not built.)
```

`docs/phases/phase-01-thinnest-slice.md`:

```markdown
# Phase 1: thinnest slice

Plan: `docs/superpowers/plans/2026-09-23-phase-01-thinnest-slice.md`.

## Scope

Speech does ASR only; backend stores segments and events; the page shows the transcript
under the embed. Proves ingest, the clock, the socket, SSE, the schema runner.

## Exit checklist

- [ ] `pytest` green in `speech/`, no GPU needed.
- [ ] `pnpm test` and `pnpm type-check` green in `backend/` and `frontend/`.
- [ ] Speech runs on the box in the `diarize` env; `GET /healthz` answers.
- [ ] A session started from the dashboard against the Bloomberg live URL shows
      transcript lines within 60 s, and lines keep arriving for 10 minutes.
- [ ] Killing the speech process turns the status bar red and the stored transcript stays readable.
- [ ] Reloading the page refills the transcript from the snapshot and resumes live.
- [ ] `data/<session_id>/audio.raw` and `events.jsonl` exist on the box for that session.
- [ ] `docs/PROGRESS.md` updated, everything committed on `main`.
```

- [ ] **Step 3: Extend .gitignore**

Append to `.gitignore`:

```
speech/data/
speech/.venv/
speech/*.egg-info/
speech/.pytest_cache/
backend/.env
frontend/.env.local
```

- [ ] **Step 4: Commit**

```bash
git add README.md docs .gitignore
git commit -m "docs: phase 1 scope, progress tracking and root readme"
```

---

### Task 2: Speech package and event models

**Files:**
- Create: `speech/pyproject.toml`, `speech/src/speech/__init__.py`, `speech/src/speech/events.py`, `speech/tests/test_events.py`

**Interfaces:**
- Produces: `StartMessage`, `SessionConfig`, `Word`, `SessionStarted`, `AsrSegment`, `Health`, `SessionEnded`, `Event` (union), `parse_event(text) -> Event`. Every later speech task imports these names.

- [ ] **Step 1: Write pyproject.toml**

```toml
[project]
name = "speech"
version = "0.1.0"
description = "Live audio in, transcript events out"
requires-python = ">=3.11"
dependencies = [
  "pydantic>=2.7",
  "numpy>=1.26",
  "fastapi>=0.115",
  "uvicorn[standard]>=0.30",
  "websockets>=12",
  "faster-whisper>=1.2.1",
  "yt-dlp>=2026.8.19",
]

[project.optional-dependencies]
dev = ["pytest>=8.3", "httpx>=0.27"]

[build-system]
requires = ["setuptools>=68"]
build-backend = "setuptools.build_meta"

[tool.setuptools.packages.find]
where = ["src"]

[tool.pytest.ini_options]
testpaths = ["tests"]
```

Note for the implementer: on a machine without CUDA, `pip install -e ".[dev]"` still works; faster-whisper only needs the GPU when a model is loaded, and no unit test loads one. On the box, run the install inside `conda activate diarize` so the already-installed torch and faster-whisper are reused.

- [ ] **Step 2: Write the failing test**

`speech/tests/test_events.py`:

```python
import pytest
from pydantic import ValidationError

from speech.events import AsrSegment, Health, SessionConfig, SessionEnded, StartMessage, Word, parse_event


def test_start_message_needs_exactly_one_source():
    StartMessage(session_id="s1", url="https://youtube.com/watch?v=abc")
    StartMessage(session_id="s1", file="/tmp/a.wav")
    with pytest.raises(ValidationError):
        StartMessage(session_id="s1")
    with pytest.raises(ValidationError):
        StartMessage(session_id="s1", url="u", file="f")


def test_start_message_defaults_config():
    start = StartMessage(session_id="s1", url="u")
    assert start.config == SessionConfig()
    assert start.config.chunk_min_s == 5.0
    assert start.config.chunk_max_s == 15.0
    assert start.config.model == "large-v3"
    assert start.speed == 1.0


def test_parse_event_round_trips_every_type():
    events = [
        AsrSegment(t0=1.0, t1=2.5, text="hello there", words=[Word(w="hello", t0=1.0, t1=1.4, p=0.9), Word(w="there", t0=1.5, t1=2.5, p=0.8)]),
        Health(t=10.0, lag_s=3.2, gpu_ms_asr=800.0, buffer_s=2.0),
        SessionEnded(reason="source_ended"),
    ]
    for event in events:
        assert parse_event(event.model_dump_json()) == event


def test_parse_event_rejects_unknown_type():
    with pytest.raises(ValidationError):
        parse_event('{"type": "nope"}')
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `cd speech && pip install -e ".[dev]" && pytest tests/test_events.py -q`
Expected: FAIL with `ModuleNotFoundError: No module named 'speech.events'`

- [ ] **Step 4: Write events.py**

`speech/src/speech/__init__.py` is empty. `speech/src/speech/events.py`:

```python
"""Every message that crosses the socket, in both directions. The backend mirrors these in zod."""

from typing import Annotated, Literal, Union

from pydantic import BaseModel, Field, TypeAdapter, model_validator


class SessionConfig(BaseModel):
    chunk_min_s: float = 5.0
    chunk_max_s: float = 15.0
    silence_s: float = 0.5
    model: str = "large-v3"
    language: str = "en"


class StartMessage(BaseModel):
    """The backend's first and only message: what to ingest and how."""

    session_id: str
    url: str | None = None
    file: str | None = None
    speed: float = 1.0
    config: SessionConfig = SessionConfig()

    @model_validator(mode="after")
    def exactly_one_source(self) -> "StartMessage":
        if (self.url is None) == (self.file is None):
            raise ValueError("exactly one of url or file")
        return self


class Word(BaseModel):
    w: str
    t0: float
    t1: float
    p: float


class SessionStarted(BaseModel):
    type: Literal["session.started"] = "session.started"
    session_id: str
    started_at: str
    source: dict[str, str]
    models: dict[str, str]
    config: SessionConfig


class AsrSegment(BaseModel):
    type: Literal["asr.segment"] = "asr.segment"
    t0: float
    t1: float
    text: str
    words: list[Word]


class Health(BaseModel):
    type: Literal["health"] = "health"
    t: float
    lag_s: float
    gpu_ms_asr: float
    buffer_s: float


class SessionEnded(BaseModel):
    type: Literal["session.ended"] = "session.ended"
    reason: Literal["stopped", "source_ended", "error"]
    message: str = ""


Event = Annotated[Union[SessionStarted, AsrSegment, Health, SessionEnded], Field(discriminator="type")]

_event_adapter: TypeAdapter[Event] = TypeAdapter(Event)


def parse_event(text: str) -> Event:
    return _event_adapter.validate_json(text)
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `cd speech && pytest tests/test_events.py -q`
Expected: 4 passed

- [ ] **Step 6: Commit**

```bash
git add speech/pyproject.toml speech/src/speech/__init__.py speech/src/speech/events.py speech/tests/test_events.py
git commit -m "feat(speech): package and event models"
```

---

### Task 3: Stream clock and chunker

**Files:**
- Create: `speech/src/speech/clock.py`, `speech/src/speech/chunker.py`, `speech/tests/test_clock.py`, `speech/tests/test_chunker.py`

**Interfaces:**
- Produces: `SAMPLE_RATE = 16000`, `FRAME_SAMPLES = 8000`, `StreamClock().advance(n) -> (t0, t1)`, `StreamClock().t`, `Chunk(audio, t0, t1)`, `Chunker(min_s, max_s, silence_s, is_silent=rms_silent).push(frame, t0) -> Chunk | None`, `.flush() -> Chunk | None`, `.buffered_s`, `rms_silent(frame, threshold=0.01) -> bool`. Frames are float32 numpy arrays in [-1, 1].

- [ ] **Step 1: Write the failing clock test**

`speech/tests/test_clock.py`:

```python
from speech.clock import SAMPLE_RATE, StreamClock


def test_clock_counts_samples_into_seconds():
    clock = StreamClock()
    assert clock.t == 0.0
    assert clock.advance(SAMPLE_RATE) == (0.0, 1.0)
    assert clock.advance(SAMPLE_RATE // 2) == (1.0, 1.5)
    assert clock.t == 1.5


def test_clock_is_monotonic_across_many_frames():
    clock = StreamClock()
    last = 0.0
    for _ in range(10_000):
        t0, t1 = clock.advance(8000)
        assert t0 == last and t1 > t0
        last = t1
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd speech && pytest tests/test_clock.py -q`
Expected: FAIL, `No module named 'speech.clock'`

- [ ] **Step 3: Write clock.py**

```python
"""The one clock. Stream seconds are decoded samples divided by the rate, nothing else."""

SAMPLE_RATE = 16000
FRAME_SAMPLES = 8000


class StreamClock:
    def __init__(self, sample_rate: int = SAMPLE_RATE) -> None:
        self.sample_rate = sample_rate
        self.samples = 0

    @property
    def t(self) -> float:
        return self.samples / self.sample_rate

    def advance(self, n_samples: int) -> tuple[float, float]:
        t0 = self.t
        self.samples += n_samples
        return t0, self.t
```

- [ ] **Step 4: Run the clock test**

Run: `cd speech && pytest tests/test_clock.py -q`
Expected: 2 passed

- [ ] **Step 5: Write the failing chunker test**

`speech/tests/test_chunker.py`:

```python
import numpy as np

from speech.chunker import Chunker, rms_silent

FRAME_S = 0.5
SR = 16000


def loud() -> np.ndarray:
    return np.full(int(SR * FRAME_S), 0.3, dtype=np.float32)


def quiet() -> np.ndarray:
    return np.zeros(int(SR * FRAME_S), dtype=np.float32)


def push_all(chunker: Chunker, frames: list[np.ndarray]):
    out = []
    t = 0.0
    for frame in frames:
        chunk = chunker.push(frame, t)
        if chunk is not None:
            out.append(chunk)
        t += FRAME_S
    return out


def test_rms_silent_threshold():
    assert rms_silent(quiet())
    assert not rms_silent(loud())


def test_cuts_at_first_silence_after_min():
    chunker = Chunker(min_s=5.0, max_s=15.0, silence_s=0.5)
    frames = [loud()] * 10 + [quiet()] + [loud()] * 4  # 5 s loud, 0.5 s quiet, 2 s loud
    chunks = push_all(chunker, frames)
    assert len(chunks) == 1
    assert (chunks[0].t0, chunks[0].t1) == (0.0, 5.5)
    assert len(chunks[0].audio) == int(SR * 5.5)


def test_silence_before_min_does_not_cut():
    chunker = Chunker(min_s=5.0, max_s=15.0, silence_s=0.5)
    frames = [loud()] * 4 + [quiet()] + [loud()] * 4  # quiet at 2 s, total 4.5 s
    assert push_all(chunker, frames) == []


def test_hard_cut_at_max():
    chunker = Chunker(min_s=5.0, max_s=15.0, silence_s=0.5)
    chunks = push_all(chunker, [loud()] * 31)
    assert len(chunks) == 1
    assert (chunks[0].t0, chunks[0].t1) == (0.0, 15.0)
    assert chunker.buffered_s == 0.5


def test_all_silent_chunk_is_dropped():
    chunker = Chunker(min_s=5.0, max_s=15.0, silence_s=0.5)
    chunks = push_all(chunker, [quiet()] * 30)
    assert chunks == []
    assert chunker.buffered_s == 0.0


def test_flush_returns_the_tail():
    chunker = Chunker(min_s=5.0, max_s=15.0, silence_s=0.5)
    push_all(chunker, [loud()] * 3)
    tail = chunker.flush()
    assert tail is not None and (tail.t0, tail.t1) == (0.0, 1.5)
    assert chunker.flush() is None


def test_next_chunk_starts_where_the_last_ended():
    chunker = Chunker(min_s=5.0, max_s=15.0, silence_s=0.5)
    chunks = push_all(chunker, ([loud()] * 10 + [quiet()]) * 2)
    assert [(c.t0, c.t1) for c in chunks] == [(0.0, 5.5), (5.5, 11.0)]
```

- [ ] **Step 6: Run it to verify it fails**

Run: `cd speech && pytest tests/test_chunker.py -q`
Expected: FAIL, `No module named 'speech.chunker'`

- [ ] **Step 7: Write chunker.py**

```python
"""Cuts the audio stream into chunks Whisper can take: at silence once long enough, by force at the maximum."""

from dataclasses import dataclass
from math import ceil
from typing import Callable

import numpy as np

from speech.clock import SAMPLE_RATE


def rms_silent(frame: np.ndarray, threshold: float = 0.01) -> bool:
    return float(np.sqrt(np.mean(np.square(frame)))) < threshold


@dataclass
class Chunk:
    audio: np.ndarray
    t0: float
    t1: float


class Chunker:
    def __init__(
        self,
        min_s: float,
        max_s: float,
        silence_s: float,
        sample_rate: int = SAMPLE_RATE,
        is_silent: Callable[[np.ndarray], bool] = rms_silent,
    ) -> None:
        self.min_s = min_s
        self.max_s = max_s
        self.silence_s = silence_s
        self.sample_rate = sample_rate
        self.is_silent = is_silent
        self._frames: list[np.ndarray] = []
        self._silent: list[bool] = []
        self._t0: float | None = None

    @property
    def buffered_s(self) -> float:
        return sum(len(f) for f in self._frames) / self.sample_rate

    def push(self, frame: np.ndarray, t0: float) -> Chunk | None:
        if self._t0 is None:
            self._t0 = t0
        self._frames.append(frame)
        self._silent.append(self.is_silent(frame))
        duration = self.buffered_s
        if duration >= self.max_s:
            return self._emit()
        frame_s = len(frame) / self.sample_rate
        trailing = ceil(self.silence_s / frame_s)
        if duration >= self.min_s and len(self._silent) >= trailing and all(self._silent[-trailing:]):
            return self._emit()
        return None

    def flush(self) -> Chunk | None:
        if not self._frames:
            return None
        return self._emit()

    def _emit(self) -> Chunk | None:
        assert self._t0 is not None
        audio = np.concatenate(self._frames)
        t0 = self._t0
        t1 = t0 + len(audio) / self.sample_rate
        all_silent = all(self._silent)
        self._frames, self._silent, self._t0 = [], [], None
        # Whisper given pure silence invents text; there is nothing here to transcribe.
        if all_silent:
            return None
        return Chunk(audio=audio, t0=t0, t1=t1)
```

- [ ] **Step 8: Run the chunker test**

Run: `cd speech && pytest tests/test_chunker.py -q`
Expected: 7 passed

- [ ] **Step 9: Commit**

```bash
git add speech/src/speech/clock.py speech/src/speech/chunker.py speech/tests/test_clock.py speech/tests/test_chunker.py
git commit -m "feat(speech): stream clock and silence chunker"
```

---

### Task 4: Audio sources: file and live HLS

**Files:**
- Create: `speech/src/speech/source.py`, `speech/tests/test_source.py`

**Interfaces:**
- Consumes: `FRAME_SAMPLES`, `SAMPLE_RATE` from `speech.clock`.
- Produces: `FRAME_BYTES`, `Source` protocol (`frames() -> Iterator[bytes]`, `stop() -> None`, `describe() -> dict[str, str]`), `SourceError`, `read_frames(stream) -> Iterator[bytes]`, `resolve_hls(url) -> str`, `ffmpeg_pcm(input) -> subprocess.Popen`, `HlsSource(url, resolve=, spawn=, sleep=, max_failures=5)`, `FileSource(path, speed=1.0, spawn=, sleep=)`. Each yielded frame is exactly `FRAME_BYTES` of s16le.

- [ ] **Step 1: Write the failing test**

`speech/tests/test_source.py`:

```python
import io

import pytest

from speech.clock import FRAME_SAMPLES
from speech.source import FRAME_BYTES, FileSource, HlsSource, SourceError, read_frames


class FakeProc:
    def __init__(self, data: bytes) -> None:
        self.stdout = io.BytesIO(data)
        self.killed = False

    def wait(self, timeout=None):
        return 0

    def kill(self):
        self.killed = True


def test_read_frames_yields_whole_frames_and_drops_the_tail():
    data = b"\x01\x00" * (FRAME_SAMPLES * 2 + 10)
    frames = list(read_frames(io.BytesIO(data)))
    assert len(frames) == 2
    assert all(len(f) == FRAME_BYTES for f in frames)


def test_file_source_paces_by_speed():
    sleeps: list[float] = []
    proc = FakeProc(b"\x00" * FRAME_BYTES * 3)
    source = FileSource("x.wav", speed=2.0, spawn=lambda path: proc, sleep=sleeps.append)
    assert len(list(source.frames())) == 3
    assert sleeps == pytest.approx([0.25, 0.25, 0.25])


def test_file_source_speed_zero_never_sleeps():
    sleeps: list[float] = []
    proc = FakeProc(b"\x00" * FRAME_BYTES * 2)
    source = FileSource("x.wav", speed=0, spawn=lambda path: proc, sleep=sleeps.append)
    list(source.frames())
    assert sleeps == []


def test_hls_source_reconnects_and_keeps_going():
    procs = [FakeProc(b"\x00" * FRAME_BYTES * 2), FakeProc(b"\x00" * FRAME_BYTES * 3)]
    resolved: list[str] = []
    sleeps: list[float] = []

    def resolve(url: str) -> str:
        resolved.append(url)
        return f"manifest-{len(resolved)}"

    source = HlsSource("https://yt/live", resolve=resolve, spawn=lambda m: procs.pop(0), sleep=sleeps.append)
    frames = []
    for frame in source.frames():
        frames.append(frame)
        if len(frames) == 5:
            source.stop()
    assert len(frames) == 5
    assert resolved == ["https://yt/live", "https://yt/live"]


def test_hls_source_gives_up_after_consecutive_empty_connections():
    source = HlsSource("u", resolve=lambda u: "m", spawn=lambda m: FakeProc(b""), sleep=lambda s: None, max_failures=3)
    with pytest.raises(SourceError):
        list(source.frames())


def test_hls_source_describe_names_the_url():
    assert HlsSource("u").describe() == {"url": "u"}
    assert FileSource("f.wav").describe() == {"file": "f.wav"}
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd speech && pytest tests/test_source.py -q`
Expected: FAIL, `No module named 'speech.source'`

- [ ] **Step 3: Write source.py**

```python
"""Where audio comes from: a live HLS manifest resolved by yt-dlp, or a file. Both yield s16le frames."""

import subprocess
import time
from typing import BinaryIO, Callable, Iterator, Protocol

from speech.clock import FRAME_SAMPLES, SAMPLE_RATE

FRAME_BYTES = FRAME_SAMPLES * 2
FRAME_S = FRAME_SAMPLES / SAMPLE_RATE


class SourceError(Exception):
    pass


class Source(Protocol):
    def frames(self) -> Iterator[bytes]: ...
    def stop(self) -> None: ...
    def describe(self) -> dict[str, str]: ...


def read_frames(stream: BinaryIO) -> Iterator[bytes]:
    buffer = b""
    while True:
        data = stream.read(FRAME_BYTES - len(buffer))
        if not data:
            return
        buffer += data
        if len(buffer) == FRAME_BYTES:
            yield buffer
            buffer = b""


def resolve_hls(url: str) -> str:
    # --remote-components: yt-dlp's JS-challenge solver; without it YouTube hides some formats.
    result = subprocess.run(
        ["yt-dlp", "-g", "-f", "bestaudio/best", "--no-playlist", "--no-warnings", "--remote-components", "ejs:github", url],
        capture_output=True,
        text=True,
        timeout=60,
    )
    if result.returncode != 0:
        raise SourceError(f"yt-dlp failed: {result.stderr.strip()[-500:]}")
    lines = [line for line in result.stdout.splitlines() if line.strip()]
    if not lines:
        raise SourceError("yt-dlp resolved no stream URL")
    return lines[0]


def ffmpeg_pcm(input_url: str) -> subprocess.Popen:
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
        "-i", input_url, "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-acodec", "pcm_s16le", "-f", "s16le", "-",
    ]
    return subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)


def _end(proc) -> None:
    try:
        proc.kill()
    finally:
        proc.wait(timeout=5)


class HlsSource:
    """Reconnects on ffmpeg exit or manifest expiry; the caller's clock continues by sample count."""

    def __init__(
        self,
        url: str,
        resolve: Callable[[str], str] = resolve_hls,
        spawn: Callable[[str], subprocess.Popen] = ffmpeg_pcm,
        sleep: Callable[[float], None] = time.sleep,
        max_failures: int = 5,
    ) -> None:
        self.url = url
        self._resolve = resolve
        self._spawn = spawn
        self._sleep = sleep
        self._max_failures = max_failures
        self._stopped = False

    def describe(self) -> dict[str, str]:
        return {"url": self.url}

    def stop(self) -> None:
        self._stopped = True

    def frames(self) -> Iterator[bytes]:
        failures = 0
        while not self._stopped:
            proc = self._spawn(self._resolve(self.url))
            got_any = False
            try:
                for frame in read_frames(proc.stdout):
                    got_any = True
                    yield frame
                    if self._stopped:
                        return
            finally:
                _end(proc)
            failures = 0 if got_any else failures + 1
            if failures >= self._max_failures:
                raise SourceError(f"no audio from {self.url} after {failures} attempts")
            self._sleep(2.0)


class FileSource:
    """A recording, paced at `speed` times real time. 0 means as fast as possible."""

    def __init__(
        self,
        path: str,
        speed: float = 1.0,
        spawn: Callable[[str], subprocess.Popen] = ffmpeg_pcm,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.path = path
        self.speed = speed
        self._spawn = spawn
        self._sleep = sleep
        self._stopped = False

    def describe(self) -> dict[str, str]:
        return {"file": self.path}

    def stop(self) -> None:
        self._stopped = True

    def frames(self) -> Iterator[bytes]:
        proc = self._spawn(self.path)
        pause = FRAME_S / self.speed if self.speed > 0 else 0.0
        try:
            for frame in read_frames(proc.stdout):
                yield frame
                if self._stopped:
                    return
                if pause:
                    self._sleep(pause)
        finally:
            _end(proc)
```

- [ ] **Step 4: Run the test**

Run: `cd speech && pytest tests/test_source.py -q`
Expected: 6 passed

- [ ] **Step 5: Commit**

```bash
git add speech/src/speech/source.py speech/tests/test_source.py
git commit -m "feat(speech): hls and file audio sources with reconnect"
```

---

### Task 5: Transcriber and segment conversion

**Files:**
- Create: `speech/src/speech/asr.py`, `speech/tests/test_asr.py`

**Interfaces:**
- Consumes: `Word`, `AsrSegment` from `speech.events`.
- Produces: `Transcriber` protocol (`transcribe(audio: np.ndarray) -> list[Word]`, times relative to the chunk; `name: str`), `WhisperTranscriber(model, language, device="cuda", compute_type="float16")`, `FakeTranscriber(script: list[list[Word]])`, `to_segment(words, offset) -> AsrSegment | None`.

- [ ] **Step 1: Write the failing test**

`speech/tests/test_asr.py`:

```python
import numpy as np

from speech.asr import FakeTranscriber, to_segment
from speech.events import Word


def test_to_segment_shifts_times_by_offset_and_joins_text():
    words = [Word(w="the", t0=0.1, t1=0.3, p=0.9), Word(w="fed", t0=0.4, t1=0.8, p=0.7)]
    segment = to_segment(words, offset=100.0)
    assert segment is not None
    assert (segment.t0, segment.t1) == (100.1, 100.8)
    assert segment.text == "the fed"
    assert [w.t0 for w in segment.words] == [100.1, 100.4]


def test_to_segment_returns_none_for_no_words():
    assert to_segment([], offset=5.0) is None


def test_fake_transcriber_plays_its_script_then_silence():
    fake = FakeTranscriber([[Word(w="a", t0=0.0, t1=0.5, p=1.0)]])
    audio = np.zeros(16000, dtype=np.float32)
    assert [w.w for w in fake.transcribe(audio)] == ["a"]
    assert fake.transcribe(audio) == []
    assert fake.name == "fake"
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd speech && pytest tests/test_asr.py -q`
Expected: FAIL, `No module named 'speech.asr'`

- [ ] **Step 3: Write asr.py**

```python
"""One chunk of audio in, words with chunk-relative times out."""

from typing import Protocol

import numpy as np

from speech.events import AsrSegment, Word


class Transcriber(Protocol):
    name: str

    def transcribe(self, audio: np.ndarray) -> list[Word]: ...


class WhisperTranscriber:
    """faster-whisper on CUDA. Imported lazily so tests never load torch."""

    def __init__(self, model: str = "large-v3", language: str = "en", device: str = "cuda", compute_type: str = "float16") -> None:
        from faster_whisper import WhisperModel

        self.name = model
        self.language = language
        self._model = WhisperModel(model, device=device, compute_type=compute_type)

    def transcribe(self, audio: np.ndarray) -> list[Word]:
        # Each chunk is decoded on its own: conditioning on earlier text is Whisper's main
        # way into repetition loops, and chunks already break at silence.
        segments, _ = self._model.transcribe(
            audio,
            language=self.language,
            beam_size=5,
            word_timestamps=True,
            condition_on_previous_text=False,
            vad_filter=True,
        )
        words: list[Word] = []
        for segment in segments:
            for word in segment.words or []:
                text = word.word.strip()
                if text:
                    words.append(Word(w=text, t0=float(word.start), t1=float(word.end), p=float(word.probability)))
        return words


class FakeTranscriber:
    name = "fake"

    def __init__(self, script: list[list[Word]]) -> None:
        self._script = list(script)

    def transcribe(self, audio: np.ndarray) -> list[Word]:
        return self._script.pop(0) if self._script else []


def to_segment(words: list[Word], offset: float) -> AsrSegment | None:
    if not words:
        return None
    shifted = [Word(w=w.w, t0=round(offset + w.t0, 3), t1=round(offset + w.t1, 3), p=w.p) for w in words]
    return AsrSegment(t0=shifted[0].t0, t1=shifted[-1].t1, text=" ".join(w.w for w in shifted), words=shifted)
```

- [ ] **Step 4: Run the test**

Run: `cd speech && pytest tests/test_asr.py -q`
Expected: 3 passed

- [ ] **Step 5: Commit**

```bash
git add speech/src/speech/asr.py speech/tests/test_asr.py
git commit -m "feat(speech): whisper transcriber, fake, and segment conversion"
```

---

### Task 6: Recorder and the session loop

**Files:**
- Create: `speech/src/speech/recorder.py`, `speech/src/speech/session.py`, `speech/tests/test_session.py`

**Interfaces:**
- Consumes: everything from Tasks 2 to 5.
- Produces: `Recorder(root: Path, session_id).write_audio(bytes)`, `.write_event(event)`, `.close()`; `run_session(start: StartMessage, source: Source, transcriber: Transcriber, recorder: Recorder | None = None, now=time.time, stop: threading.Event | None = None) -> Iterator[Event]`.

- [ ] **Step 1: Write the failing test**

`speech/tests/test_session.py`:

```python
import json
import threading
from pathlib import Path

import numpy as np

from speech.asr import FakeTranscriber
from speech.events import AsrSegment, Health, SessionEnded, SessionStarted, StartMessage, Word
from speech.recorder import Recorder
from speech.session import run_session
from speech.source import FRAME_BYTES

LOUD = (np.full(8000, 0.3, dtype=np.float32) * 32767).astype(np.int16).tobytes()
QUIET = b"\x00" * FRAME_BYTES


class ListSource:
    def __init__(self, frames: list[bytes]) -> None:
        self._frames = frames
        self.stopped = False

    def frames(self):
        yield from self._frames

    def stop(self):
        self.stopped = True

    def describe(self):
        return {"file": "list"}


def ticking(step: float):
    clock = {"now": 1000.0}

    def now() -> float:
        clock["now"] += step
        return clock["now"]

    return now


def test_session_emits_started_segments_health_and_ended():
    frames = [LOUD] * 10 + [QUIET] + [LOUD] * 10 + [QUIET]  # two 5.5 s chunks
    transcriber = FakeTranscriber([[Word(w="one", t0=0.0, t1=0.5, p=1.0)], [Word(w="two", t0=0.0, t1=0.5, p=1.0)]])
    start = StartMessage(session_id="s1", file="x.wav")
    events = list(run_session(start, ListSource(frames), transcriber, now=ticking(0.0)))
    assert isinstance(events[0], SessionStarted)
    assert events[0].session_id == "s1" and events[0].models == {"asr": "fake"} and events[0].source == {"file": "list"}
    segments = [e for e in events if isinstance(e, AsrSegment)]
    assert [s.text for s in segments] == ["one", "two"]
    assert [s.t0 for s in segments] == [0.0, 5.5]
    healths = [e for e in events if isinstance(e, Health)]
    assert len(healths) == 2 and healths[-1].t == 11.0
    assert events[-1] == SessionEnded(reason="source_ended")


def test_flush_transcribes_the_tail_on_source_end():
    transcriber = FakeTranscriber([[Word(w="tail", t0=0.0, t1=0.2, p=1.0)]])
    start = StartMessage(session_id="s1", file="x.wav")
    events = list(run_session(start, ListSource([LOUD] * 3), transcriber, now=ticking(0.0)))
    assert [e.text for e in events if isinstance(e, AsrSegment)] == ["tail"]


def test_stop_event_ends_the_session_as_stopped():
    stop = threading.Event()
    stop.set()
    start = StartMessage(session_id="s1", file="x.wav")
    source = ListSource([LOUD] * 20)
    events = list(run_session(start, source, FakeTranscriber([]), stop=stop, now=ticking(0.0)))
    assert events[-1] == SessionEnded(reason="stopped")
    assert source.stopped


def test_source_error_ends_the_session_as_error():
    class Broken(ListSource):
        def frames(self):
            raise RuntimeError("manifest gone")

    start = StartMessage(session_id="s1", file="x.wav")
    events = list(run_session(start, Broken([]), FakeTranscriber([]), now=ticking(0.0)))
    assert events[-1] == SessionEnded(reason="error", message="manifest gone")


def test_lag_is_wall_elapsed_minus_stream_time():
    frames = [LOUD] * 10 + [QUIET]
    transcriber = FakeTranscriber([[Word(w="x", t0=0.0, t1=0.5, p=1.0)]])
    start = StartMessage(session_id="s1", file="x.wav")
    # now() advances 1 s per call: started, before asr, after asr, health => elapsed 3 s at the health event
    events = list(run_session(start, ListSource(frames), transcriber, now=ticking(1.0)))
    health = next(e for e in events if isinstance(e, Health))
    assert health.gpu_ms_asr == 1000.0
    assert health.lag_s == 3.0 - 5.5


def test_recorder_writes_audio_and_events(tmp_path: Path):
    frames = [LOUD] * 10 + [QUIET]
    transcriber = FakeTranscriber([[Word(w="x", t0=0.0, t1=0.5, p=1.0)]])
    start = StartMessage(session_id="rec1", file="x.wav")
    recorder = Recorder(tmp_path, "rec1")
    list(run_session(start, ListSource(frames), transcriber, recorder=recorder, now=ticking(0.0)))
    recorder.close()
    assert (tmp_path / "rec1" / "audio.raw").stat().st_size == FRAME_BYTES * 11
    lines = (tmp_path / "rec1" / "events.jsonl").read_text().splitlines()
    assert [json.loads(line)["type"] for line in lines] == ["session.started", "asr.segment", "health", "session.ended"]
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd speech && pytest tests/test_session.py -q`
Expected: FAIL, `No module named 'speech.recorder'`

- [ ] **Step 3: Write recorder.py**

```python
"""What a session leaves behind: the raw audio and every event, so it can be replayed."""

import json
from pathlib import Path

from speech.events import Event


class Recorder:
    def __init__(self, root: Path, session_id: str) -> None:
        directory = root / session_id
        directory.mkdir(parents=True, exist_ok=True)
        self._audio = (directory / "audio.raw").open("ab")
        self._events = (directory / "events.jsonl").open("a", encoding="utf-8")

    def write_audio(self, frame: bytes) -> None:
        self._audio.write(frame)

    def write_event(self, event: Event) -> None:
        self._events.write(json.dumps(event.model_dump()) + "\n")
        self._events.flush()

    def close(self) -> None:
        self._audio.close()
        self._events.close()
```

- [ ] **Step 4: Write session.py**

```python
"""The loop: frames in, chunks cut, chunks transcribed, events out. Pure apart from the injected clock."""

import threading
import time
from datetime import datetime, timezone
from typing import Callable, Iterator

import numpy as np

from speech.asr import Transcriber, to_segment
from speech.chunker import Chunk, Chunker
from speech.clock import StreamClock
from speech.events import Event, Health, SessionEnded, SessionStarted, StartMessage
from speech.recorder import Recorder
from speech.source import Source


def run_session(
    start: StartMessage,
    source: Source,
    transcriber: Transcriber,
    recorder: Recorder | None = None,
    now: Callable[[], float] = time.time,
    stop: threading.Event | None = None,
) -> Iterator[Event]:
    clock = StreamClock()
    chunker = Chunker(start.config.chunk_min_s, start.config.chunk_max_s, start.config.silence_s)
    started_wall = now()

    def record(event: Event) -> Event:
        if recorder:
            recorder.write_event(event)
        return event

    def transcribe(chunk: Chunk) -> Iterator[Event]:
        before = now()
        words = transcriber.transcribe(chunk.audio)
        asr_ms = (now() - before) * 1000.0
        segment = to_segment(words, chunk.t0)
        if segment:
            yield record(segment)
        yield record(Health(t=clock.t, lag_s=round((now() - started_wall) - chunk.t1, 3), gpu_ms_asr=round(asr_ms, 1), buffer_s=chunker.buffered_s))

    yield record(SessionStarted(
        session_id=start.session_id,
        started_at=datetime.now(timezone.utc).isoformat(),
        source=source.describe(),
        models={"asr": transcriber.name},
        config=start.config,
    ))
    stopped = False
    try:
        for raw in source.frames():
            if stop is not None and stop.is_set():
                stopped = True
                source.stop()
                break
            if recorder:
                recorder.write_audio(raw)
            frame = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
            t0, _ = clock.advance(len(frame))
            chunk = chunker.push(frame, t0)
            if chunk:
                yield from transcribe(chunk)
        tail = chunker.flush()
        if tail:
            yield from transcribe(tail)
        yield record(SessionEnded(reason="stopped" if stopped else "source_ended"))
    except Exception as error:
        yield record(SessionEnded(reason="error", message=str(error)))
```

- [ ] **Step 5: Run the test**

Run: `cd speech && pytest tests/test_session.py -q`
Expected: 6 passed. If `test_lag_is_wall_elapsed_minus_stream_time` fails on the count of `now()` calls, count them in `run_session` (one at start, two around `transcribe`, one in `Health`) and fix the test's expectation, not the loop.

- [ ] **Step 6: Commit**

```bash
git add speech/src/speech/recorder.py speech/src/speech/session.py speech/tests/test_session.py
git commit -m "feat(speech): session loop and recorder"
```

---

### Task 7: The speech server

**Files:**
- Create: `speech/src/speech/server.py`, `speech/tests/test_server.py`, `speech/tests/make_fixture.py`, `speech/README.md`

**Interfaces:**
- Consumes: `run_session`, `Recorder`, `HlsSource`, `FileSource`, `WhisperTranscriber`, `StartMessage`, `parse_event`.
- Produces: `create_app(transcriber_factory, data_root) -> FastAPI`; `GET /healthz -> {"status": "ok", "model_loaded": bool}`; `WS /sessions` taking one `StartMessage` text frame then sending one JSON event per text frame, closing after `session.ended`. `python -m speech.server` serves on `127.0.0.1:8100` (env `SPEECH_HOST`, `SPEECH_PORT`, `SPEECH_DATA` default `./data`, `SPEECH_MODEL` default `large-v3`).

- [ ] **Step 1: Write the fixture generator and run it**

`speech/tests/make_fixture.py`:

```python
"""Writes tests/fixtures/tone-3s.wav: a synthetic 3 s tone at 16 kHz mono. Not a recording of anyone."""

import wave
from pathlib import Path

import numpy as np

out = Path(__file__).parent / "fixtures" / "tone-3s.wav"
out.parent.mkdir(exist_ok=True)
t = np.arange(16000 * 3) / 16000
samples = (0.3 * np.sin(2 * np.pi * 440 * t) * 32767).astype(np.int16)
with wave.open(str(out), "wb") as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(16000)
    w.writeframes(samples.tobytes())
print(out)
```

Run: `cd speech && python tests/make_fixture.py`
Expected: prints the path; the file is about 96 KB. Commit it.

- [ ] **Step 2: Write the failing server test**

`speech/tests/test_server.py`:

```python
import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from speech.asr import FakeTranscriber
from speech.events import Word, parse_event
from speech.server import create_app

FIXTURE = str(Path(__file__).parent / "fixtures" / "tone-3s.wav")
needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not on PATH")


def test_healthz_reports_model_state(tmp_path: Path):
    app = create_app(lambda: FakeTranscriber([]), data_root=tmp_path)
    with TestClient(app) as client:
        assert client.get("/healthz").json() == {"status": "ok", "model_loaded": False}


@needs_ffmpeg
def test_websocket_session_over_a_file(tmp_path: Path):
    app = create_app(lambda: FakeTranscriber([[Word(w="tone", t0=0.0, t1=1.0, p=1.0)]]), data_root=tmp_path)
    with TestClient(app) as client, client.websocket_connect("/sessions") as ws:
        ws.send_json({"session_id": "t1", "file": FIXTURE, "speed": 0})
        events = []
        while True:
            event = parse_event(ws.receive_text())
            events.append(event)
            if event.type == "session.ended":
                break
    assert [e.type for e in events] == ["session.started", "asr.segment", "health", "session.ended"]
    assert events[1].text == "tone" and events[1].t0 == 0.0
    assert events[-1].reason == "source_ended"
    assert (tmp_path / "t1" / "audio.raw").stat().st_size == 16000 * 3 * 2
    assert client.get("/healthz").json()["model_loaded"] is True


def test_websocket_rejects_a_bad_start_message(tmp_path: Path):
    app = create_app(lambda: FakeTranscriber([]), data_root=tmp_path)
    with TestClient(app) as client, client.websocket_connect("/sessions") as ws:
        ws.send_json({"session_id": "t2"})
        event = parse_event(ws.receive_text())
    assert event.type == "session.ended" and event.reason == "error" and "url or file" in event.message
```

- [ ] **Step 3: Run it to verify it fails**

Run: `cd speech && pytest tests/test_server.py -q`
Expected: FAIL, `No module named 'speech.server'`

- [ ] **Step 4: Write server.py**

```python
"""The one door: a WebSocket per session, a health probe, nothing else."""

import asyncio
import os
import threading
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from speech.asr import Transcriber, WhisperTranscriber
from speech.events import SessionEnded, StartMessage
from speech.recorder import Recorder
from speech.session import run_session
from speech.source import FileSource, HlsSource, Source


def build_source(start: StartMessage) -> Source:
    if start.url is not None:
        return HlsSource(start.url)
    assert start.file is not None
    return FileSource(start.file, speed=start.speed)


def create_app(transcriber_factory: Callable[[], Transcriber], data_root: Path) -> FastAPI:
    app = FastAPI()
    state: dict[str, Transcriber | None] = {"transcriber": None}
    lock = threading.Lock()

    def transcriber() -> Transcriber:
        # One model for the process: loading large-v3 takes seconds and gigabytes.
        with lock:
            if state["transcriber"] is None:
                state["transcriber"] = transcriber_factory()
            return state["transcriber"]

    @app.get("/healthz")
    def healthz() -> dict:
        return {"status": "ok", "model_loaded": state["transcriber"] is not None}

    @app.websocket("/sessions")
    async def sessions(ws: WebSocket) -> None:
        await ws.accept()
        try:
            start = StartMessage.model_validate_json(await ws.receive_text())
        except ValidationError as error:
            await ws.send_text(SessionEnded(reason="error", message=str(error.errors()[0]["msg"])).model_dump_json())
            await ws.close()
            return

        loop = asyncio.get_running_loop()
        queue: asyncio.Queue = asyncio.Queue()
        stop = threading.Event()
        source = build_source(start)
        recorder = Recorder(data_root, start.session_id)

        def work() -> None:
            try:
                for event in run_session(start, source, transcriber(), recorder=recorder, stop=stop):
                    loop.call_soon_threadsafe(queue.put_nowait, event)
            except Exception as error:  # a model that fails to load is reported, never silent
                loop.call_soon_threadsafe(queue.put_nowait, SessionEnded(reason="error", message=str(error)))
            finally:
                recorder.close()
                loop.call_soon_threadsafe(queue.put_nowait, None)

        threading.Thread(target=work, daemon=True, name=f"session-{start.session_id}").start()

        async def watch_close() -> None:
            try:
                while True:
                    await ws.receive_text()
            except WebSocketDisconnect:
                stop.set()
                source.stop()

        watcher = asyncio.create_task(watch_close())
        try:
            while (event := await queue.get()) is not None:
                await ws.send_text(event.model_dump_json())
        except WebSocketDisconnect:
            stop.set()
            source.stop()
        finally:
            watcher.cancel()
            try:
                await ws.close()
            except RuntimeError:
                pass

    return app


def main() -> None:
    import uvicorn

    model = os.environ.get("SPEECH_MODEL", "large-v3")
    app = create_app(lambda: WhisperTranscriber(model=model), data_root=Path(os.environ.get("SPEECH_DATA", "data")))
    uvicorn.run(app, host=os.environ.get("SPEECH_HOST", "127.0.0.1"), port=int(os.environ.get("SPEECH_PORT", "8100")))


if __name__ == "__main__":
    main()
```

- [ ] **Step 5: Run the test**

Run: `cd speech && pytest -q`
Expected: all green (the websocket file test is skipped where ffmpeg is missing, and runs on the box).

- [ ] **Step 6: Write speech/README.md**

````markdown
# speech

Audio in, transcript events out. One WebSocket per session; see `src/speech/events.py`
for every message. Runs on the Monash box in the `diarize` conda env (GPU).

```bash
# on the box
conda activate diarize
cd ~/yt-stream/speech && pip install -e ".[dev]"
python -m speech.server                      # 127.0.0.1:8100, data under ./data
curl -s 127.0.0.1:8100/healthz
pytest -q                                    # no GPU needed

# on your machine: tunnel it, then the backend's SPEECH_URL=ws://127.0.0.1:8100/sessions works
../vps/monash.sh -N -L 8100:127.0.0.1:8100
```

Env: `SPEECH_HOST`, `SPEECH_PORT`, `SPEECH_DATA`, `SPEECH_MODEL` (default `large-v3`;
`small` is handy for a quick check). Every session leaves `data/<session_id>/audio.raw`
(16 kHz mono s16le) and `events.jsonl`. Replay one later with `{"file": ".../audio.raw"}`
once phase 5 teaches `FileSource` about raw input; until then point it at any file ffmpeg reads.
````

- [ ] **Step 7: Smoke it on the box**

```bash
# from the repo root on your machine
../vps/monash.sh 'mkdir -p ~/yt-stream'
rsync -a --exclude data --exclude .venv -e "$(pwd)/../vps/monash.sh" speech/ :~/yt-stream/speech/ 2>/dev/null || tar cz speech | ../vps/monash.sh 'tar xz -C ~/yt-stream'
../vps/monash.sh 'cd ~/yt-stream/speech && source ~/miniforge3/bin/activate diarize && pip install -e ".[dev]" -q && pytest -q'
```

Expected: all tests pass including the websocket file test. Then start the server in the background there (`nohup python -m speech.server > server.log 2>&1 &`) and confirm `curl 127.0.0.1:8100/healthz` answers. Leave it running for Task 17.

- [ ] **Step 8: Commit**

```bash
git add speech/src/speech/server.py speech/tests/test_server.py speech/tests/make_fixture.py speech/tests/fixtures/tone-3s.wav speech/README.md
git commit -m "feat(speech): websocket server and health probe"
```

---

### Task 8: Backend scaffold, config, database and migration runner

**Files:**
- Create: `backend/package.json`, `backend/tsconfig.json`, `backend/vitest.config.ts`, `backend/compose.local.yaml`, `backend/.env.example`, `backend/db/migrate.mjs`, `backend/db/migrations/001_sessions.sql`, `backend/src/config.ts`, `backend/src/lib/logger.ts`, `backend/src/lib/errors.ts`, `backend/src/db.ts`, `backend/test/global-setup.ts`, `backend/test/db.ts`, `backend/test/db.test.ts`

**Interfaces:**
- Produces: `config` (typed env), `getPool()`, `closePool()`, `Queryable`, `withTx()`, `childLogger({ module })`, `RetryableError`, `TerminalError`, `UpstreamError`, `isTransient()`, test helpers `inRollback(fn)`, `TEST_ENV`. Tables `sessions`, `segments`, `events` as in spec 5.1 (phase 1 columns).

- [ ] **Step 1: Write package.json, tsconfig.json, vitest.config.ts**

`backend/package.json`:

```json
{
  "name": "yt-stream-backend",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "node --env-file-if-exists=.env --import tsx --watch src/index.ts",
    "start": "node --env-file-if-exists=.env --import tsx src/index.ts",
    "test": "vitest run",
    "type-check": "tsc --noEmit",
    "db:migrate": "node --env-file-if-exists=.env db/migrate.mjs"
  },
  "dependencies": {
    "express": "^5.2.1",
    "pg": "^8.22.0",
    "pino": "^10.3.1",
    "ws": "^8.18.0",
    "zod": "^4.6.5"
  },
  "devDependencies": {
    "@types/express": "^5.0.6",
    "@types/node": "^24",
    "@types/pg": "^8.20.4",
    "@types/supertest": "^7.2.1",
    "@types/ws": "^8.18.1",
    "pino-pretty": "^13.1.3",
    "supertest": "^7.2.2",
    "tsx": "^4.23.12",
    "typescript": "^5",
    "vitest": "^5.0.1"
  },
  "packageManager": "pnpm@11.20.0"
}
```

`backend/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM"],
    "module": "esnext",
    "moduleResolution": "bundler",
    "strict": true,
    "noEmit": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "isolatedModules": true,
    "types": ["node"]
  },
  "include": ["src/**/*.ts", "test/**/*.ts", "vitest.config.ts"]
}
```

`backend/vitest.config.ts`:

```ts
import { defineConfig } from "vitest/config";

// The tests talk to the compose Postgres, in a database of their own, so they
// never see or touch development rows. global-setup.ts refuses any other name.
export const TEST_ENV = {
  NODE_ENV: "test",
  PG_HOST: "127.0.0.1",
  PG_PORT: "5434",
  PG_DATABASE: "yt_stream_test",
  PG_USER: "postgres",
  PG_PASSWORD: "localdev",
  SPEECH_URL: "ws://127.0.0.1:1/sessions",
  API_SHARED_SECRET: "test-key",
  LOG_LEVEL: "silent",
};

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    globalSetup: ["test/global-setup.ts"],
    env: TEST_ENV,
    fileParallelism: false,
  },
});
```

- [ ] **Step 2: Write compose.local.yaml and .env.example**

`backend/compose.local.yaml`:

```yaml
# Local infrastructure for `pnpm dev` and the tests: docker compose -f compose.local.yaml up -d
# Postgres on loopback 5434 so it collides with neither retina (5433) nor yt-engine (5432).
services:
  postgres:
    image: postgres:17-alpine
    environment:
      POSTGRES_PASSWORD: localdev
    ports:
      - "127.0.0.1:5434:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 5s
      timeout: 5s
      retries: 10

volumes:
  pgdata:
```

`backend/.env.example`:

```
# Copy to .env. Never commit .env.
PORT=8092
PG_HOST=127.0.0.1
PG_PORT=5434
PG_DATABASE=yt_stream
PG_USER=postgres
PG_PASSWORD=localdev
# The speech service: on the box, tunnelled to this machine (see speech/README.md).
SPEECH_URL=ws://127.0.0.1:8100/sessions
# Bearer token the frontend sends. Generate: openssl rand -hex 32
API_SHARED_SECRET=CHANGE_ME
LOG_LEVEL=info
```

- [ ] **Step 3: Write the migration runner and first migration**

`backend/db/migrate.mjs`:

```js
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/**
 * Applies every migration not yet recorded in schema_migrations, in filename
 * order, each in one transaction with its bookkeeping insert.
 */
export async function migrate({ log = console.log } = {}) {
  const client = new Client({
    host: required("PG_HOST"),
    port: Number(process.env.PG_PORT ?? "5432"),
    database: required("PG_DATABASE"),
    user: required("PG_USER"),
    password: required("PG_PASSWORD"),
  });
  await client.connect();
  try {
    await client.query(`
      create table if not exists schema_migrations (
        filename   text primary key,
        applied_at timestamptz not null default now()
      )
    `);
    const { rows } = await client.query("select filename from schema_migrations");
    const done = new Set(rows.map((row) => row.filename));
    const files = (await readdir(MIGRATIONS_DIR)).filter((name) => name.endsWith(".sql")).sort();
    const pending = files.filter((name) => !done.has(name));
    if (pending.length === 0) {
      log("Database is up to date.");
      return [];
    }
    for (const filename of pending) {
      const sql = await readFile(join(MIGRATIONS_DIR, filename), "utf8");
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query("insert into schema_migrations (filename) values ($1)", [filename]);
        await client.query("commit");
        log(`Applied ${filename}`);
      } catch (error) {
        await client.query("rollback");
        throw new Error(`Migration ${filename} failed: ${error.message}`, { cause: error });
      }
    }
    return pending;
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  migrate().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
```

`backend/db/migrations/001_sessions.sql`:

```sql
-- One ingestion of one stream. Never deleted: a session is what gets audited later.
create table sessions (
  id          uuid primary key default gen_random_uuid(),
  source_url  text,
  source_file text,
  status      text not null default 'starting'
              check (status in ('starting', 'live', 'degraded', 'stopped')),
  started_at  timestamptz,
  stopped_at  timestamptz,
  config      jsonb not null default '{}'::jsonb,
  models      jsonb not null default '{}'::jsonb,
  replay_of   uuid references sessions (id),
  created_at  timestamptz not null default now()
);

-- One row per asr.segment. words: [{w, t0, t1, p, speaker_id}], speaker_id null until phase 2.
create table segments (
  id         bigserial primary key,
  session_id uuid not null references sessions (id),
  t0         double precision not null,
  t1         double precision not null,
  text       text not null,
  words      jsonb not null,
  created_at timestamptz not null default now()
);
create index segments_session_t0 on segments (session_id, t0);

-- The raw feed from speech, in arrival order, for replay and debugging.
create table events (
  id          bigserial primary key,
  session_id  uuid not null references sessions (id),
  seq         integer not null,
  type        text not null,
  payload     jsonb not null,
  received_at timestamptz not null default now(),
  unique (session_id, seq)
);
```

- [ ] **Step 4: Write config.ts, logger.ts, errors.ts, db.ts**

`backend/src/config.ts`:

```ts
import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(8092),
  PG_HOST: z.string().min(1),
  PG_PORT: z.coerce.number().int().positive().default(5434),
  PG_DATABASE: z.string().min(1),
  PG_USER: z.string().min(1),
  PG_PASSWORD: z.string().min(1),
  // The speech service's session socket. Tunnelled from the box in development.
  SPEECH_URL: z.string().min(1).default("ws://127.0.0.1:8100/sessions"),
  API_SHARED_SECRET: z.string().min(1),
  // How many live events a session keeps for SSE reconnects before a client must refetch the snapshot.
  SSE_RING_CAPACITY: z.coerce.number().int().positive().default(1000),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal", "silent"]).default("info"),
});

export type Config = z.infer<typeof Env>;

function load(): Config {
  const parsed = Env.safeParse(process.env);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  throw new Error(`Invalid environment:\n  ${problems.join("\n  ")}`);
}

export const config = load();
```

`backend/src/lib/logger.ts`:

```ts
import pino from "pino";

import { config } from "../config";

const root = pino({ level: config.LOG_LEVEL });

export function childLogger(bindings: { module: string }): pino.Logger {
  return root.child(bindings);
}
```

`backend/src/lib/errors.ts`:

```ts
/** Worth another attempt: a timeout, a 5xx, a dependency that is restarting. */
export class RetryableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "RetryableError";
  }
}

/** Will fail the same way every time: bad input, a 404, a schema that does not parse. */
export class TerminalError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "TerminalError";
  }
}

/**
 * A dependency answered, or refused to, and the answer was a failure. `status` is
 * what the api relays; `retryable` is the dependency's own verdict where it gave one.
 */
export class UpstreamError extends Error {
  readonly status: number;
  readonly retryable: boolean | null;

  constructor(status: number, message: string, options?: { cause?: unknown; retryable?: boolean | null }) {
    super(message, { cause: options?.cause });
    this.name = "UpstreamError";
    this.status = status;
    this.retryable = options?.retryable ?? null;
  }
}

export function isTransient(error: UpstreamError): boolean {
  return error.retryable ?? (error.status === 429 || error.status >= 500);
}
```

`backend/src/db.ts`:

```ts
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

import { config } from "./config";
import { childLogger } from "./lib/logger";

const log = childLogger({ module: "db" });

/** What a repository needs: satisfied by the pool and by a transaction client. */
export interface Queryable {
  query<R extends QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
}

let pool: Pool | undefined;

export function getPool(): Pool {
  if (pool) return pool;
  pool = new Pool({
    host: config.PG_HOST,
    port: config.PG_PORT,
    database: config.PG_DATABASE,
    user: config.PG_USER,
    password: config.PG_PASSWORD,
    max: 10,
  });
  // An idle connection Postgres drops is reported on the pool; unhandled, it takes the process down.
  pool.on("error", (error) => log.warn({ err: error.message }, "an idle database connection was dropped"));
  return pool;
}

export async function closePool(): Promise<void> {
  if (!pool) return;
  const closing = pool;
  pool = undefined;
  await closing.end();
}

export async function withTx<T>(db: Pool, fn: (tx: PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
```

- [ ] **Step 5: Write the test setup and the failing database test**

`backend/test/global-setup.ts`:

```ts
import { Client } from "pg";

import { migrate } from "../db/migrate.mjs";
import { TEST_ENV } from "../vitest.config";

/** Creates the test database once if missing, then migrates it. Refuses any database not named for tests. */
export default async function setup(): Promise<void> {
  if (!TEST_ENV.PG_DATABASE.endsWith("_test")) {
    throw new Error(`refusing to run tests against ${TEST_ENV.PG_DATABASE}: the name must end in _test`);
  }
  const admin = new Client({
    host: TEST_ENV.PG_HOST,
    port: Number(TEST_ENV.PG_PORT),
    database: "postgres",
    user: TEST_ENV.PG_USER,
    password: TEST_ENV.PG_PASSWORD,
  });
  await admin.connect();
  try {
    const found = await admin.query("select 1 from pg_database where datname = $1", [TEST_ENV.PG_DATABASE]);
    if (found.rowCount === 0) await admin.query(`create database ${TEST_ENV.PG_DATABASE}`);
  } finally {
    await admin.end();
  }
  Object.assign(process.env, TEST_ENV);
  await migrate({ log: () => undefined });
}
```

`backend/db/migrate.d.mts` (so TypeScript can import the runner):

```ts
export function migrate(options?: { log?: (line: string) => void }): Promise<string[]>;
```

`backend/test/db.ts`:

```ts
import type { PoolClient } from "pg";

import { getPool } from "../src/db";

/** Runs `fn` inside a transaction that is always rolled back, so tests leave no rows. */
export async function inRollback<T>(fn: (tx: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    return await fn(client);
  } finally {
    await client.query("rollback");
    client.release();
  }
}
```

`backend/test/db.test.ts`:

```ts
import { afterAll, expect, test } from "vitest";

import { closePool } from "../src/db";
import { inRollback } from "./db";

afterAll(closePool);

test("the migration created the three tables", async () => {
  await inRollback(async (tx) => {
    const { rows } = await tx.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public' order by table_name",
    );
    const names = rows.map((r) => r.table_name);
    expect(names).toEqual(expect.arrayContaining(["sessions", "segments", "events", "schema_migrations"]));
  });
});

test("sessions.status is constrained", async () => {
  await inRollback(async (tx) => {
    await expect(tx.query("insert into sessions (status) values ('bogus')")).rejects.toThrow(/check constraint/);
  });
});
```

- [ ] **Step 6: Install, bring up Postgres, run the test**

Run: `cd backend && pnpm install && docker compose -f compose.local.yaml up -d && pnpm test`
Expected: 2 passed. Then `cp .env.example .env`, edit the secret, and `pnpm db:migrate` against the development database (`yt_stream`; create it first with `docker compose -f compose.local.yaml exec postgres createdb -U postgres yt_stream`).

- [ ] **Step 7: Type-check and commit**

Run: `cd backend && pnpm type-check`
Expected: no errors.

```bash
git add backend/package.json backend/pnpm-lock.yaml backend/tsconfig.json backend/vitest.config.ts backend/compose.local.yaml backend/.env.example backend/db backend/src/config.ts backend/src/lib backend/src/db.ts backend/test
git commit -m "feat(backend): scaffold, config, database and first migration"
```

---

### Task 9: Contracts and YouTube id parsing

**Files:**
- Create: `backend/src/contracts.ts`, `backend/src/lib/youtube-id.ts`, `backend/test/contracts.test.ts`, `backend/test/youtube-id.test.ts`

**Interfaces:**
- Produces (all zod schemas with same-named inferred types): `Word`, `SpeechEvent`, `StartMessage`, `SessionStatus`, `Session`, `Segment`, `Health`, `CreateSessionBody`, `Snapshot`, `LiveEvent`, `DistributiveOmit<T, K>`; `videoIdFromUrl(url: string): string | null`.

- [ ] **Step 1: Write the failing tests**

`backend/test/youtube-id.test.ts`:

```ts
import { expect, test } from "vitest";

import { videoIdFromUrl } from "../src/lib/youtube-id";

test.each([
  ["https://www.youtube.com/watch?v=QB5BNdBFujE", "QB5BNdBFujE"],
  ["https://youtube.com/watch?v=QB5BNdBFujE&t=10", "QB5BNdBFujE"],
  ["https://m.youtube.com/watch?v=QB5BNdBFujE", "QB5BNdBFujE"],
  ["https://youtu.be/QB5BNdBFujE", "QB5BNdBFujE"],
  ["https://www.youtube.com/live/QB5BNdBFujE?feature=share", "QB5BNdBFujE"],
  ["https://www.youtube.com/embed/QB5BNdBFujE", "QB5BNdBFujE"],
  ["https://www.youtube.com/watch?v=short", null],
  ["https://vimeo.com/12345", null],
  ["not a url", null],
])("videoIdFromUrl(%s)", (url, expected) => {
  expect(videoIdFromUrl(url)).toBe(expected);
});
```

`backend/test/contracts.test.ts`:

```ts
import { expect, test } from "vitest";

import { CreateSessionBody, LiveEvent, SpeechEvent } from "../src/contracts";

test("SpeechEvent parses what speech sends and rejects the rest", () => {
  const segment = SpeechEvent.parse({ type: "asr.segment", t0: 1, t1: 2, text: "hi", words: [{ w: "hi", t0: 1, t1: 2, p: 0.9 }] });
  expect(segment.type).toBe("asr.segment");
  const ended = SpeechEvent.parse({ type: "session.ended", reason: "error" });
  expect(ended.type === "session.ended" && ended.message).toBe("");
  expect(SpeechEvent.safeParse({ type: "diar.turns" }).success).toBe(false);
});

test("CreateSessionBody needs exactly one of url or file", () => {
  expect(CreateSessionBody.safeParse({ url: "https://youtube.com/watch?v=QB5BNdBFujE" }).success).toBe(true);
  expect(CreateSessionBody.safeParse({ file: "/data/x.wav", speed: 0 }).success).toBe(true);
  expect(CreateSessionBody.safeParse({}).success).toBe(false);
  expect(CreateSessionBody.safeParse({ url: "https://a.b", file: "x" }).success).toBe(false);
  expect(CreateSessionBody.safeParse({ url: "nope" }).success).toBe(false);
});

test("LiveEvent discriminates on type", () => {
  const parsed = LiveEvent.parse({
    seq: 3,
    type: "health",
    data: { t: 1, lag_s: 2, gpu_ms_asr: 3, buffer_s: 4, received_at: "2026-09-23T00:00:00.000Z" },
  });
  expect(parsed.type).toBe("health");
  expect(LiveEvent.safeParse({ seq: 1, type: "segment", data: {} }).success).toBe(false);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd backend && pnpm test`
Expected: FAIL, cannot find `../src/contracts` and `../src/lib/youtube-id`

- [ ] **Step 3: Write youtube-id.ts**

```ts
const ID = /^[A-Za-z0-9_-]{11}$/;

function valid(candidate: string | null | undefined): string | null {
  return candidate && ID.test(candidate) ? candidate : null;
}

/** The 11-character video id from any YouTube URL shape, or null when it is not one. */
export function videoIdFromUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m)\./, "");
  if (host === "youtu.be") return valid(url.pathname.slice(1));
  if (host !== "youtube.com") return null;
  if (url.pathname === "/watch") return valid(url.searchParams.get("v"));
  const match = url.pathname.match(/^\/(live|embed|shorts)\/([^/]+)/);
  return match ? valid(match[2]) : null;
}
```

- [ ] **Step 4: Write contracts.ts**

```ts
import { z } from "zod";

/**
 * Every shape that crosses a boundary: what speech sends, what the api answers,
 * what SSE carries. The frontend mirrors these by hand in lib/api/. snake_case
 * on the wire everywhere.
 */

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export const Word = z.object({
  w: z.string(),
  t0: z.number(),
  t1: z.number(),
  p: z.number(),
  speaker_id: z.string().nullable(),
});
export type Word = z.infer<typeof Word>;

const SpeechWord = Word.omit({ speaker_id: true });
export const SessionConfig = z.record(z.string(), z.unknown());

export const SpeechEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session.started"),
    session_id: z.string(),
    started_at: z.string(),
    source: z.record(z.string(), z.string()),
    models: z.record(z.string(), z.string()),
    config: SessionConfig,
  }),
  z.object({ type: z.literal("asr.segment"), t0: z.number(), t1: z.number(), text: z.string(), words: z.array(SpeechWord) }),
  z.object({ type: z.literal("health"), t: z.number(), lag_s: z.number(), gpu_ms_asr: z.number(), buffer_s: z.number() }),
  z.object({ type: z.literal("session.ended"), reason: z.enum(["stopped", "source_ended", "error"]), message: z.string().default("") }),
]);
export type SpeechEvent = z.infer<typeof SpeechEvent>;

export const StartMessage = z.object({
  session_id: z.string(),
  url: z.string().optional(),
  file: z.string().optional(),
  speed: z.number().optional(),
  config: SessionConfig,
});
export type StartMessage = z.infer<typeof StartMessage>;

export const SessionStatus = z.enum(["starting", "live", "degraded", "stopped"]);
export type SessionStatus = z.infer<typeof SessionStatus>;

export const Session = z.object({
  id: z.string(),
  source_url: z.string().nullable(),
  source_file: z.string().nullable(),
  video_id: z.string().nullable(),
  status: SessionStatus,
  started_at: z.string().nullable(),
  stopped_at: z.string().nullable(),
  config: SessionConfig,
  models: z.record(z.string(), z.string()),
  created_at: z.string(),
});
export type Session = z.infer<typeof Session>;

export const Segment = z.object({
  id: z.number(),
  session_id: z.string(),
  t0: z.number(),
  t1: z.number(),
  text: z.string(),
  words: z.array(Word),
});
export type Segment = z.infer<typeof Segment>;

export const Health = z.object({
  t: z.number(),
  lag_s: z.number(),
  gpu_ms_asr: z.number(),
  buffer_s: z.number(),
  received_at: z.string(),
});
export type Health = z.infer<typeof Health>;

export const CreateSessionBody = z
  .object({
    url: z.url().optional(),
    file: z.string().min(1).optional(),
    speed: z.number().nonnegative().optional(),
    config: SessionConfig.optional(),
  })
  .refine((body) => (body.url === undefined) !== (body.file === undefined), { message: "exactly one of url or file" });
export type CreateSessionBody = z.infer<typeof CreateSessionBody>;

export const Snapshot = z.object({
  session: Session,
  segments: z.array(Segment),
  health: Health.nullable(),
  seq: z.number(),
});
export type Snapshot = z.infer<typeof Snapshot>;

export const LiveEvent = z.discriminatedUnion("type", [
  z.object({ seq: z.number(), type: z.literal("snapshot"), data: Snapshot }),
  z.object({ seq: z.number(), type: z.literal("segment"), data: Segment }),
  z.object({ seq: z.number(), type: z.literal("health"), data: Health }),
  z.object({ seq: z.number(), type: z.literal("session"), data: Session }),
]);
export type LiveEvent = z.infer<typeof LiveEvent>;
```

- [ ] **Step 5: Run the tests**

Run: `cd backend && pnpm test && pnpm type-check`
Expected: all green.

- [ ] **Step 6: Commit**

```bash
git add backend/src/contracts.ts backend/src/lib/youtube-id.ts backend/test/contracts.test.ts backend/test/youtube-id.test.ts
git commit -m "feat(backend): contracts and youtube id parsing"
```

---

### Task 10: Repositories

**Files:**
- Create: `backend/src/repositories/sessions.ts`, `backend/src/repositories/segments.ts`, `backend/src/repositories/events.ts`, `backend/test/repositories.test.ts`

**Interfaces:**
- Consumes: `Queryable`, contracts, `videoIdFromUrl`.
- Produces:
  - `sessions.create(db, { sourceUrl, sourceFile, config }): Promise<Session>`, `sessions.get(db, id): Promise<Session | null>` (null for a non-uuid too), `sessions.list(db): Promise<Session[]>`, `sessions.markStarted(db, id, { startedAt, models }): Promise<Session>`, `sessions.setStatus(db, id, status): Promise<Session>`
  - `segments.insert(db, sessionId, { t0, t1, text, words }): Promise<Segment>`, `segments.list(db, sessionId, { from?, to?, limit? }): Promise<Segment[]>`, `segments.latest(db, sessionId, n): Promise<Segment[]>` (ascending by t0)
  - `events.append(db, sessionId, seq, type, payload): Promise<void>`, `events.list(db, sessionId): Promise<{ seq, type, payload, received_at }[]>`

- [ ] **Step 1: Write the failing test**

`backend/test/repositories.test.ts`:

```ts
import { afterAll, expect, test } from "vitest";

import { closePool } from "../src/db";
import * as events from "../src/repositories/events";
import * as segments from "../src/repositories/segments";
import * as sessions from "../src/repositories/sessions";
import { inRollback } from "./db";

afterAll(closePool);

const URL = "https://www.youtube.com/watch?v=QB5BNdBFujE";

test("a session is created starting, with its video id derived", async () => {
  await inRollback(async (tx) => {
    const session = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: { speed: 1 } });
    expect(session.status).toBe("starting");
    expect(session.video_id).toBe("QB5BNdBFujE");
    expect(session.config).toEqual({ speed: 1 });
    expect(await sessions.get(tx, session.id)).toEqual(session);
    expect((await sessions.list(tx)).map((s) => s.id)).toContain(session.id);
  });
});

test("get answers null for an unknown or malformed id", async () => {
  await inRollback(async (tx) => {
    expect(await sessions.get(tx, "00000000-0000-0000-0000-000000000000")).toBeNull();
    expect(await sessions.get(tx, "not-a-uuid")).toBeNull();
  });
});

test("markStarted and setStatus move the session through its life", async () => {
  await inRollback(async (tx) => {
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    const live = await sessions.markStarted(tx, created.id, { startedAt: "2026-09-23T10:00:00.000Z", models: { asr: "large-v3" } });
    expect(live.status).toBe("live");
    expect(live.started_at).toBe("2026-09-23T10:00:00.000Z");
    expect(live.models).toEqual({ asr: "large-v3" });
    const stopped = await sessions.setStatus(tx, created.id, "stopped");
    expect(stopped.status).toBe("stopped");
    expect(stopped.stopped_at).not.toBeNull();
  });
});

test("segments insert and list by time range, latest ascending", async () => {
  await inRollback(async (tx) => {
    const session = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    for (const t0 of [0, 5, 10, 15]) {
      await segments.insert(tx, session.id, { t0, t1: t0 + 4, text: `at ${t0}`, words: [{ w: "at", t0, t1: t0 + 1, p: 0.9, speaker_id: null }] });
    }
    expect((await segments.list(tx, session.id, { from: 4, to: 11 })).map((s) => s.t0)).toEqual([5, 10]);
    expect((await segments.latest(tx, session.id, 2)).map((s) => s.t0)).toEqual([10, 15]);
    const [first] = await segments.list(tx, session.id, { limit: 1 });
    expect(first?.words[0]?.speaker_id).toBeNull();
  });
});

test("events append in order and refuse a repeated seq", async () => {
  await inRollback(async (tx) => {
    const session = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    await events.append(tx, session.id, 1, "health", { t: 1 });
    await events.append(tx, session.id, 2, "health", { t: 2 });
    expect((await events.list(tx, session.id)).map((e) => e.seq)).toEqual([1, 2]);
    await expect(events.append(tx, session.id, 2, "health", { t: 3 })).rejects.toThrow(/duplicate key/);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd backend && pnpm test test/repositories.test.ts`
Expected: FAIL, cannot find `../src/repositories/...`

- [ ] **Step 3: Write sessions.ts**

```ts
import { z } from "zod";

import { Session, type SessionStatus } from "../contracts";
import type { Queryable } from "../db";
import { videoIdFromUrl } from "../lib/youtube-id";

interface Row {
  id: string;
  source_url: string | null;
  source_file: string | null;
  status: string;
  started_at: Date | null;
  stopped_at: Date | null;
  config: Record<string, unknown>;
  models: Record<string, string>;
  created_at: Date;
}

const COLUMNS = "id, source_url, source_file, status, started_at, stopped_at, config, models, created_at";

function toSession(row: Row): Session {
  return Session.parse({
    ...row,
    video_id: row.source_url ? videoIdFromUrl(row.source_url) : null,
    started_at: row.started_at?.toISOString() ?? null,
    stopped_at: row.stopped_at?.toISOString() ?? null,
    created_at: row.created_at.toISOString(),
  });
}

export interface NewSession {
  sourceUrl: string | null;
  sourceFile: string | null;
  config: Record<string, unknown>;
}

export async function create(db: Queryable, input: NewSession): Promise<Session> {
  const { rows } = await db.query<Row>(
    `insert into sessions (source_url, source_file, config) values ($1, $2, $3) returning ${COLUMNS}`,
    [input.sourceUrl, input.sourceFile, JSON.stringify(input.config)],
  );
  return toSession(rows[0]!);
}

export async function get(db: Queryable, id: string): Promise<Session | null> {
  // Postgres raises on a malformed uuid literal; a bad id is a 404, not a 500.
  if (!z.uuid().safeParse(id).success) return null;
  const { rows } = await db.query<Row>(`select ${COLUMNS} from sessions where id = $1`, [id]);
  return rows[0] ? toSession(rows[0]) : null;
}

export async function list(db: Queryable): Promise<Session[]> {
  const { rows } = await db.query<Row>(`select ${COLUMNS} from sessions order by created_at desc limit 100`);
  return rows.map(toSession);
}

export async function markStarted(db: Queryable, id: string, input: { startedAt: string; models: Record<string, string> }): Promise<Session> {
  const { rows } = await db.query<Row>(
    `update sessions set status = 'live', started_at = $2, models = $3 where id = $1 returning ${COLUMNS}`,
    [id, input.startedAt, JSON.stringify(input.models)],
  );
  return toSession(rows[0]!);
}

export async function setStatus(db: Queryable, id: string, status: SessionStatus): Promise<Session> {
  const { rows } = await db.query<Row>(
    `update sessions set status = $2, stopped_at = case when $2 = 'stopped' then now() else stopped_at end
     where id = $1 returning ${COLUMNS}`,
    [id, status],
  );
  return toSession(rows[0]!);
}
```

- [ ] **Step 4: Write segments.ts and events.ts**

`backend/src/repositories/segments.ts`:

```ts
import { Segment, type Word } from "../contracts";
import type { Queryable } from "../db";

interface Row {
  id: string;
  session_id: string;
  t0: number;
  t1: number;
  text: string;
  words: Word[];
}

const COLUMNS = "id, session_id, t0, t1, text, words";

function toSegment(row: Row): Segment {
  // bigserial comes back as a string from pg.
  return Segment.parse({ ...row, id: Number(row.id) });
}

export interface NewSegment {
  t0: number;
  t1: number;
  text: string;
  words: Word[];
}

export async function insert(db: Queryable, sessionId: string, input: NewSegment): Promise<Segment> {
  const { rows } = await db.query<Row>(
    `insert into segments (session_id, t0, t1, text, words) values ($1, $2, $3, $4, $5) returning ${COLUMNS}`,
    [sessionId, input.t0, input.t1, input.text, JSON.stringify(input.words)],
  );
  return toSegment(rows[0]!);
}

export async function list(db: Queryable, sessionId: string, range: { from?: number; to?: number; limit?: number }): Promise<Segment[]> {
  const { rows } = await db.query<Row>(
    `select ${COLUMNS} from segments
     where session_id = $1 and t0 >= $2 and t0 <= $3
     order by t0 asc limit $4`,
    [sessionId, range.from ?? 0, range.to ?? Number.MAX_SAFE_INTEGER, range.limit ?? 1000],
  );
  return rows.map(toSegment);
}

export async function latest(db: Queryable, sessionId: string, n: number): Promise<Segment[]> {
  const { rows } = await db.query<Row>(
    `select ${COLUMNS} from (
       select ${COLUMNS} from segments where session_id = $1 order by t0 desc limit $2
     ) recent order by t0 asc`,
    [sessionId, n],
  );
  return rows.map(toSegment);
}
```

`backend/src/repositories/events.ts`:

```ts
import type { Queryable } from "../db";

export interface StoredEvent {
  seq: number;
  type: string;
  payload: unknown;
  received_at: string;
}

export async function append(db: Queryable, sessionId: string, seq: number, type: string, payload: unknown): Promise<void> {
  await db.query("insert into events (session_id, seq, type, payload) values ($1, $2, $3, $4)", [
    sessionId,
    seq,
    type,
    JSON.stringify(payload),
  ]);
}

export async function list(db: Queryable, sessionId: string): Promise<StoredEvent[]> {
  const { rows } = await db.query<{ seq: number; type: string; payload: unknown; received_at: Date }>(
    "select seq, type, payload, received_at from events where session_id = $1 order by seq asc",
    [sessionId],
  );
  return rows.map((row) => ({ ...row, received_at: row.received_at.toISOString() }));
}
```

- [ ] **Step 5: Run the tests**

Run: `cd backend && pnpm test && pnpm type-check`
Expected: all green.

- [ ] **Step 6: Commit**

```bash
git add backend/src/repositories backend/test/repositories.test.ts
git commit -m "feat(backend): session, segment and event repositories"
```

---

### Task 11: Realtime ring and hub

**Files:**
- Create: `backend/src/realtime/ring.ts`, `backend/src/realtime/hub.ts`, `backend/test/ring.test.ts`, `backend/test/hub.test.ts`

**Interfaces:**
- Consumes: `LiveEvent`, `DistributiveOmit`.
- Produces: `createRing<T extends { seq: number }>(capacity): Ring<T>` with `push`, `since(seq): T[] | null`, `lastSeq()`; `createHub(capacity): Hub` with `publish(sessionId, event: DistributiveOmit<LiveEvent, "seq">): LiveEvent`, `subscribe(sessionId, listener): () => void`, `since(sessionId, seq): LiveEvent[] | null`, `lastSeq(sessionId): number`, `latest(sessionId, type): LiveEvent | null`.

- [ ] **Step 1: Write the failing tests**

`backend/test/ring.test.ts`:

```ts
import { expect, test } from "vitest";

import { createRing } from "../src/realtime/ring";

const item = (seq: number) => ({ seq });

test("since returns everything after seq while it is still held", () => {
  const ring = createRing<{ seq: number }>(3);
  [1, 2, 3].forEach((n) => ring.push(item(n)));
  expect(ring.since(0)).toEqual([item(1), item(2), item(3)]);
  expect(ring.since(2)).toEqual([item(3)]);
  expect(ring.since(3)).toEqual([]);
  expect(ring.lastSeq()).toBe(3);
});

test("since returns null when seq is older than the ring", () => {
  const ring = createRing<{ seq: number }>(2);
  [1, 2, 3, 4].forEach((n) => ring.push(item(n)));
  expect(ring.since(1)).toBeNull();
  expect(ring.since(2)).toEqual([item(3), item(4)]);
});

test("an empty ring answers [] for seq 0 and null for anything it never held", () => {
  const ring = createRing<{ seq: number }>(2);
  expect(ring.since(0)).toEqual([]);
  expect(ring.since(5)).toEqual([]);
});
```

`backend/test/hub.test.ts`:

```ts
import { expect, test } from "vitest";

import type { LiveEvent } from "../src/contracts";
import { createHub } from "../src/realtime/hub";

const health = (t: number) => ({
  type: "health" as const,
  data: { t, lag_s: 0, gpu_ms_asr: 0, buffer_s: 0, received_at: "2026-09-23T00:00:00.000Z" },
});

test("publish numbers events per session and delivers to subscribers", () => {
  const hub = createHub(10);
  const seen: LiveEvent[] = [];
  const unsubscribe = hub.subscribe("a", (e) => seen.push(e));
  const first = hub.publish("a", health(1));
  hub.publish("b", health(9));
  const second = hub.publish("a", health(2));
  expect([first.seq, second.seq]).toEqual([1, 2]);
  expect(seen.map((e) => e.seq)).toEqual([1, 2]);
  unsubscribe();
  hub.publish("a", health(3));
  expect(seen).toHaveLength(2);
  expect(hub.lastSeq("a")).toBe(3);
  expect(hub.lastSeq("b")).toBe(1);
});

test("since and latest read the ring", () => {
  const hub = createHub(10);
  hub.publish("a", health(1));
  hub.publish("a", health(2));
  expect(hub.since("a", 1)?.map((e) => e.seq)).toEqual([2]);
  expect(hub.latest("a", "health")?.data).toMatchObject({ t: 2 });
  expect(hub.latest("a", "segment")).toBeNull();
  expect(hub.since("unknown", 0)).toEqual([]);
});

test("a listener that throws does not stop the others", () => {
  const hub = createHub(10);
  const seen: number[] = [];
  hub.subscribe("a", () => {
    throw new Error("boom");
  });
  hub.subscribe("a", (e) => seen.push(e.seq));
  hub.publish("a", health(1));
  expect(seen).toEqual([1]);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd backend && pnpm test test/ring.test.ts test/hub.test.ts`
Expected: FAIL, modules not found

- [ ] **Step 3: Write ring.ts**

```ts
/** The last `capacity` events of one session, so a reconnecting client can catch up without a snapshot. */
export interface Ring<T extends { seq: number }> {
  push(item: T): void;
  /** Everything after `seq`; null when `seq` has already fallen out of the ring. */
  since(seq: number): T[] | null;
  lastSeq(): number;
}

export function createRing<T extends { seq: number }>(capacity: number): Ring<T> {
  const items: T[] = [];
  let last = 0;
  return {
    push(item) {
      items.push(item);
      last = item.seq;
      if (items.length > capacity) items.shift();
    },
    lastSeq: () => last,
    since(seq) {
      if (seq >= last) return [];
      const oldest = items[0];
      if (!oldest || seq < oldest.seq - 1) return null;
      return items.filter((item) => item.seq > seq);
    },
  };
}
```

- [ ] **Step 4: Write hub.ts**

```ts
import type { DistributiveOmit, LiveEvent } from "../contracts";
import { childLogger } from "../lib/logger";
import { createRing, type Ring } from "./ring";

const log = childLogger({ module: "hub" });

export type Listener = (event: LiveEvent) => void;

export interface Hub {
  publish(sessionId: string, event: DistributiveOmit<LiveEvent, "seq">): LiveEvent;
  subscribe(sessionId: string, listener: Listener): () => void;
  since(sessionId: string, seq: number): LiveEvent[] | null;
  lastSeq(sessionId: string): number;
  latest(sessionId: string, type: LiveEvent["type"]): LiveEvent | null;
}

interface Channel {
  ring: Ring<LiveEvent>;
  listeners: Set<Listener>;
  latest: Map<string, LiveEvent>;
}

export function createHub(capacity: number): Hub {
  const channels = new Map<string, Channel>();
  const channel = (id: string): Channel => {
    let found = channels.get(id);
    if (!found) {
      found = { ring: createRing(capacity), listeners: new Set(), latest: new Map() };
      channels.set(id, found);
    }
    return found;
  };
  return {
    publish(sessionId, input) {
      const ch = channel(sessionId);
      const event = { ...input, seq: ch.ring.lastSeq() + 1 } as LiveEvent;
      ch.ring.push(event);
      ch.latest.set(event.type, event);
      for (const listener of ch.listeners) {
        try {
          listener(event);
        } catch (error) {
          // One dead response must not stop delivery to the others.
          log.warn({ err: error instanceof Error ? error.message : String(error), sessionId }, "listener failed");
        }
      }
      return event;
    },
    subscribe(sessionId, listener) {
      const ch = channel(sessionId);
      ch.listeners.add(listener);
      return () => ch.listeners.delete(listener);
    },
    since: (sessionId, seq) => channel(sessionId).ring.since(seq),
    lastSeq: (sessionId) => channel(sessionId).ring.lastSeq(),
    latest: (sessionId, type) => channel(sessionId).latest.get(type) ?? null,
  };
}
```

- [ ] **Step 5: Run the tests**

Run: `cd backend && pnpm test && pnpm type-check`
Expected: all green.

- [ ] **Step 6: Commit**

```bash
git add backend/src/realtime backend/test/ring.test.ts backend/test/hub.test.ts
git commit -m "feat(backend): per-session event ring and hub"
```

---

### Task 12: Speech client, its fake, and the session runner

**Files:**
- Create: `backend/src/ingest/speech-client.ts`, `backend/src/ingest/__fakes__/fake-speech.ts`, `backend/src/ingest/session-runner.ts`, `backend/test/session-runner.test.ts`

**Interfaces:**
- Consumes: repositories, `Hub`, contracts, errors.
- Produces: `SpeechHandlers { onEvent(event: SpeechEvent): Promise<void>; onClose(reason: string): Promise<void> }`, `SpeechLink { close(): void }`, `SpeechConnector = (start: StartMessage, handlers: SpeechHandlers) => Promise<SpeechLink>`, `wsSpeechConnector(url): SpeechConnector`; `fakeSpeech(scripted, { closeAfter })` returning `{ connector, starts, done, emit(event), drop(reason) }`; `createSessionRunner({ db, hub, connect }): SessionRunner` with `start(id): Promise<Session>`, `stop(id): Promise<Session>`, `live(): string[]`.

- [ ] **Step 1: Write the failing test**

`backend/test/session-runner.test.ts`:

```ts
import { afterAll, expect, test } from "vitest";

import type { LiveEvent, SpeechEvent } from "../src/contracts";
import { closePool } from "../src/db";
import { fakeSpeech } from "../src/ingest/__fakes__/fake-speech";
import { createSessionRunner } from "../src/ingest/session-runner";
import { createHub } from "../src/realtime/hub";
import * as events from "../src/repositories/events";
import * as segments from "../src/repositories/segments";
import * as sessions from "../src/repositories/sessions";
import { inRollback } from "./db";

afterAll(closePool);

const URL = "https://www.youtube.com/watch?v=QB5BNdBFujE";

const started: SpeechEvent = {
  type: "session.started",
  session_id: "x",
  started_at: "2026-09-23T10:00:00.000Z",
  source: { url: URL },
  models: { asr: "large-v3" },
  config: {},
};
const segment: SpeechEvent = { type: "asr.segment", t0: 0, t1: 1.2, text: "hello", words: [{ w: "hello", t0: 0, t1: 1.2, p: 0.9 }] };
const health: SpeechEvent = { type: "health", t: 1.2, lag_s: 3, gpu_ms_asr: 500, buffer_s: 0.5 };

test("a live session stores every event, the segment, and publishes in order", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const seen: LiveEvent[] = [];
    const speech = fakeSpeech([started, segment, health, { type: "session.ended", reason: "source_ended", message: "" }]);
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: { speed: 2 } });
    hub.subscribe(created.id, (e) => seen.push(e));

    await runner.start(created.id);
    await speech.done;

    expect(speech.starts[0]).toEqual({ session_id: created.id, url: URL, file: undefined, speed: 2, config: { speed: 2 } });
    expect(seen.map((e) => e.type)).toEqual(["session", "segment", "health", "session"]);
    expect((await events.list(tx, created.id)).map((e) => e.type)).toEqual(["session.started", "asr.segment", "health", "session.ended"]);
    const stored = await segments.list(tx, created.id, {});
    expect(stored[0]?.text).toBe("hello");
    expect(stored[0]?.words[0]?.speaker_id).toBeNull();
    const final = await sessions.get(tx, created.id);
    expect(final?.status).toBe("stopped");
    expect(final?.models).toEqual({ asr: "large-v3" });
    expect(hub.latest(created.id, "health")?.data).toMatchObject({ t: 1.2, lag_s: 3 });
    expect(runner.live()).toEqual([]);
  });
});

test("marks the session degraded when speech closes unexpectedly", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const speech = fakeSpeech([started], { closeAfter: false });
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    await runner.start(created.id);
    await speech.done;
    expect((await sessions.get(tx, created.id))?.status).toBe("live");
    expect(runner.live()).toEqual([created.id]);

    await speech.drop("socket reset");
    expect((await sessions.get(tx, created.id))?.status).toBe("degraded");
    expect(runner.live()).toEqual([]);
  });
});

test("stop closes the link and the session ends stopped, not degraded", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const speech = fakeSpeech([started], { closeAfter: false });
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    await runner.start(created.id);
    await speech.done;
    const stopped = await runner.stop(created.id);
    expect(stopped.status).toBe("stopped");
    await speech.closed;
    expect((await sessions.get(tx, created.id))?.status).toBe("stopped");
  });
});

test("start fails loudly and marks degraded when speech is unreachable", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const runner = createSessionRunner({
      db: tx,
      hub,
      connect: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    await expect(runner.start(created.id)).rejects.toThrow(/ECONNREFUSED/);
    expect((await sessions.get(tx, created.id))?.status).toBe("degraded");
  });
});

test("start of an unknown session is a terminal error", async () => {
  await inRollback(async (tx) => {
    const runner = createSessionRunner({ db: tx, hub: createHub(10), connect: fakeSpeech([]).connector });
    await expect(runner.start("00000000-0000-0000-0000-000000000000")).rejects.toThrow(/not found/);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd backend && pnpm test test/session-runner.test.ts`
Expected: FAIL, modules not found

- [ ] **Step 3: Write speech-client.ts**

```ts
import WebSocket from "ws";

import { SpeechEvent, type StartMessage } from "../contracts";
import { UpstreamError } from "../lib/errors";
import { childLogger } from "../lib/logger";

const log = childLogger({ module: "speech-client" });

export interface SpeechHandlers {
  onEvent(event: SpeechEvent): Promise<void>;
  onClose(reason: string): Promise<void>;
}

export interface SpeechLink {
  close(): void;
}

/** Opens one session on the speech service. Resolves once the start message is on the wire. */
export type SpeechConnector = (start: StartMessage, handlers: SpeechHandlers) => Promise<SpeechLink>;

export function wsSpeechConnector(url: string): SpeechConnector {
  return (start, handlers) =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      // Events are handled strictly in order: a segment must be stored before the health that follows it.
      let chain: Promise<void> = Promise.resolve();
      let opened = false;
      let closed = false;
      const finish = (reason: string) => {
        if (closed) return;
        closed = true;
        chain = chain.then(() => handlers.onClose(reason));
      };

      ws.once("open", () => {
        opened = true;
        ws.send(JSON.stringify(start));
        resolve({ close: () => ws.close() });
      });
      ws.on("error", (error) => {
        if (!opened) {
          reject(new UpstreamError(503, `speech unreachable at ${url}: ${error.message}`, { cause: error, retryable: true }));
          return;
        }
        finish(`error: ${error.message}`);
      });
      ws.on("message", (data) => {
        let json: unknown = null;
        try {
          json = JSON.parse(String(data));
        } catch (error) {
          log.warn({ err: String(error), sessionId: start.session_id }, "speech sent something that is not JSON");
        }
        const parsed = SpeechEvent.safeParse(json);
        if (!parsed.success) {
          log.warn({ sessionId: start.session_id, issue: parsed.error.issues[0]?.message }, "speech event outside the contract");
          return;
        }
        chain = chain
          .then(() => handlers.onEvent(parsed.data))
          .catch((error: unknown) =>
            log.error({ err: error instanceof Error ? error.message : String(error), sessionId: start.session_id }, "event handler failed"),
          );
      });
      ws.once("close", (code) => finish(`close ${code}`));
    });
}
```

- [ ] **Step 4: Write the fake**

`backend/src/ingest/__fakes__/fake-speech.ts`:

```ts
import type { SpeechEvent, StartMessage } from "../../contracts";
import type { SpeechConnector, SpeechHandlers } from "../speech-client";

export interface FakeSpeech {
  connector: SpeechConnector;
  /** Every start message a session sent. */
  starts: StartMessage[];
  /** Resolves once every scripted event has been handled (and the close, when `closeAfter`). */
  done: Promise<void>;
  /** Resolves once the link was closed from either side. */
  closed: Promise<void>;
  /** Pushes one more event through the handlers, after the script. */
  emit(event: SpeechEvent): Promise<void>;
  /** Simulates the speech side going away. */
  drop(reason: string): Promise<void>;
}

export function fakeSpeech(scripted: SpeechEvent[], options: { closeAfter?: boolean } = {}): FakeSpeech {
  const closeAfter = options.closeAfter ?? true;
  const starts: StartMessage[] = [];
  let handlers: SpeechHandlers | null = null;
  let resolveDone!: () => void;
  let resolveClosed!: () => void;
  const done = new Promise<void>((r) => (resolveDone = r));
  const closed = new Promise<void>((r) => (resolveClosed = r));
  let isClosed = false;

  const close = async (reason: string) => {
    if (isClosed || !handlers) return;
    isClosed = true;
    await handlers.onClose(reason);
    resolveClosed();
  };

  const connector: SpeechConnector = async (start, h) => {
    starts.push(start);
    handlers = h;
    setImmediate(async () => {
      for (const event of scripted) await h.onEvent(event);
      if (closeAfter) await close("ended");
      resolveDone();
    });
    return { close: () => void close("close 1000") };
  };

  return {
    connector,
    starts,
    done,
    closed,
    emit: async (event) => {
      if (!handlers) throw new Error("no session connected");
      await handlers.onEvent(event);
    },
    drop: (reason) => close(reason),
  };
}
```

- [ ] **Step 5: Write session-runner.ts**

```ts
import type { Session, SpeechEvent, StartMessage } from "../contracts";
import type { Queryable } from "../db";
import { TerminalError } from "../lib/errors";
import { childLogger } from "../lib/logger";
import type { Hub } from "../realtime/hub";
import * as events from "../repositories/events";
import * as segments from "../repositories/segments";
import * as sessions from "../repositories/sessions";
import type { SpeechConnector, SpeechLink } from "./speech-client";

const log = childLogger({ module: "session-runner" });

export interface SessionRunner {
  start(sessionId: string): Promise<Session>;
  stop(sessionId: string): Promise<Session>;
  live(): string[];
}

/** Persist first, publish second: what the browser sees is always already stored. */
export function createSessionRunner(deps: { db: Queryable; hub: Hub; connect: SpeechConnector }): SessionRunner {
  const { db, hub, connect } = deps;
  const links = new Map<string, SpeechLink>();
  const seqs = new Map<string, number>();

  const publishSession = (session: Session) => hub.publish(session.id, { type: "session", data: session });

  async function handle(sessionId: string, event: SpeechEvent): Promise<void> {
    const seq = (seqs.get(sessionId) ?? 0) + 1;
    seqs.set(sessionId, seq);
    await events.append(db, sessionId, seq, event.type, event);
    switch (event.type) {
      case "session.started": {
        publishSession(await sessions.markStarted(db, sessionId, { startedAt: event.started_at, models: event.models }));
        return;
      }
      case "asr.segment": {
        const words = event.words.map((w) => ({ ...w, speaker_id: null }));
        const stored = await segments.insert(db, sessionId, { t0: event.t0, t1: event.t1, text: event.text, words });
        hub.publish(sessionId, { type: "segment", data: stored });
        return;
      }
      case "health": {
        const { type: _type, ...rest } = event;
        hub.publish(sessionId, { type: "health", data: { ...rest, received_at: new Date().toISOString() } });
        return;
      }
      case "session.ended": {
        links.delete(sessionId);
        if (event.reason === "error") log.error({ sessionId, message: event.message }, "speech ended the session with an error");
        publishSession(await sessions.setStatus(db, sessionId, "stopped"));
        return;
      }
    }
  }

  async function onClose(sessionId: string, reason: string): Promise<void> {
    // A link we removed ourselves (stop, or session.ended) is a clean close; anything else is speech dying.
    if (!links.delete(sessionId)) return;
    log.warn({ sessionId, reason }, "speech closed the socket while the session was live");
    publishSession(await sessions.setStatus(db, sessionId, "degraded"));
  }

  return {
    async start(sessionId) {
      const session = await sessions.get(db, sessionId);
      if (!session) throw new TerminalError(`session ${sessionId} not found`);
      if (links.has(sessionId)) return session;
      const speed = session.config.speed;
      const start: StartMessage = {
        session_id: sessionId,
        url: session.source_url ?? undefined,
        file: session.source_file ?? undefined,
        speed: typeof speed === "number" ? speed : undefined,
        config: session.config,
      };
      try {
        const link = await connect(start, {
          onEvent: (event) => handle(sessionId, event),
          onClose: (reason) => onClose(sessionId, reason),
        });
        links.set(sessionId, link);
      } catch (error) {
        publishSession(await sessions.setStatus(db, sessionId, "degraded"));
        throw error;
      }
      return session;
    },
    async stop(sessionId) {
      const link = links.get(sessionId);
      links.delete(sessionId);
      const session = await sessions.setStatus(db, sessionId, "stopped");
      publishSession(session);
      link?.close();
      return session;
    },
    live: () => [...links.keys()],
  };
}
```

- [ ] **Step 6: Run the tests**

Run: `cd backend && pnpm test && pnpm type-check`
Expected: all green. If `test/session-runner.test.ts` reports the segment published before `session.started` handled, the fake is not awaiting `onEvent`; it must.

- [ ] **Step 7: Commit**

```bash
git add backend/src/ingest backend/test/session-runner.test.ts
git commit -m "feat(backend): speech socket client, fake, and session runner"
```

---

### Task 13: HTTP routes, SSE, app and entrypoint

**Files:**
- Create: `backend/src/auth.ts`, `backend/src/routes/snapshot.ts`, `backend/src/routes/sessions.routes.ts`, `backend/src/routes/events.routes.ts`, `backend/src/app.ts`, `backend/src/index.ts`, `backend/test/app.test.ts`, `backend/test/sse.ts`

**Interfaces:**
- Consumes: everything above.
- Produces: `createApp({ db, hub, runner }): express.Express`; routes `GET /health` (no auth), then under bearer `API_SHARED_SECRET`: `POST /sessions`, `GET /sessions`, `GET /sessions/:id`, `GET /sessions/:id/transcript?from&to`, `POST /sessions/:id/stop`, `GET /sessions/:id/events` (SSE, honours `Last-Event-ID` header or `?after=`). `buildSnapshot(db, hub, session): Promise<Snapshot>`.

- [ ] **Step 1: Write the SSE test helper**

`backend/test/sse.ts`:

```ts
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

import { LiveEvent } from "../src/contracts";

/** Opens the SSE route and returns the first `n` parsed events, then aborts. */
export async function readSse(server: Server, path: string, n: number, headers: Record<string, string> = {}): Promise<LiveEvent[]> {
  const { port } = server.address() as AddressInfo;
  const controller = new AbortController();
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    headers: { authorization: "Bearer test-key", ...headers },
    signal: controller.signal,
  });
  if (!response.ok || !response.body) throw new Error(`SSE ${path} answered ${response.status}`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const out: LiveEvent[] = [];
  while (out.length < n) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => line.slice(6))
        .join("");
      if (data) out.push(LiveEvent.parse(JSON.parse(data)));
    }
  }
  controller.abort();
  return out;
}
```

- [ ] **Step 2: Write the failing app test**

`backend/test/app.test.ts`:

```ts
import type { Server } from "node:http";

import request from "supertest";
import { afterAll, beforeAll, expect, test } from "vitest";

import type { SpeechEvent } from "../src/contracts";
import { createApp } from "../src/app";
import { closePool, getPool } from "../src/db";
import { fakeSpeech } from "../src/ingest/__fakes__/fake-speech";
import { createSessionRunner } from "../src/ingest/session-runner";
import { createHub } from "../src/realtime/hub";
import { readSse } from "./sse";

const URL = "https://www.youtube.com/watch?v=QB5BNdBFujE";
const auth = { authorization: "Bearer test-key" };

const started: SpeechEvent = {
  type: "session.started",
  session_id: "x",
  started_at: "2026-09-23T10:00:00.000Z",
  source: { url: URL },
  models: { asr: "large-v3" },
  config: {},
};
const segmentAt = (t0: number): SpeechEvent => ({ type: "asr.segment", t0, t1: t0 + 1, text: `at ${t0}`, words: [{ w: "at", t0, t1: t0 + 1, p: 1 }] });

const hub = createHub(3);
const speech = fakeSpeech([started, segmentAt(0), segmentAt(5), segmentAt(10), segmentAt(15)], { closeAfter: false });
const runner = createSessionRunner({ db: getPool(), hub, connect: speech.connector });
const app = createApp({ db: getPool(), hub, runner });
let server: Server;

beforeAll(async () => {
  server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
});
afterAll(async () => {
  server.close();
  await closePool();
});

test("GET /health needs no key", async () => {
  const res = await request(app).get("/health");
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ status: "ok", live: [] });
});

test("every other route needs the key", async () => {
  expect((await request(app).get("/sessions")).status).toBe(401);
  expect((await request(app).get("/sessions").set("authorization", "Bearer wrong")).status).toBe(401);
});

test("POST /sessions rejects a body with neither url nor file, and a non-YouTube url", async () => {
  const empty = await request(app).post("/sessions").set(auth).send({});
  expect(empty.status).toBe(400);
  expect(empty.body.error).toMatch(/url or file/);
  const vimeo = await request(app).post("/sessions").set(auth).send({ url: "https://vimeo.com/1" });
  expect(vimeo.status).toBe(400);
  expect(vimeo.body.error).toMatch(/YouTube/);
});

test("GET /sessions/:id answers 404 for an unknown id", async () => {
  const res = await request(app).get("/sessions/00000000-0000-0000-0000-000000000000").set(auth);
  expect(res.status).toBe(404);
});

test("a session lives: create, snapshot, transcript, events with stale Last-Event-ID, stop", async () => {
  const created = await request(app).post("/sessions").set(auth).send({ url: URL });
  expect(created.status).toBe(201);
  const id: string = created.body.id;
  expect(created.body.video_id).toBe("QB5BNdBFujE");
  await speech.done;

  const snapshot = await request(app).get(`/sessions/${id}`).set(auth);
  expect(snapshot.status).toBe(200);
  expect(snapshot.body.session.status).toBe("live");
  expect(snapshot.body.segments.map((s: { t0: number }) => s.t0)).toEqual([0, 5, 10, 15]);
  expect(snapshot.body.seq).toBe(5);

  const transcript = await request(app).get(`/sessions/${id}/transcript?from=4&to=11`).set(auth);
  expect(transcript.body.map((s: { t0: number }) => s.t0)).toEqual([5, 10]);

  // The ring holds 3; seq 1 has fallen out, so the client gets a snapshot first.
  const stale = await readSse(server, `/sessions/${id}/events`, 1, { "last-event-id": "1" });
  expect(stale[0]?.type).toBe("snapshot");

  // seq 3 is still held: only 4 and 5 come back, no snapshot.
  const fresh = await readSse(server, `/sessions/${id}/events`, 2, { "last-event-id": "3" });
  expect(fresh.map((e) => e.seq)).toEqual([4, 5]);

  const listed = await request(app).get("/sessions").set(auth);
  expect(listed.body.map((s: { id: string }) => s.id)).toContain(id);

  const stopped = await request(app).post(`/sessions/${id}/stop`).set(auth);
  expect(stopped.body.status).toBe("stopped");
  expect((await request(app).get("/health")).body.live).toEqual([]);
});
```

Note: unlike the repository tests, this file commits rows to `yt_stream_test` because the runner and the routes run outside any transaction. Every row is keyed by a fresh uuid, so nothing is ever cleared.

- [ ] **Step 3: Run it to verify it fails**

Run: `cd backend && pnpm test test/app.test.ts`
Expected: FAIL, cannot find `../src/app`

- [ ] **Step 4: Write auth.ts and snapshot.ts**

`backend/src/auth.ts`:

```ts
import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

import { config } from "./config";

function equal(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** One shared key, held by the Next.js server. Applied to everything except /health. */
export function requireCaller(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token || !equal(token, config.API_SHARED_SECRET)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}
```

`backend/src/routes/snapshot.ts`:

```ts
import type { Session, Snapshot } from "../contracts";
import type { Queryable } from "../db";
import type { Hub } from "../realtime/hub";
import * as segments from "../repositories/segments";

const SNAPSHOT_SEGMENTS = 200;

/** What a page needs to render before the first live event, stamped with the seq it is current to. */
export async function buildSnapshot(db: Queryable, hub: Hub, session: Session): Promise<Snapshot> {
  const seq = hub.lastSeq(session.id);
  const latestHealth = hub.latest(session.id, "health");
  return {
    session,
    segments: await segments.latest(db, session.id, SNAPSHOT_SEGMENTS),
    health: latestHealth?.type === "health" ? latestHealth.data : null,
    seq,
  };
}
```

- [ ] **Step 5: Write sessions.routes.ts**

```ts
import { Router } from "express";

import { CreateSessionBody } from "../contracts";
import type { Queryable } from "../db";
import type { SessionRunner } from "../ingest/session-runner";
import { videoIdFromUrl } from "../lib/youtube-id";
import type { Hub } from "../realtime/hub";
import * as segments from "../repositories/segments";
import * as sessions from "../repositories/sessions";
import { buildSnapshot } from "./snapshot";

export interface SessionsDeps {
  db: Queryable;
  hub: Hub;
  runner: SessionRunner;
}

export function sessionsRouter({ db, hub, runner }: SessionsDeps): Router {
  const router = Router();

  router.post("/", async (req, res, next) => {
    try {
      const body = CreateSessionBody.safeParse(req.body);
      if (!body.success) {
        res.status(400).json({ error: body.error.issues[0]?.message ?? "invalid body" });
        return;
      }
      if (body.data.url && !videoIdFromUrl(body.data.url)) {
        res.status(400).json({ error: "not a YouTube video URL" });
        return;
      }
      const config = { ...(body.data.config ?? {}), ...(body.data.speed !== undefined ? { speed: body.data.speed } : {}) };
      const created = await sessions.create(db, { sourceUrl: body.data.url ?? null, sourceFile: body.data.file ?? null, config });
      res.status(201).json(await runner.start(created.id));
    } catch (error) {
      next(error);
    }
  });

  router.get("/", async (_req, res, next) => {
    try {
      res.json(await sessions.list(db));
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id", async (req, res, next) => {
    try {
      const session = await sessions.get(db, req.params.id);
      if (!session) {
        res.status(404).json({ error: "session not found" });
        return;
      }
      res.json(await buildSnapshot(db, hub, session));
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id/transcript", async (req, res, next) => {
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
      res.json(await segments.list(db, session.id, { from, to }));
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/stop", async (req, res, next) => {
    try {
      const session = await sessions.get(db, req.params.id);
      if (!session) {
        res.status(404).json({ error: "session not found" });
        return;
      }
      res.json(await runner.stop(session.id));
    } catch (error) {
      next(error);
    }
  });

  return router;
}
```

- [ ] **Step 6: Write events.routes.ts**

```ts
import { Router } from "express";

import type { LiveEvent } from "../contracts";
import type { Queryable } from "../db";
import type { Hub } from "../realtime/hub";
import * as sessions from "../repositories/sessions";
import { buildSnapshot } from "./snapshot";

const KEEPALIVE_MS = 15_000;

/**
 * GET /sessions/:id/events. Catches the client up from Last-Event-ID (or ?after=) out of
 * the ring; when that seq has fallen out, sends a snapshot instead, then streams live.
 */
export function eventsRouter({ db, hub }: { db: Queryable; hub: Hub }): Router {
  const router = Router();

  router.get("/:id/events", async (req, res, next) => {
    try {
      const session = await sessions.get(db, req.params.id);
      if (!session) {
        res.status(404).json({ error: "session not found" });
        return;
      }
      res.status(200).set({
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.flushHeaders();
      const write = (event: LiveEvent) => res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);

      // Subscribe before reading the ring so nothing published in between is lost.
      let ready = false;
      const pending: LiveEvent[] = [];
      const unsubscribe = hub.subscribe(session.id, (event) => (ready ? write(event) : pending.push(event)));

      const afterRaw = req.headers["last-event-id"] ?? req.query.after;
      const after = typeof afterRaw === "string" ? Number(afterRaw) : NaN;
      const backlog = Number.isFinite(after) ? hub.since(session.id, after) : null;
      let current: number;
      if (backlog === null) {
        const snapshot = await buildSnapshot(db, hub, session);
        current = snapshot.seq;
        write({ seq: snapshot.seq, type: "snapshot", data: snapshot });
      } else {
        backlog.forEach(write);
        current = backlog.at(-1)?.seq ?? after;
      }
      ready = true;
      pending.filter((event) => event.seq > current).forEach(write);

      const keepalive = setInterval(() => res.write(": ping\n\n"), KEEPALIVE_MS);
      req.on("close", () => {
        clearInterval(keepalive);
        unsubscribe();
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
```

- [ ] **Step 7: Write app.ts and index.ts**

`backend/src/app.ts`:

```ts
import express, { type NextFunction, type Request, type Response } from "express";

import { requireCaller } from "./auth";
import type { Queryable } from "./db";
import type { SessionRunner } from "./ingest/session-runner";
import { RetryableError, TerminalError, UpstreamError } from "./lib/errors";
import { childLogger } from "./lib/logger";
import type { Hub } from "./realtime/hub";
import { eventsRouter } from "./routes/events.routes";
import { sessionsRouter } from "./routes/sessions.routes";

const log = childLogger({ module: "api" });

export interface AppDeps {
  db: Queryable;
  hub: Hub;
  runner: SessionRunner;
}

export function createApp(deps: AppDeps): express.Express {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  // Unauthenticated: the compose healthcheck has no key.
  app.get("/health", async (_req, res) => {
    try {
      await deps.db.query("select 1");
      res.json({ status: "ok", live: deps.runner.live() });
    } catch (error) {
      res.status(503).json({ status: "down", error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.use(requireCaller);
  app.use("/sessions", sessionsRouter(deps));
  app.use("/sessions", eventsRouter(deps));

  app.use(
    // Four parameters are what make Express treat this as an error handler.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    (error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      if (error instanceof UpstreamError) {
        res.status(error.status).json({ error: error.message, retryable: error.retryable });
        return;
      }
      if (error instanceof TerminalError) {
        res.status(400).json({ error: error.message });
        return;
      }
      if (error instanceof RetryableError) {
        res.status(503).json({ error: error.message, retryable: true });
        return;
      }
      log.error({ err: error instanceof Error ? error.stack : String(error) }, "unhandled");
      res.status(500).json({ error: "internal error" });
    },
  );

  return app;
}
```

`backend/src/index.ts`:

```ts
import { createApp } from "./app";
import { config } from "./config";
import { closePool, getPool } from "./db";
import { createSessionRunner } from "./ingest/session-runner";
import { wsSpeechConnector } from "./ingest/speech-client";
import { childLogger } from "./lib/logger";
import { createHub } from "./realtime/hub";

const log = childLogger({ module: "api" });

const db = getPool();
const hub = createHub(config.SSE_RING_CAPACITY);
const runner = createSessionRunner({ db, hub, connect: wsSpeechConnector(config.SPEECH_URL) });
const app = createApp({ db, hub, runner });

const server = app.listen(config.PORT, () => log.info({ port: config.PORT, speech: config.SPEECH_URL }, "api listening"));

async function shutdown(): Promise<void> {
  try {
    server.close();
    await closePool();
  } catch (error) {
    log.error({ err: error instanceof Error ? error.message : String(error) }, "shutdown failed");
  }
}

process.once("SIGTERM", () => void shutdown().then(() => process.exit(0)));
process.once("SIGINT", () => void shutdown().then(() => process.exit(0)));
```

- [ ] **Step 8: Run the tests**

Run: `cd backend && pnpm test && pnpm type-check`
Expected: all green. If the stale Last-Event-ID assertion sees seq 2 instead of a snapshot, check the ring: with capacity 3 and 5 events it holds 3, 4, 5, so `since(1)` must be null.

- [ ] **Step 9: Run it for real against the box**

With the tunnel from Task 7 open and `.env` filled in:

```bash
cd backend && pnpm dev
curl -s -X POST 127.0.0.1:8092/sessions -H "authorization: Bearer $API_SHARED_SECRET" -H "content-type: application/json" \
  -d '{"url":"https://www.youtube.com/watch?v=QB5BNdBFujE"}'
# then, with the id it printed:
curl -N 127.0.0.1:8092/sessions/<id>/events -H "authorization: Bearer $API_SHARED_SECRET"
```

Expected: a `snapshot` frame, then `session` (live), then `segment` frames with Bloomberg text within about a minute, `health` frames between them. Stop with `POST /sessions/<id>/stop`.

- [ ] **Step 10: Commit**

```bash
git add backend/src/auth.ts backend/src/routes backend/src/app.ts backend/src/index.ts backend/test/app.test.ts backend/test/sse.ts
git commit -m "feat(backend): sessions api, sse events and entrypoint"
```

---

### Task 14: Frontend scaffold and the API layer

**Files:**
- Create: `frontend/package.json`, `frontend/tsconfig.json`, `frontend/next.config.ts`, `frontend/postcss.config.mjs`, `frontend/eslint.config.mjs`, `frontend/vitest.config.mts`, `frontend/.env.example`, `frontend/app/layout.tsx`, `frontend/app/globals.css`, `frontend/lib/api/transport.ts`, `frontend/lib/api/schemas.ts`, `frontend/lib/api/sessions.ts`, `frontend/lib/api-client.ts`, `frontend/lib/api/sessions.test.ts`

**Interfaces:**
- Consumes: the backend routes of Task 13.
- Produces: zod mirrors `Word`, `Session`, `Segment`, `Health`, `Snapshot`, `LiveEvent` in `lib/api/schemas.ts` (pure, safe to import from client components); `listSessions()`, `getSnapshot(id): Promise<Snapshot | null>`, `createSession(url): Promise<Session>`, `stopSession(id): Promise<Session>`, `streamEvents(id, after: number | null, signal): Promise<Response>`, all server-side only, re-exported from `lib/api-client.ts`. Env: `BACKEND_URL`, `API_SHARED_SECRET`.

Before writing: run `pnpm install` first, then read `node_modules/next/dist/docs/` for route handlers, server actions, `PageProps`, `RouteContext` and `params` as a Promise. Do not write from memory.

- [ ] **Step 1: Write the package and config files**

`frontend/package.json`:

```json
{
  "name": "yt-stream-frontend",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "dev": "next dev",
    "build": "next build",
    "start": "next start",
    "lint": "eslint",
    "type-check": "next typegen && tsc --noEmit",
    "test": "vitest run"
  },
  "dependencies": {
    "next": "16.3.0",
    "react": "19.2.8",
    "react-dom": "19.2.8",
    "swr": "^2.5.1",
    "zod": "^4.6.5"
  },
  "devDependencies": {
    "@tailwindcss/postcss": "^4",
    "@types/node": "^20",
    "@types/react": "^19",
    "@types/react-dom": "^19",
    "eslint": "^9",
    "eslint-config-next": "16.3.0",
    "tailwindcss": "^4",
    "typescript": "^5",
    "vitest": "^5.0.1"
  },
  "packageManager": "pnpm@11.20.0"
}
```

`frontend/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2017",
    "lib": ["dom", "dom.iterable", "esnext"],
    "allowJs": true,
    "skipLibCheck": true,
    "strict": true,
    "noEmit": true,
    "esModuleInterop": true,
    "module": "esnext",
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "isolatedModules": true,
    "jsx": "react-jsx",
    "incremental": true,
    "plugins": [{ "name": "next" }],
    "paths": { "@/*": ["./*"] }
  },
  "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts", ".next/dev/types/**/*.ts"],
  "exclude": ["node_modules"]
}
```

`frontend/next.config.ts`:

```ts
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // localhost and 127.0.0.1 are different origins to the dev server; allow both.
  allowedDevOrigins: ["localhost", "127.0.0.1"],
};

export default nextConfig;
```

`frontend/postcss.config.mjs`:

```js
const config = { plugins: { "@tailwindcss/postcss": {} } };
export default config;
```

`frontend/eslint.config.mjs`:

```js
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"]),
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: { "max-lines": ["error", { max: 200, skipBlankLines: false, skipComments: false }] },
  },
  { files: ["**/*.test.ts", "**/*.test.tsx"], rules: { "max-lines": "off" } },
]);
```

`frontend/vitest.config.mts`:

```ts
import { defineConfig } from "vitest/config";

/** Pure helpers only. Rendering is checked by looking at the page. */
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: { include: ["{app,components,lib}/**/*.test.ts"], environment: "node" },
});
```

`frontend/.env.example`:

```
# Copy to .env.local. Server-side only; never NEXT_PUBLIC_.
BACKEND_URL=http://127.0.0.1:8092
API_SHARED_SECRET=CHANGE_ME
```

- [ ] **Step 2: Write layout and globals.css**

`frontend/app/globals.css`:

```css
@import "tailwindcss";

/* One dark ground, one amber accent, three states. Nothing else declares a colour. */
:root {
  color-scheme: dark;
  --bg: #0b0e13;
  --panel: #11151c;
  --panel-raised: #171c25;
  --line: #222a36;
  --ink: #e6e9ef;
  --ink-dim: #8b94a3;
  --ink-faint: #5a6372;
  --accent: #f5a524;
  --live: #22c55e;
  --warn: #f59e0b;
  --bad: #ef4444;
}

@theme inline {
  --color-bg: var(--bg);
  --color-panel: var(--panel);
  --color-panel-raised: var(--panel-raised);
  --color-line: var(--line);
  --color-ink: var(--ink);
  --color-ink-dim: var(--ink-dim);
  --color-ink-faint: var(--ink-faint);
  --color-accent: var(--accent);
  --color-live: var(--live);
  --color-warn: var(--warn);
  --color-bad: var(--bad);
  --font-mono: var(--font-jetbrains), ui-monospace, monospace;
}

html,
body {
  background: var(--bg);
  color: var(--ink);
  height: 100%;
}
```

`frontend/app/layout.tsx`:

```tsx
import type { Metadata } from "next";
import { JetBrains_Mono } from "next/font/google";

import "./globals.css";

const jetbrains = JetBrains_Mono({ variable: "--font-jetbrains", subsets: ["latin"], weight: ["400", "500"], display: "swap" });

export const metadata: Metadata = { title: "yt-stream", description: "Live stream ingestor." };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={jetbrains.variable}>
      <body className="min-h-full font-mono text-sm antialiased">{children}</body>
    </html>
  );
}
```

- [ ] **Step 3: Write the failing schema test**

`frontend/lib/api/sessions.test.ts`:

```ts
import { expect, test } from "vitest";

import { LiveEvent, Session, Snapshot } from "./schemas";

const session = {
  id: "3f1d2e6a-0000-4000-8000-000000000001",
  source_url: "https://www.youtube.com/watch?v=QB5BNdBFujE",
  source_file: null,
  video_id: "QB5BNdBFujE",
  status: "live",
  started_at: "2026-09-23T10:00:00.000Z",
  stopped_at: null,
  config: {},
  models: { asr: "large-v3" },
  created_at: "2026-09-23T09:59:00.000Z",
};

test("Session mirrors the backend contract", () => {
  expect(Session.parse(session).video_id).toBe("QB5BNdBFujE");
  expect(Session.safeParse({ ...session, status: "paused" }).success).toBe(false);
});

test("Snapshot and LiveEvent parse a segment", () => {
  const segment = { id: 1, session_id: session.id, t0: 0, t1: 1, text: "hi", words: [{ w: "hi", t0: 0, t1: 1, p: 0.9, speaker_id: null }] };
  expect(Snapshot.parse({ session, segments: [segment], health: null, seq: 0 }).segments).toHaveLength(1);
  const event = LiveEvent.parse({ seq: 2, type: "segment", data: segment });
  expect(event.type === "segment" && event.data.text).toBe("hi");
});
```

- [ ] **Step 4: Run it to verify it fails**

Run: `cd frontend && pnpm install && pnpm test`
Expected: FAIL, cannot find `./sessions`

- [ ] **Step 5: Write transport.ts**

`frontend/lib/api/transport.ts`:

```ts
import type { z } from "zod";

/**
 * How the frontend reaches the backend, and nothing about what it asks for.
 * Server-side only: the shared secret must never reach the browser, so nothing
 * under components/ may import this. Pages, route handlers and server actions do.
 */
function config(): { baseUrl: string; secret: string } {
  const baseUrl = process.env.BACKEND_URL;
  const secret = process.env.API_SHARED_SECRET;
  if (!baseUrl) throw new Error("BACKEND_URL is not set");
  if (!secret) throw new Error("API_SHARED_SECRET is not set");
  return { baseUrl: baseUrl.replace(/\/+$/, ""), secret };
}

export async function request(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { baseUrl, secret } = config();
  const { timeoutMs = 15_000, headers, signal, ...rest } = init;
  return fetch(`${baseUrl}${path}`, {
    ...rest,
    headers: {
      authorization: `Bearer ${secret}`,
      "content-type": "application/json",
      // A free ngrok tunnel answers an HTML interstitial to what looks like a browser; this turns it off.
      "ngrok-skip-browser-warning": "1",
      ...(headers as Record<string, string> | undefined),
    },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
}

/** Every response goes through this: a drifted field fails here, named, not in a component as undefined. */
export async function parseAs<T>(schema: z.ZodType<T>, response: Response, what: string): Promise<T> {
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw new Error(`${what} answered outside the contract at ${issue?.path.join(".") || "(root)"}: ${issue?.message}`);
  }
  return parsed.data;
}

export class BackendError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "BackendError";
  }
}

export async function refusalMessage(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  const message = typeof body === "object" && body !== null ? (body as { error?: unknown }).error : undefined;
  return typeof message === "string" ? message : `Backend returned ${response.status}`;
}

export async function get<T>(schema: z.ZodType<T>, path: string): Promise<T> {
  const response = await request(path);
  if (!response.ok) throw new BackendError(await refusalMessage(response), response.status);
  return parseAs(schema, response, `GET ${path}`);
}
```

- [ ] **Step 6: Write schemas.ts, sessions.ts and api-client.ts**

`frontend/lib/api/schemas.ts` holds only zod, so client components may import it; `transport.ts` is never reachable from a component.

```ts
import { z } from "zod";

/** Mirrored by hand from backend/src/contracts.ts. Change both or neither. */
export const Word = z.object({ w: z.string(), t0: z.number(), t1: z.number(), p: z.number(), speaker_id: z.string().nullable() });
export type Word = z.infer<typeof Word>;

export const SessionStatus = z.enum(["starting", "live", "degraded", "stopped"]);
export type SessionStatus = z.infer<typeof SessionStatus>;

export const Session = z.object({
  id: z.string(),
  source_url: z.string().nullable(),
  source_file: z.string().nullable(),
  video_id: z.string().nullable(),
  status: SessionStatus,
  started_at: z.string().nullable(),
  stopped_at: z.string().nullable(),
  config: z.record(z.string(), z.unknown()),
  models: z.record(z.string(), z.string()),
  created_at: z.string(),
});
export type Session = z.infer<typeof Session>;

export const Segment = z.object({ id: z.number(), session_id: z.string(), t0: z.number(), t1: z.number(), text: z.string(), words: z.array(Word) });
export type Segment = z.infer<typeof Segment>;

export const Health = z.object({ t: z.number(), lag_s: z.number(), gpu_ms_asr: z.number(), buffer_s: z.number(), received_at: z.string() });
export type Health = z.infer<typeof Health>;

export const Snapshot = z.object({ session: Session, segments: z.array(Segment), health: Health.nullable(), seq: z.number() });
export type Snapshot = z.infer<typeof Snapshot>;

export const LiveEvent = z.discriminatedUnion("type", [
  z.object({ seq: z.number(), type: z.literal("snapshot"), data: Snapshot }),
  z.object({ seq: z.number(), type: z.literal("segment"), data: Segment }),
  z.object({ seq: z.number(), type: z.literal("health"), data: Health }),
  z.object({ seq: z.number(), type: z.literal("session"), data: Session }),
]);
export type LiveEvent = z.infer<typeof LiveEvent>;
```

`frontend/lib/api/sessions.ts`:

```ts
import { z } from "zod";

import { Session, Snapshot } from "./schemas";
import { BackendError, get, parseAs, refusalMessage, request } from "./transport";

export * from "./schemas";

export function listSessions(): Promise<Session[]> {
  return get(z.array(Session), "/sessions");
}

export async function getSnapshot(id: string): Promise<Snapshot | null> {
  const response = await request(`/sessions/${encodeURIComponent(id)}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new BackendError(await refusalMessage(response), response.status);
  return parseAs(Snapshot, response, "GET /sessions/:id");
}

export async function createSession(url: string): Promise<Session> {
  const response = await request("/sessions", { method: "POST", body: JSON.stringify({ url }), timeoutMs: 30_000 });
  if (!response.ok) throw new BackendError(await refusalMessage(response), response.status);
  return parseAs(Session, response, "POST /sessions");
}

export async function stopSession(id: string): Promise<Session> {
  const response = await request(`/sessions/${encodeURIComponent(id)}/stop`, { method: "POST" });
  if (!response.ok) throw new BackendError(await refusalMessage(response), response.status);
  return parseAs(Session, response, "POST /sessions/:id/stop");
}

/** The SSE stream, unread: the route handler hands the body to the browser. */
export function streamEvents(id: string, after: number | null, signal: AbortSignal): Promise<Response> {
  const query = after === null ? "" : `?after=${after}`;
  return request(`/sessions/${encodeURIComponent(id)}/events${query}`, { signal, timeoutMs: 24 * 60 * 60 * 1000 });
}
```

`frontend/lib/api-client.ts`:

```ts
/** The frontend's only door to the backend. Server-side only. One resource per file under lib/api/. */
export * from "./api/sessions";
```

- [ ] **Step 7: Run the tests and type-check**

Run: `cd frontend && pnpm test && pnpm type-check`
Expected: green. `next typegen` needs an `app/` with at least the layout, which exists.

- [ ] **Step 8: Commit**

```bash
git add frontend/package.json frontend/pnpm-lock.yaml frontend/tsconfig.json frontend/next.config.ts frontend/postcss.config.mjs frontend/eslint.config.mjs frontend/vitest.config.mts frontend/.env.example frontend/app frontend/lib
git commit -m "feat(frontend): scaffold and typed api layer"
```

---

### Task 15: Session state, formatting, and the live stream hook

**Files:**
- Create: `frontend/lib/session-state.ts`, `frontend/lib/session-state.test.ts`, `frontend/lib/format.ts`, `frontend/lib/format.test.ts`, `frontend/components/session/use-session-stream.ts`

**Interfaces:**
- Consumes: `Snapshot`, `LiveEvent`, `Segment`, `Health`, `Session` from `lib/api/sessions`.
- Produces: `SessionState { session, segments, health, seq, connection: "connecting" | "open" | "closed" }`, `initialState(snapshot)`, `applyEvent(state, event)`, `setConnection(state, value)`; `formatT(seconds): string`, `wallTime(startedAt: string | null, t: number): string | null`; `useSessionStream(snapshot): SessionState`.

- [ ] **Step 1: Write the failing tests**

`frontend/lib/format.test.ts`:

```ts
import { expect, test } from "vitest";

import { formatT, wallTime } from "./format";

test.each([
  [0, "00:00"],
  [5.4, "00:05"],
  [65, "01:05"],
  [3599.9, "59:59"],
  [3600, "1:00:00"],
  [37230, "10:20:30"],
])("formatT(%s) = %s", (seconds, expected) => {
  expect(formatT(seconds)).toBe(expected);
});

test("wallTime adds stream seconds to the start, or is null without one", () => {
  expect(wallTime(null, 10)).toBeNull();
  const iso = wallTime("2026-09-23T10:00:00.000Z", 90.4);
  expect(iso).toBe(new Date("2026-09-23T10:01:30.400Z").toLocaleTimeString([], { hour12: false }));
});
```

`frontend/lib/session-state.test.ts`:

```ts
import { expect, test } from "vitest";

import type { Segment, Snapshot } from "./api/schemas";
import { applyEvent, initialState, setConnection } from "./session-state";

const session: Snapshot["session"] = {
  id: "s",
  source_url: null,
  source_file: "x.wav",
  video_id: null,
  status: "live",
  started_at: null,
  stopped_at: null,
  config: {},
  models: {},
  created_at: "2026-09-23T00:00:00.000Z",
};
const seg = (id: number, t0: number, text = "x"): Segment => ({ id, session_id: "s", t0, t1: t0 + 1, text, words: [] });
const snapshot: Snapshot = { session, segments: [seg(1, 0), seg(2, 5)], health: null, seq: 2 };

test("initial state comes from the snapshot, connecting", () => {
  const state = initialState(snapshot);
  expect(state.segments.map((s) => s.id)).toEqual([1, 2]);
  expect(state.connection).toBe("connecting");
  expect(state.seq).toBe(2);
});

test("a segment is inserted in time order and replaced by id", () => {
  let state = initialState(snapshot);
  state = applyEvent(state, { seq: 3, type: "segment", data: seg(3, 2.5) });
  expect(state.segments.map((s) => s.t0)).toEqual([0, 2.5, 5]);
  state = applyEvent(state, { seq: 4, type: "segment", data: seg(3, 2.5, "corrected") });
  expect(state.segments).toHaveLength(3);
  expect(state.segments[1]?.text).toBe("corrected");
  expect(state.seq).toBe(4);
});

test("health and session events replace their slot", () => {
  let state = initialState(snapshot);
  state = applyEvent(state, { seq: 3, type: "health", data: { t: 1, lag_s: 2, gpu_ms_asr: 3, buffer_s: 4, received_at: "now" } });
  expect(state.health?.lag_s).toBe(2);
  state = applyEvent(state, { seq: 4, type: "session", data: { ...session, status: "degraded" } });
  expect(state.session.status).toBe("degraded");
});

test("a snapshot event replaces everything but the connection", () => {
  let state = setConnection(initialState(snapshot), "open");
  state = applyEvent(state, { seq: 9, type: "snapshot", data: { ...snapshot, segments: [seg(7, 30)], seq: 9 } });
  expect(state.segments.map((s) => s.id)).toEqual([7]);
  expect(state.seq).toBe(9);
  expect(state.connection).toBe("open");
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `cd frontend && pnpm test`
Expected: FAIL, modules not found

- [ ] **Step 3: Write format.ts**

```ts
/** Stream seconds as mm:ss, or h:mm:ss past an hour. */
export function formatT(seconds: number): string {
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const mmss = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return h > 0 ? `${h}:${mmss}` : mmss;
}

/** Local wall-clock time of a stream instant, from the session's start. Null before the session started. */
export function wallTime(startedAt: string | null, t: number): string | null {
  if (!startedAt) return null;
  return new Date(new Date(startedAt).getTime() + t * 1000).toLocaleTimeString([], { hour12: false });
}
```

- [ ] **Step 4: Write session-state.ts**

```ts
import type { Health, LiveEvent, Segment, Session, Snapshot } from "./api/schemas";

export type Connection = "connecting" | "open" | "closed";

export interface SessionState {
  session: Session;
  segments: Segment[];
  health: Health | null;
  seq: number;
  connection: Connection;
}

export function initialState(snapshot: Snapshot): SessionState {
  return { session: snapshot.session, segments: snapshot.segments, health: snapshot.health, seq: snapshot.seq, connection: "connecting" };
}

function upsert(segments: Segment[], segment: Segment): Segment[] {
  const without = segments.filter((s) => s.id !== segment.id);
  const at = without.findIndex((s) => s.t0 > segment.t0);
  if (at === -1) return [...without, segment];
  return [...without.slice(0, at), segment, ...without.slice(at)];
}

export function applyEvent(state: SessionState, event: LiveEvent): SessionState {
  const seq = Math.max(state.seq, event.seq);
  switch (event.type) {
    case "snapshot":
      return { ...initialState(event.data), seq: Math.max(seq, event.data.seq), connection: state.connection };
    case "segment":
      return { ...state, seq, segments: upsert(state.segments, event.data) };
    case "health":
      return { ...state, seq, health: event.data };
    case "session":
      return { ...state, seq, session: event.data };
  }
}

export function setConnection(state: SessionState, connection: Connection): SessionState {
  return { ...state, connection };
}
```

- [ ] **Step 5: Run the tests**

Run: `cd frontend && pnpm test`
Expected: all green.

- [ ] **Step 6: Write the hook**

`frontend/components/session/use-session-stream.ts`:

```ts
"use client";

import { useEffect, useReducer } from "react";

import { LiveEvent, type Snapshot } from "@/lib/api/schemas";
import { applyEvent, initialState, setConnection, type Connection, type SessionState } from "@/lib/session-state";

type Action = { kind: "event"; event: LiveEvent } | { kind: "connection"; value: Connection };

function reduce(state: SessionState, action: Action): SessionState {
  return action.kind === "event" ? applyEvent(state, action.event) : setConnection(state, action.value);
}

const TYPES = ["snapshot", "segment", "health", "session"] as const;

/**
 * One EventSource per page. The browser reconnects on its own and sends
 * Last-Event-ID, which the route handler forwards, so a short drop replays
 * from the ring and a long one gets a fresh snapshot.
 */
export function useSessionStream(snapshot: Snapshot): SessionState {
  const [state, dispatch] = useReducer(reduce, snapshot, initialState);

  useEffect(() => {
    const source = new EventSource(`/api/sessions/${encodeURIComponent(snapshot.session.id)}/events?after=${snapshot.seq}`);
    const onEvent = (message: MessageEvent<string>) => {
      let json: unknown = null;
      try {
        json = JSON.parse(message.data);
      } catch {
        json = null;
      }
      const parsed = LiveEvent.safeParse(json);
      if (!parsed.success) {
        console.warn("event outside the contract", parsed.error.issues[0]);
        return;
      }
      dispatch({ kind: "event", event: parsed.data });
    };
    for (const type of TYPES) source.addEventListener(type, onEvent);
    source.onopen = () => dispatch({ kind: "connection", value: "open" });
    source.onerror = () => dispatch({ kind: "connection", value: source.readyState === EventSource.CLOSED ? "closed" : "connecting" });
    return () => source.close();
  }, [snapshot.session.id, snapshot.seq]);

  return state;
}
```

- [ ] **Step 7: Type-check and commit**

Run: `cd frontend && pnpm type-check && pnpm lint`
Expected: clean.

```bash
git add frontend/lib/session-state.ts frontend/lib/session-state.test.ts frontend/lib/format.ts frontend/lib/format.test.ts frontend/components/session/use-session-stream.ts
git commit -m "feat(frontend): session state, formatting and the live stream hook"
```

---

### Task 16: Pages and panels

**Files:**
- Create: `frontend/app/page.tsx`, `frontend/app/actions/sessions.ts`, `frontend/app/session/[id]/page.tsx`, `frontend/app/api/sessions/[id]/events/route.ts`, `frontend/components/session/session-view.tsx`, `frontend/components/session/video-embed.tsx`, `frontend/components/session/transcript.tsx`, `frontend/components/session/status-bar.tsx`

**Interfaces:**
- Consumes: `lib/api-client.ts`, `useSessionStream`, `formatT`, `wallTime`.
- Produces: the home page (session list plus URL form), the session page, the SSE proxy route.

Read `node_modules/next/dist/docs/` on server actions, route handlers and `PageProps` / `RouteContext` before this task. `params` and `searchParams` are Promises.

- [ ] **Step 1: Write the server action**

`frontend/app/actions/sessions.ts`:

```ts
"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

import { createSession, stopSession } from "@/lib/api-client";

export async function startSession(formData: FormData): Promise<void> {
  const url = formData.get("url");
  if (typeof url !== "string" || url.trim() === "") redirect(`/?error=${encodeURIComponent("Paste a YouTube URL")}`);
  let id: string;
  try {
    id = (await createSession(url.trim())).id;
  } catch (error) {
    redirect(`/?error=${encodeURIComponent(error instanceof Error ? error.message : "Could not start the session")}`);
  }
  redirect(`/session/${id}`);
}

export async function stopSessionAction(formData: FormData): Promise<void> {
  const id = formData.get("id");
  if (typeof id !== "string") return;
  await stopSession(id);
  revalidatePath(`/session/${id}`);
}
```

- [ ] **Step 2: Write the SSE proxy route**

`frontend/app/api/sessions/[id]/events/route.ts`:

```ts
import { streamEvents } from "@/lib/api-client";

/** The backend's stream handed straight to the browser, body unread. Last-Event-ID from a reconnect is forwarded as ?after. */
export const maxDuration = 300;

export async function GET(request: Request, ctx: RouteContext<"/api/sessions/[id]/events">) {
  const { id } = await ctx.params;
  const afterRaw = request.headers.get("last-event-id") ?? new URL(request.url).searchParams.get("after");
  const after = afterRaw !== null && Number.isFinite(Number(afterRaw)) ? Number(afterRaw) : null;
  const upstream = await streamEvents(id, after, request.signal);
  if (!upstream.ok || !upstream.body) {
    return Response.json({ error: `The event stream answered ${upstream.status}.` }, { status: upstream.status === 404 ? 404 : 502 });
  }
  return new Response(upstream.body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
```

- [ ] **Step 3: Write the home page**

`frontend/app/page.tsx`:

```tsx
import Link from "next/link";

import { startSession } from "@/app/actions/sessions";
import { listSessions } from "@/lib/api-client";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: PageProps<"/">) {
  const { error } = await searchParams;
  const sessions = await listSessions();
  return (
    <main className="mx-auto max-w-3xl p-6">
      <h1 className="mb-6 text-lg text-accent">yt-stream</h1>
      <form action={startSession} className="mb-2 flex gap-2">
        <input
          name="url"
          placeholder="https://www.youtube.com/watch?v=..."
          className="flex-1 rounded border border-line bg-panel px-3 py-2 text-ink placeholder:text-ink-faint"
        />
        <button type="submit" className="rounded bg-accent px-4 py-2 text-bg">
          Ingest
        </button>
      </form>
      {typeof error === "string" && <p className="mb-4 text-bad">{error}</p>}
      <ul className="divide-y divide-line border-y border-line">
        {sessions.map((s) => (
          <li key={s.id} className="flex items-center justify-between py-2">
            <Link href={`/session/${s.id}`} className="text-ink hover:text-accent">
              {s.video_id ?? s.source_file ?? s.id}
            </Link>
            <span className="text-ink-dim">
              {s.status} · {new Date(s.created_at).toLocaleString()}
            </span>
          </li>
        ))}
        {sessions.length === 0 && <li className="py-2 text-ink-dim">No sessions yet.</li>}
      </ul>
    </main>
  );
}
```

- [ ] **Step 4: Write the session page and view**

`frontend/app/session/[id]/page.tsx`:

```tsx
import { notFound } from "next/navigation";

import { SessionView } from "@/components/session/session-view";
import { getSnapshot } from "@/lib/api-client";

export const dynamic = "force-dynamic";

export default async function SessionPage({ params }: PageProps<"/session/[id]">) {
  const { id } = await params;
  const snapshot = await getSnapshot(id);
  if (!snapshot) notFound();
  return <SessionView snapshot={snapshot} />;
}
```

`frontend/components/session/session-view.tsx`:

```tsx
"use client";

import type { Snapshot } from "@/lib/api/schemas";

import { StatusBar } from "./status-bar";
import { Transcript } from "./transcript";
import { useSessionStream } from "./use-session-stream";
import { VideoEmbed } from "./video-embed";

export function SessionView({ snapshot }: { snapshot: Snapshot }) {
  const state = useSessionStream(snapshot);
  return (
    <main className="grid h-screen grid-rows-[auto_1fr_auto] gap-px bg-line">
      <section className="bg-bg p-3">
        <VideoEmbed videoId={state.session.video_id} />
      </section>
      <section className="min-h-0 bg-bg">
        <Transcript segments={state.segments} startedAt={state.session.started_at} />
      </section>
      <StatusBar state={state} />
    </main>
  );
}
```

- [ ] **Step 5: Write the three panels**

`frontend/components/session/video-embed.tsx`:

```tsx
/** YouTube's own player at its live edge. Muted so autoplay is allowed; the person unmutes. */
export function VideoEmbed({ videoId }: { videoId: string | null }) {
  if (!videoId) {
    return <div className="flex aspect-video max-h-[40vh] items-center justify-center rounded bg-panel text-ink-dim">no video for a file session</div>;
  }
  return (
    <iframe
      className="mx-auto aspect-video max-h-[40vh] w-full rounded bg-panel"
      src={`https://www.youtube.com/embed/${videoId}?autoplay=1&mute=1`}
      title="live stream"
      allow="autoplay; encrypted-media"
      allowFullScreen
    />
  );
}
```

`frontend/components/session/transcript.tsx`:

```tsx
"use client";

import { useEffect, useRef, useState } from "react";

import type { Segment } from "@/lib/api/schemas";
import { formatT, wallTime } from "@/lib/format";

/** Follows the newest line until the person scrolls up; a button brings them back. */
export function Transcript({ segments, startedAt }: { segments: Segment[]; startedAt: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);

  useEffect(() => {
    if (following && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [segments, following]);

  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
  };

  return (
    <div className="relative h-full">
      <div ref={box} onScroll={onScroll} className="h-full overflow-y-auto px-4 py-2">
        {segments.length === 0 && <p className="text-ink-dim">Waiting for the first words...</p>}
        {segments.map((s) => (
          <p key={s.id} className="flex gap-3 py-0.5 leading-6">
            <span className="w-14 shrink-0 text-ink-faint">{formatT(s.t0)}</span>
            <span className="w-20 shrink-0 text-ink-faint">{wallTime(startedAt, s.t0) ?? ""}</span>
            <span className="text-ink">{s.text}</span>
          </p>
        ))}
      </div>
      {!following && (
        <button
          type="button"
          onClick={() => setFollowing(true)}
          className="absolute bottom-3 right-4 rounded bg-accent px-3 py-1 text-bg"
        >
          Jump to live
        </button>
      )}
    </div>
  );
}
```

`frontend/components/session/status-bar.tsx`:

```tsx
import { stopSessionAction } from "@/app/actions/sessions";
import { formatT } from "@/lib/format";
import type { SessionState } from "@/lib/session-state";

const STATUS_COLOR: Record<SessionState["session"]["status"], string> = {
  starting: "text-warn",
  live: "text-live",
  degraded: "text-bad",
  stopped: "text-ink-dim",
};

export function StatusBar({ state }: { state: SessionState }) {
  const { session, health, connection } = state;
  const last = state.segments.at(-1);
  return (
    <footer className={`flex items-center gap-6 bg-panel px-4 py-2 ${session.status === "degraded" ? "border-t border-bad" : ""}`}>
      <span className={STATUS_COLOR[session.status]}>● {session.status}</span>
      <span className="text-ink-dim">t {last ? formatT(last.t1) : "--:--"}</span>
      <span className="text-ink-dim">lag {health ? `${health.lag_s.toFixed(1)}s` : "--"}</span>
      <span className="text-ink-dim">asr {health ? `${Math.round(health.gpu_ms_asr)}ms` : "--"}</span>
      <span className="text-ink-dim">buffer {health ? `${health.buffer_s.toFixed(1)}s` : "--"}</span>
      <span className={connection === "open" ? "text-live" : "text-warn"}>sse {connection}</span>
      <span className="text-ink-faint">{session.models.asr ?? ""}</span>
      {session.status !== "stopped" && (
        <form action={stopSessionAction} className="ml-auto">
          <input type="hidden" name="id" value={session.id} />
          <button type="submit" className="rounded border border-line px-3 py-1 text-ink-dim hover:text-bad">
            Stop
          </button>
        </form>
      )}
    </footer>
  );
}
```

- [ ] **Step 6: Type-check, lint, and look at it**

Run: `cd frontend && pnpm type-check && pnpm lint`
Expected: clean. Then with backend and the tunnel running, `cp .env.example .env.local`, fill in the same secret as the backend, `pnpm dev`, open http://localhost:3000, paste the Bloomberg URL, press Ingest. The session page must show the embed, "Waiting for the first words...", then lines within about a minute with the status pill green.

- [ ] **Step 7: Commit**

```bash
git add frontend/app frontend/components
git commit -m "feat(frontend): home, session page, transcript and status bar"
```

---

### Task 17: End to end on the box, exit checklist, progress

**Files:**
- Modify: `docs/phases/phase-01-thinnest-slice.md`, `docs/PROGRESS.md`

**Interfaces:**
- Consumes: everything.

- [ ] **Step 1: Sync and start speech on the box**

```bash
tar cz --exclude=data --exclude=.venv --exclude='*.egg-info' speech | ../vps/monash.sh 'mkdir -p ~/yt-stream && tar xz -C ~/yt-stream'
../vps/monash.sh 'cd ~/yt-stream/speech && source ~/miniforge3/bin/activate diarize && pip install -e ".[dev]" -q && pytest -q && (pkill -f "speech.server" || true) && nohup python -m speech.server > server.log 2>&1 & sleep 3; curl -s 127.0.0.1:8100/healthz'
```

Expected: tests green on the box, `{"status":"ok","model_loaded":false}`.

- [ ] **Step 2: Open the tunnel, start backend and frontend**

In three terminals:

```bash
../vps/monash.sh -N -L 8100:127.0.0.1:8100
cd backend && pnpm dev
cd frontend && pnpm dev
```

- [ ] **Step 3: Walk the exit checklist**

1. Open http://localhost:3000, paste `https://www.youtube.com/watch?v=QB5BNdBFujE`, Ingest. Note the time. First transcript line must appear within 60 s (the first session also loads the model, allow 90 s once). Record the observed first-line delay and the lag figure from the status bar in the phase file.
2. Leave it 10 minutes. Lines must keep arriving; lag must stay roughly stable, not grow.
3. Reload the page: transcript refills from the snapshot and continues live.
4. On the box: `ls -la ~/yt-stream/speech/data/<session_id>/` shows `audio.raw` growing and `events.jsonl`.
5. Kill speech on the box: `../vps/monash.sh 'pkill -f speech.server'`. The status pill goes red (`degraded`) within seconds, the transcript stays readable, and the backend log shows one warn line.
6. Restart speech on the box, start a new session, press Stop: the pill goes grey (`stopped`), `/health` on the backend lists no live sessions.
7. Run every suite: `pytest` in `speech/`, `pnpm test && pnpm type-check` in `backend/`, `pnpm test && pnpm type-check && pnpm lint` in `frontend/`.

- [ ] **Step 4: Record it and close the phase**

Tick every line of the exit checklist in `docs/phases/phase-01-thinnest-slice.md` and add a short "Observed" section: first-line delay, steady-state lag, ASR ms per chunk, anything that surprised you. Update `docs/PROGRESS.md`: phase 1 done, current phase 2. Anything found outside phase 1 scope goes under "Deferred" there.

```bash
git add docs/phases/phase-01-thinnest-slice.md docs/PROGRESS.md
git commit -m "docs: phase 1 exit checklist and observations"
```
