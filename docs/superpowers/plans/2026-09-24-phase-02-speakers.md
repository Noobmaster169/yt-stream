# Phase 2: Speakers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every transcript word carries a speaker id that stays stable across the stream, the page shows a speakers panel with talk time and the match scores behind every assignment, and the transcript corrects its speaker colours in place when a later window changes its mind.

**Architecture:** Speech keeps the last 60 s of audio in a ring and, every 10 s, runs the cached pyannote `speaker-diarization-community-1` pipeline on it. That gives local speakers with exclusive turns and one centroid embedding each. Each local centroid is matched by cosine similarity against a per-session **speaker registry** (ours, one-to-one per window). Unmatched locals become new global speakers, and every 120 s near-duplicate speakers are merged. Speech emits `diar.turns`, `speaker.new` and `speaker.merged`. The backend stores windows, turns and speakers. It keeps an in-memory timeline where the newest window wins every instant it covers, uses it to assign each word to a speaker, re-assigns stored segments a new window touches, and pushes `segment.updated`, `turns` and `speaker` over SSE. The frontend colours transcript lines per speaker and adds a speakers panel whose rows expand into per-window scores.

**Tech Stack:** as phase 1, plus pyannote.audio 4.0.7 and torch 2.8 (already in the `diarize` conda env on the box; the model is in the box's Hugging Face cache and loads with `HF_HUB_OFFLINE=1`, no token).

**Spec:** `docs/superpowers/specs/2026-09-23-live-stream-ingestor-design.md` (sections 3.3, 4 Diarization, 5.1 speakers and turns, 5.2, 5.5 the speaker events and `GET /sessions/:id/speakers/:sid`, 6 Transcript and Speakers, 9 item 2).

### Deviations from the spec, decided while planning

1. **Within a window we run pyannote's full pipeline, not the bare segmentation and embedding models.** The spec rejected the full pipeline "since clustering is ours". Clustering *across* windows is still ours (the registry). Inside one 60 s window the pipeline's own VBx clustering gives far cleaner local speakers than stitching 10 s segmentation chunks by hand. Probe on the box, 2026-09-24, 11 min of Bloomberg (`~/yt-stream/data/f36d44d2-.../audio.raw`), window 60 s, step 10 s:
   - 1.6 s per window on the A5000, so diarization keeps up with real time.
   - Same speaker in consecutive windows: cosine 0.80 to 1.00. Different speakers: at most 0.48.
   - The registry (threshold 0.6) found 8 speakers. The host kept one id for the whole 11 min, and a guest was re-identified after a 4 minute absence at 0.80. The four speakers that appear only at 250 to 420 s are the ad break.
   - Peak GPU memory was about 10 GB for pyannote, beside about 4 GB for Whisper.
2. **`speaker.merged` carries `speaker_id` (the one that goes away), `into` and `score`,** not `from, into`. `from` is a Python keyword and needs aliasing everywhere.
3. **No `superseded_by_window` column and no `diar_log.jsonl`.** Which turn is in force at an instant follows from one rule: the window with the latest `t0` covering it wins. The rule is computed in `backend/src/pipeline/timeline.ts`, and nothing needs to be marked. Every window's full score matrix is already in `events.jsonl` (the `diar.turns` event) and in the `diar_windows` table, so a second log would be a copy.
4. **Speaker ids are `S1`, `S2`, ... per session.** Names, roles and confidence are phase 4 and get their own migration then.

## Global Constraints

- Every wire format (speech events, REST bodies, SSE payloads) is JSON with **snake_case** keys. TypeScript identifiers are camelCase; repositories map columns to the contract shape and nowhere else.
- Zod (TS) or pydantic (Python) at every boundary: HTTP bodies, socket messages, SSE payloads, env. Derive types from schemas.
- No `any`. `unknown` at boundaries, narrowed with zod. Named exports; default exports only for Next.js pages and route handlers.
- Files kebab-case (TS) or snake_case (Python), **under 200 lines**. Functions over classes; classes only for stateful things (the registry, the diarization stepper, model wrappers).
- Config only from `backend/src/config.ts`; no `process.env` anywhere else in the backend. In the frontend only `lib/api/transport.ts` reads env.
- Errors: `RetryableError`, `TerminalError`, `UpstreamError` from `backend/src/lib/errors.ts`. Never `catch {}`.
- Comments say why, never what. No emoji, no em dashes, in code, logs, docs or UI copy.
- **Never** delete, truncate, drop or overwrite rows in any database. Migrations are forward-only SQL, expand only. Tests isolate by unique ids and rolled-back transactions (`inRollback` in `backend/test/db.ts`), never by clearing tables. The test database is `yt_stream_test`.
- Ports: backend 8092, speech 8100, Postgres 5434 (local compose), everything on loopback.
- Git: work on branch `phase-02-speakers`. Conventional commit prefixes (`feat`, `fix`, `test`, `docs`, `chore`) with a scope (`speech`, `backend`, `frontend`, `deploy`). Plain messages, **no attribution trailers of any kind** (no Co-Authored-By, no "Generated with"). One commit per task unless the task says otherwise; each builds and passes tests. Never commit `.env`. Never push; the controller merges.
- Speech runs in the `diarize` conda env on the Monash box (Python 3.11, torch 2.8 cu128, pyannote.audio 4.0.7, pydantic 2.13). Reach the box with `../vps/monash.sh` from the repo root's parent layout (`/root/ai/fiber/vps/monash.sh`). **Local unit tests need no GPU, no torch and no pyannote**: model wrappers import lazily inside `__init__`. Local speech tests: `cd speech && .venv/bin/pytest -q`.
- Backend tests: `cd backend && docker compose -f compose.local.yaml up -d && pnpm test && pnpm type-check`.
- Frontend: before writing Next.js code, read the relevant guide under `frontend/node_modules/next/dist/docs/` (route handlers, `params` as a Promise). Tests: `cd frontend && pnpm test && pnpm type-check && pnpm lint`.
- Do not touch the running production stack on the box (`~/yt-stream`, `~/projects/yt-stream`, the compose services, the ngrok tunnel, the speech on port 8100). Box experiments use a separate checkout and port (Task 11).

## Review Focus

1. **A window where nobody speaks (ad break silence) or pyannote returns a speaker with a NaN or missing embedding.** A person expects no new phantom speaker and no crash. Pinned in Task 3 (`test_silent_window_emits_turns_with_nothing`, `test_local_without_embedding_is_skipped_not_matched`).
2. **Two local speakers in one window both resemble the same registered speaker.** A person expects them to stay two speakers, not collapse into one id for that window. Pinned in Task 2 (`test_match_is_one_to_one_within_a_window`).
3. **A segment that arrives before any window covers it, or words that fall in the gap between turns.** A person expects those words unlabelled (`speaker_id` null) and labelled later when a window covers them, not dropped or mislabelled. Pinned in Task 6 (`assignWords leaves words outside every turn null`) and Task 7 (`a window that arrives after a segment re-assigns it and publishes segment.updated`).
4. **A merge after words were already labelled with the id that goes away.** A person expects the transcript and the speakers panel to show the survivor for both, and talk time to add up. Pinned in Task 6 (`talkSeconds folds merged speakers into the survivor`), Task 7 (`speaker.merged marks the row and later assignments use the survivor`) and Task 9 (`resolveSpeaker follows merged_into`).
5. **The first seconds of a session, when the ring holds less than a full window.** A person expects diarization to start at the first step with a short window rather than wait 60 s, and window times to never be negative. Pinned in Task 3 (`test_first_window_is_short_and_starts_at_zero`).

## File Structure

```
speech/src/speech/
  events.py          + SessionConfig diar fields, Turn, Match, DiarWindow, DiarTurns, SpeakerNew, SpeakerMerged; Health.gpu_ms_diar
  registry.py        NEW  Registry: cosine match (one-to-one), running centroids, merge pass
  diarizer.py        NEW  LocalSpeaker, Diarizer protocol, FakeDiarizer, PyannoteDiarizer (lazy torch)
  diarization.py     NEW  Diarization: audio ring, step schedule, locals -> registry -> events
  session.py         ~ run_session(..., diarizer=None): feeds Diarization, health carries gpu_ms_diar
  server.py          ~ create_app(..., diarizer_factory=None), /healthz reports diarizer_loaded
speech/tests/
  test_events.py test_registry.py (NEW) test_diarization.py (NEW) test_session.py test_server.py
  test_pyannote_gpu.py (NEW, skipped unless SPEECH_GPU_AUDIO is set)
backend/
  db/migrations/003_speakers.sql                 NEW  speakers, diar_windows, turns
  src/contracts.ts                               ~ speaker events, Speaker, SpeakerDetail, Snapshot.speakers, LiveEvent additions
  src/pipeline/assign.ts                         NEW  speakerAt, assignWords, sameSpeakers (pure)
  src/pipeline/timeline.ts                       NEW  effective turns, window push, talk seconds, aliases (pure)
  src/repositories/speakers.ts                   NEW  upsert, markMerged, list, get
  src/repositories/diarization.ts                NEW  insertWindow (with turns), windowsFor
  src/repositories/segments.ts                   ~ overlapping, updateWords
  src/ingest/speaker-tracker.ts                  NEW  per-session handler for diar.turns, speaker.new, speaker.merged
  src/ingest/session-runner.ts                   ~ delegates the three speaker events to the tracker
  src/routes/snapshot.ts                         ~ speakers in the snapshot
  src/routes/speakers.routes.ts                  NEW  GET /sessions/:id/speakers/:sid
  src/app.ts                                     ~ mounts the speakers router
  test/timeline.test.ts test/assign.test.ts test/speakers-repo.test.ts (NEW), test/session-runner.test.ts test/app.test.ts
frontend/
  lib/api/schemas.ts                             ~ mirror of the contract additions
  lib/api/sessions.ts                            ~ getSpeaker
  lib/session-state.ts                           ~ speakers, revisions, lastTurns, resolveSpeaker, activeSpeakers
  lib/transcript-lines.ts                        NEW  segments -> speaker runs (pure)
  lib/speaker-color.ts                           NEW  speaker id -> colour token
  app/api/sessions/[id]/speakers/[sid]/route.ts  NEW  proxies the speaker detail
  app/globals.css                                ~ eight speaker colour tokens, flash keyframes
  components/session/speakers-panel.tsx          NEW
  components/session/speaker-detail.tsx          NEW
  components/session/transcript.tsx              ~ runs, colours, flash
  components/session/session-view.tsx            ~ layout with the speakers panel
  components/session/status-bar.tsx              ~ diar ms
  components/session/use-session-stream.ts       ~ new event types
  lib/session-state.test.ts lib/transcript-lines.test.ts lib/speaker-color.test.ts
deploy/run-speech.sh                             ~ HF_HUB_OFFLINE=1, SPEECH_DIAR_MODEL
docs/phases/phase-02-speakers.md                 NEW  exit checklist
docs/PROGRESS.md README.md speech/README.md      ~
```

---

## Task 1: Speech event contract for speakers

**Files:**
- Modify: `speech/src/speech/events.py`
- Test: `speech/tests/test_events.py`

**Interfaces:**
- Produces (Python, used by Tasks 2 to 5):
  - `SessionConfig` gains `diarize: bool = True`, `diar_window_s: float = 60.0`, `diar_step_s: float = 10.0`, `match_threshold: float = 0.6`, `merge_threshold: float = 0.75`, `merge_every_s: float = 120.0`, `min_speech_s: float = 1.5`.
  - `Turn(t0: float, t1: float, speaker_id: str)`
  - `Match(local: str, speech_s: float, speaker_id: str | None, scores: dict[str, float], new: bool = False)`
  - `DiarWindow(t0: float, t1: float)`
  - `DiarTurns(type="diar.turns", window: DiarWindow, turns: list[Turn], matches: list[Match], gpu_ms: float)`
  - `SpeakerNew(type="speaker.new", speaker_id: str, first_seen_t: float)`
  - `SpeakerMerged(type="speaker.merged", speaker_id: str, into: str, score: float)`
  - `Health` gains `gpu_ms_diar: float = 0.0`.
  - `Event` union includes the three new events.
- Wire shape (the backend's zod in Task 5 must match exactly):
  - `{"type":"diar.turns","window":{"t0":0.0,"t1":60.0},"turns":[{"t0":1.0,"t1":4.2,"speaker_id":"S1"}],"matches":[{"local":"SPEAKER_00","speech_s":24.9,"speaker_id":"S1","scores":{"S1":0.98},"new":false}],"gpu_ms":1612.3}`
  - `{"type":"speaker.new","speaker_id":"S3","first_seen_t":31.2}`
  - `{"type":"speaker.merged","speaker_id":"S5","into":"S2","score":0.81}`

- [ ] **Step 1: Write the failing tests**

Append to `speech/tests/test_events.py`:

```python
from speech.events import DiarTurns, DiarWindow, Health, Match, SessionConfig, SpeakerMerged, SpeakerNew, Turn, parse_event


def test_session_config_has_diarization_defaults():
    config = SessionConfig()
    assert (config.diarize, config.diar_window_s, config.diar_step_s) == (True, 60.0, 10.0)
    assert (config.match_threshold, config.merge_threshold, config.merge_every_s, config.min_speech_s) == (0.6, 0.75, 120.0, 1.5)


def test_diar_turns_round_trips_on_the_wire():
    event = DiarTurns(
        window=DiarWindow(t0=0.0, t1=60.0),
        turns=[Turn(t0=1.0, t1=4.2, speaker_id="S1")],
        matches=[Match(local="SPEAKER_00", speech_s=24.9, speaker_id="S1", scores={"S1": 0.98})],
        gpu_ms=1612.3,
    )
    text = event.model_dump_json()
    assert '"type":"diar.turns"' in text and '"new":false' in text
    assert parse_event(text) == event


def test_speaker_events_round_trip():
    for event in (SpeakerNew(speaker_id="S3", first_seen_t=31.2), SpeakerMerged(speaker_id="S5", into="S2", score=0.81)):
        assert parse_event(event.model_dump_json()) == event


def test_health_defaults_gpu_ms_diar_to_zero():
    assert Health(t=1.0, lag_s=0.0, gpu_ms_asr=1.0, buffer_s=0.0).gpu_ms_diar == 0.0


def test_a_skipped_local_has_no_speaker():
    match = Match(local="SPEAKER_02", speech_s=0.4, speaker_id=None, scores={})
    assert parse_event(DiarTurns(window=DiarWindow(t0=0, t1=10), turns=[], matches=[match], gpu_ms=1).model_dump_json()).matches[0].speaker_id is None
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd speech && .venv/bin/pytest tests/test_events.py -q`
Expected: FAIL with `ImportError: cannot import name 'DiarTurns'`.

- [ ] **Step 3: Implement**

In `speech/src/speech/events.py`, extend `SessionConfig`:

```python
class SessionConfig(BaseModel):
    chunk_min_s: float = 5.0
    chunk_max_s: float = 15.0
    silence_s: float = 0.5
    model: str = "large-v3"
    language: str = "en"
    # Diarization. Thresholds live here so a replay can change them without a deploy.
    diarize: bool = True
    diar_window_s: float = 60.0
    diar_step_s: float = 10.0
    match_threshold: float = 0.6
    merge_threshold: float = 0.75
    merge_every_s: float = 120.0
    min_speech_s: float = 1.5
```

Add after `AsrSegment`:

```python
class Turn(BaseModel):
    t0: float
    t1: float
    speaker_id: str


class Match(BaseModel):
    """One local speaker of a window and how it was matched; speaker_id is None when it was skipped."""

    local: str
    speech_s: float
    speaker_id: str | None
    scores: dict[str, float]
    new: bool = False


class DiarWindow(BaseModel):
    t0: float
    t1: float


class DiarTurns(BaseModel):
    type: Literal["diar.turns"] = "diar.turns"
    window: DiarWindow
    turns: list[Turn]
    matches: list[Match]
    gpu_ms: float


class SpeakerNew(BaseModel):
    type: Literal["speaker.new"] = "speaker.new"
    speaker_id: str
    first_seen_t: float


class SpeakerMerged(BaseModel):
    """speaker_id is folded into `into` and never emitted again."""

    type: Literal["speaker.merged"] = "speaker.merged"
    speaker_id: str
    into: str
    score: float
```

Add `gpu_ms_diar: float = 0.0` to `Health` after `gpu_ms_asr`. Change the union:

```python
Event = Annotated[
    Union[SessionStarted, AsrSegment, DiarTurns, SpeakerNew, SpeakerMerged, Health, SessionEnded],
    Field(discriminator="type"),
]
```

- [ ] **Step 4: Run all speech tests**

Run: `cd speech && .venv/bin/pytest -q`
Expected: all PASS (existing tests unaffected: every new field has a default).

- [ ] **Step 5: Commit**

```bash
git add speech/src/speech/events.py speech/tests/test_events.py
git commit -m "feat(speech): diarization config and speaker events"
```

---

## Task 2: Speaker registry

**Files:**
- Create: `speech/src/speech/registry.py`
- Test: `speech/tests/test_registry.py`

**Interfaces:**
- Consumes: nothing from earlier tasks (numpy only).
- Produces:
  - `@dataclass Assignment: speaker_id: str; scores: dict[str, float]; new: bool`
  - `class Registry(match_threshold: float, merge_threshold: float)`
    - `match(self, locals_: list[tuple[np.ndarray, float, float]]) -> list[Assignment]`. Each input is `(embedding, first_t, last_t)` in stream seconds; the output is in input order.
    - `merge(self) -> list[tuple[str, str, float]]`: `(gone, survivor, score)` for each merge performed.
    - `ids(self) -> list[str]`: active speaker ids in creation order.

Rules:
- Scores are cosine similarity against each active entry's centroid, rounded to 3 decimals. `scores` holds every active entry that existed **before** this window.
- Assignment is one-to-one within a window. Take all (local, entry) pairs at or above `match_threshold`, from highest score down. Assign a pair when neither its local nor its entry is already taken.
- An unassigned local becomes a new entry with id `S{n}`, where n counts every entry ever created in this registry (never reused, also after merges). Its `first_seen_t` and `last_seen_t` come from the input.
- A matched local folds into its entry: the centroid becomes a running mean of unit vectors (`(c * n + u) / (n + 1)`), `n += 1`, and `last_seen_t = max(last_seen_t, last_t)`.
- `merge()` repeatedly takes the most similar pair of active entries at or above `merge_threshold`. It keeps the older one (smaller `first_seen_t`, ties broken by lower id number), folds the other in weighted by `n`, sets the survivor's `first_seen_t`/`last_seen_t` to the min/max of both, and removes the other. It stops when no pair qualifies.

- [ ] **Step 1: Write the failing tests**

`speech/tests/test_registry.py`:

```python
import numpy as np
import pytest

from speech.registry import Registry


def vec(*xs: float) -> np.ndarray:
    return np.array(xs, dtype=np.float32)


A, B, C = vec(1, 0, 0), vec(0, 1, 0), vec(0, 0, 1)


def test_first_window_creates_one_speaker_per_local():
    reg = Registry(0.6, 0.75)
    out = reg.match([(A, 0.0, 5.0), (B, 5.0, 9.0)])
    assert [(a.speaker_id, a.new, a.scores) for a in out] == [("S1", True, {}), ("S2", True, {})]
    assert reg.ids() == ["S1", "S2"]


@pytest.mark.parametrize(
    "embedding, expected_id, expected_new",
    [
        (vec(0.9, 0.1, 0), "S1", False),  # cos ~0.994 to S1
        (vec(0.1, 0.9, 0), "S2", False),
        (vec(0.5, 0.5, 0.7), "S3", True),  # cos ~0.5 to both, below 0.6
    ],
)
def test_second_window_matches_or_creates(embedding, expected_id, expected_new):
    reg = Registry(0.6, 0.75)
    reg.match([(A, 0.0, 5.0), (B, 5.0, 9.0)])
    [out] = reg.match([(embedding, 10.0, 12.0)])
    assert (out.speaker_id, out.new) == (expected_id, expected_new)
    assert set(out.scores) == {"S1", "S2"}


def test_scores_are_rounded_cosines():
    reg = Registry(0.6, 0.75)
    reg.match([(A, 0.0, 1.0)])
    [out] = reg.match([(vec(1, 1, 0), 2.0, 3.0)])
    assert out.scores == {"S1": 0.707}


def test_match_is_one_to_one_within_a_window():
    reg = Registry(0.6, 0.75)
    reg.match([(A, 0.0, 5.0)])
    first, second = reg.match([(vec(1, 0.05, 0), 10.0, 12.0), (vec(1, 0.2, 0), 12.0, 14.0)])
    assert first.speaker_id == "S1" and not first.new
    assert second.speaker_id == "S2" and second.new


def test_the_higher_score_wins_the_contested_entry_regardless_of_order():
    reg = Registry(0.6, 0.75)
    reg.match([(A, 0.0, 5.0)])
    weaker, stronger = reg.match([(vec(1, 0.4, 0), 10.0, 12.0), (vec(1, 0.01, 0), 12.0, 14.0)])
    assert stronger.speaker_id == "S1" and weaker.speaker_id == "S2"


def test_matched_locals_move_the_centroid():
    reg = Registry(0.6, 0.75)
    reg.match([(A, 0.0, 1.0)])
    reg.match([(vec(1, 1, 0), 2.0, 3.0)])  # 0.707, folded in
    [out] = reg.match([(vec(1, 1, 0), 4.0, 5.0)])
    assert out.scores["S1"] > 0.9  # centroid moved toward (1,1,0)


def test_ids_are_never_reused_after_a_merge():
    reg = Registry(0.6, 0.75)
    reg.match([(A, 0.0, 1.0), (vec(1, 0.3, 0), 1.0, 2.0)])  # no entries existed before this window, so both are new
    assert reg.merge() == [("S2", "S1", 0.958)]
    [out] = reg.match([(C, 5.0, 6.0)])
    assert out.speaker_id == "S3"
    assert reg.ids() == ["S1", "S3"]


def test_merge_keeps_the_older_speaker_even_when_it_has_the_higher_id():
    reg = Registry(0.99, 0.9)
    reg.match([(A, 10.0, 11.0)])  # S1, first seen at 10
    [second] = reg.match([(vec(1, 0.3, 0), 0.0, 1.0)])  # 0.958: below 0.99, so S2, first seen at 0
    assert second.speaker_id == "S2" and second.new
    assert reg.merge() == [("S1", "S2", 0.958)]
    assert reg.ids() == ["S2"]


def test_merge_does_nothing_below_the_threshold():
    reg = Registry(0.6, 0.75)
    reg.match([(A, 0.0, 1.0), (B, 1.0, 2.0), (C, 2.0, 3.0)])
    assert reg.merge() == []
    assert reg.ids() == ["S1", "S2", "S3"]


def test_zero_vector_scores_zero_and_becomes_new():
    reg = Registry(0.6, 0.75)
    reg.match([(A, 0.0, 1.0)])
    [out] = reg.match([(vec(0, 0, 0), 2.0, 3.0)])
    assert out.new and out.scores == {"S1": 0.0}
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd speech && .venv/bin/pytest tests/test_registry.py -q`
Expected: FAIL with `ModuleNotFoundError: No module named 'speech.registry'`.

- [ ] **Step 3: Implement** `speech/src/speech/registry.py`:

```python
"""The session's speakers across windows. Pure numpy: the audit trail of every label starts here."""

from dataclasses import dataclass

import numpy as np


@dataclass
class Assignment:
    speaker_id: str
    scores: dict[str, float]
    new: bool


@dataclass
class _Entry:
    speaker_id: str
    centroid: np.ndarray
    n: int
    first_seen_t: float
    last_seen_t: float


def _unit(v: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(v))
    return v / norm if norm > 0 else v


def _cos(a: np.ndarray, b: np.ndarray) -> float:
    na, nb = float(np.linalg.norm(a)), float(np.linalg.norm(b))
    if na == 0 or nb == 0:
        return 0.0
    return float(np.dot(a, b) / (na * nb))


def _number(speaker_id: str) -> int:
    return int(speaker_id[1:])


class Registry:
    def __init__(self, match_threshold: float, merge_threshold: float) -> None:
        self.match_threshold = match_threshold
        self.merge_threshold = merge_threshold
        self._entries: dict[str, _Entry] = {}
        self._created = 0

    def ids(self) -> list[str]:
        return list(self._entries)

    def match(self, locals_: list[tuple[np.ndarray, float, float]]) -> list[Assignment]:
        existing = list(self._entries.values())
        scores = [{e.speaker_id: round(_cos(emb, e.centroid), 3) for e in existing} for emb, _, _ in locals_]
        pairs = sorted(
            ((s, i, sid) for i, row in enumerate(scores) for sid, s in row.items() if s >= self.match_threshold),
            key=lambda p: -p[0],
        )
        chosen: dict[int, str] = {}
        taken: set[str] = set()
        for _, i, sid in pairs:
            if i in chosen or sid in taken:
                continue
            chosen[i] = sid
            taken.add(sid)
        out: list[Assignment] = []
        for i, (emb, first_t, last_t) in enumerate(locals_):
            if i in chosen:
                entry = self._entries[chosen[i]]
                entry.centroid = (entry.centroid * entry.n + _unit(emb)) / (entry.n + 1)
                entry.n += 1
                entry.last_seen_t = max(entry.last_seen_t, last_t)
                out.append(Assignment(entry.speaker_id, scores[i], False))
            else:
                self._created += 1
                sid = f"S{self._created}"
                self._entries[sid] = _Entry(sid, _unit(emb).astype(np.float64), 1, first_t, last_t)
                out.append(Assignment(sid, scores[i], True))
        return out

    def merge(self) -> list[tuple[str, str, float]]:
        merges: list[tuple[str, str, float]] = []
        while True:
            entries = list(self._entries.values())
            best: tuple[float, _Entry, _Entry] | None = None
            for i, a in enumerate(entries):
                for b in entries[i + 1 :]:
                    s = _cos(a.centroid, b.centroid)
                    if s >= self.merge_threshold and (best is None or s > best[0]):
                        best = (s, a, b)
            if best is None:
                return merges
            score, a, b = best
            keep, gone = sorted((a, b), key=lambda e: (e.first_seen_t, _number(e.speaker_id)))
            keep.centroid = (keep.centroid * keep.n + gone.centroid * gone.n) / (keep.n + gone.n)
            keep.n += gone.n
            keep.first_seen_t = min(keep.first_seen_t, gone.first_seen_t)
            keep.last_seen_t = max(keep.last_seen_t, gone.last_seen_t)
            del self._entries[gone.speaker_id]
            merges.append((gone.speaker_id, keep.speaker_id, round(score, 3)))
```

- [ ] **Step 4: Run to verify they pass**

Run: `cd speech && .venv/bin/pytest tests/test_registry.py -q`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add speech/src/speech/registry.py speech/tests/test_registry.py
git commit -m "feat(speech): speaker registry with one-to-one matching and merges"
```

---

## Task 3: Diarizer protocol and the diarization stepper

**Files:**
- Create: `speech/src/speech/diarizer.py`
- Create: `speech/src/speech/diarization.py`
- Test: `speech/tests/test_diarization.py`

**Interfaces:**
- Consumes: `SessionConfig`, `DiarTurns`, `DiarWindow`, `Match`, `Turn`, `SpeakerNew`, `SpeakerMerged`, `Event` (Task 1); `Registry` (Task 2); `SAMPLE_RATE` from `speech.clock`.
- Produces:
  - `speech.diarizer.LocalSpeaker` (dataclass): `label: str`, `embedding: np.ndarray | None`, `turns: list[tuple[float, float]]` (seconds relative to the window start), and the property `speech_s: float` (sum of turn lengths).
  - `speech.diarizer.Diarizer` (Protocol): `name: str`; `diarize(self, audio: np.ndarray) -> list[LocalSpeaker]` (float32 mono at 16 kHz).
  - `speech.diarizer.FakeDiarizer(script: list[list[LocalSpeaker]])`: pops one script entry per call and returns `[]` when the script is empty. It records the length of each audio it received, in seconds, in `self.calls: list[float]`.
  - `speech.diarizer.PyannoteDiarizer(model: str = "pyannote/speaker-diarization-community-1", device: str = "cuda")`, with lazy imports. Its real behaviour is tested in Task 4.
  - `speech.diarization.Diarization(config: SessionConfig, diarizer: Diarizer, now: Callable[[], float] = time.time)`
    - `push(self, frame: np.ndarray, t1: float) -> list[Event]`: `frame` is float32 audio ending at stream time `t1`. It returns the events due, often none.
    - `gpu_ms: float`: duration of the last diarize call, 0.0 before the first.

Behaviour of `push`:
1. Append the frame to a ring that keeps at most `diar_window_s` seconds (drop whole old frames once the total exceeds it).
2. A step is due when `t1 >= next_step`, where `next_step` starts at `diar_step_s` and advances by `diar_step_s` until it passes `t1`. When no step is due, return `[]`.
3. When due: `audio = concatenate(ring)`, `w1 = t1`, `w0 = round(max(0.0, t1 - len(audio) / SAMPLE_RATE), 3)`. Call `diarizer.diarize(audio)` and time it with `now` into `gpu_ms` (ms, 1 decimal).
4. For each local: when `speech_s < min_speech_s`, or its embedding is `None`, contains NaN, or is all zeros, record `Match(local, speech_s, None, {})` and ignore its turns. Otherwise it is eligible.
5. `registry.match([(emb, w0 + first turn t0, w0 + last turn t1) for eligible])`. For each assignment write a `Match(local, speech_s rounded to 0.1, speaker_id, scores, new)` and emit `SpeakerNew(speaker_id, first_seen_t=round(w0 + first turn t0, 3))` for new ones, **before** the `DiarTurns`.
6. `DiarTurns(window=DiarWindow(t0=w0, t1=round(w1, 3)), turns=[Turn(round(w0 + a, 3), round(w0 + b, 3), speaker_id) for each eligible local's turns], matches=[... in the diarizer's local order], gpu_ms=gpu_ms)`, with turns sorted by `t0`.
7. After the `DiarTurns`, when `t1 >= next_merge` (starts at `merge_every_s`, advances like the step), run `registry.merge()` and emit one `SpeakerMerged(speaker_id=gone, into=kept, score)` per merge.

- [ ] **Step 1: Write the failing tests**

`speech/tests/test_diarization.py`:

```python
import numpy as np

from speech.diarization import Diarization
from speech.diarizer import FakeDiarizer, LocalSpeaker
from speech.events import DiarTurns, SessionConfig, SpeakerMerged, SpeakerNew

FRAME = np.zeros(8000, dtype=np.float32)  # 0.5 s


def emb(*xs: float) -> np.ndarray:
    return np.array(xs, dtype=np.float32)


def feed(d: Diarization, seconds: float, start: float = 0.0) -> list:
    out = []
    t = start
    while t < start + seconds - 1e-9:
        t = round(t + 0.5, 3)
        out += d.push(FRAME, t)
    return out


def ticking():
    clock = {"now": 0.0}

    def now() -> float:
        clock["now"] += 0.25
        return clock["now"]

    return now


def test_nothing_before_the_first_step():
    d = Diarization(SessionConfig(), FakeDiarizer([]))
    assert feed(d, 9.5) == []


def test_first_window_is_short_and_starts_at_zero():
    fake = FakeDiarizer([[LocalSpeaker("SPEAKER_00", emb(1, 0), [(1.0, 6.0)])]])
    d = Diarization(SessionConfig(), fake, now=ticking())
    events = feed(d, 10.0)
    assert fake.calls == [10.0]
    new, turns = events
    assert new == SpeakerNew(speaker_id="S1", first_seen_t=1.0)
    assert isinstance(turns, DiarTurns)
    assert (turns.window.t0, turns.window.t1) == (0.0, 10.0)
    assert [(t.t0, t.t1, t.speaker_id) for t in turns.turns] == [(1.0, 6.0, "S1")]
    assert turns.matches[0].new and turns.matches[0].speech_s == 5.0
    assert turns.gpu_ms == 250.0 and d.gpu_ms == 250.0


def test_window_is_capped_and_turns_are_absolute():
    script = [[] for _ in range(6)] + [[LocalSpeaker("SPEAKER_00", emb(1, 0), [(0.5, 2.0)])]]
    fake = FakeDiarizer(script)
    d = Diarization(SessionConfig(), fake)
    events = feed(d, 70.0)
    assert fake.calls[-1] == 60.0
    turns = events[-1]
    assert (turns.window.t0, turns.window.t1) == (10.0, 70.0)
    assert [(t.t0, t.t1) for t in turns.turns] == [(10.5, 12.0)]


def test_same_voice_keeps_its_id_across_windows():
    voice = [LocalSpeaker("SPEAKER_00", emb(1, 0.05), [(0.0, 8.0)])]
    fake = FakeDiarizer([voice, [LocalSpeaker("SPEAKER_01", emb(1, 0.1), [(2.0, 9.0)])]])
    d = Diarization(SessionConfig(), fake)
    events = feed(d, 20.0)
    turns = [e for e in events if isinstance(e, DiarTurns)]
    assert [t.turns[0].speaker_id for t in turns] == ["S1", "S1"]
    assert turns[1].matches[0].scores["S1"] > 0.99
    assert [e for e in events if isinstance(e, SpeakerNew)] == [SpeakerNew(speaker_id="S1", first_seen_t=0.0)]


def test_short_local_is_skipped_not_matched():
    fake = FakeDiarizer([[LocalSpeaker("SPEAKER_00", emb(1, 0), [(0.0, 1.0)])]])
    events = feed(Diarization(SessionConfig(), fake), 10.0)
    [turns] = events
    assert turns.turns == [] and turns.matches[0].speaker_id is None and turns.matches[0].scores == {}


def test_local_without_embedding_is_skipped_not_matched():
    fake = FakeDiarizer([[LocalSpeaker("A", None, [(0.0, 5.0)]), LocalSpeaker("B", emb(np.nan, 1), [(5.0, 9.0)])]])
    [turns] = feed(Diarization(SessionConfig(), fake), 10.0)
    assert [m.speaker_id for m in turns.matches] == [None, None]
    assert turns.turns == []


def test_silent_window_emits_turns_with_nothing():
    [turns] = feed(Diarization(SessionConfig(), FakeDiarizer([[]])), 10.0)
    assert turns.turns == [] and turns.matches == []


def test_merge_runs_on_its_own_schedule():
    config = SessionConfig(merge_every_s=20.0, match_threshold=0.99, merge_threshold=0.9)
    a = LocalSpeaker("SPEAKER_00", emb(1, 0), [(0.0, 4.0)])
    b = LocalSpeaker("SPEAKER_01", emb(1, 0.3), [(5.0, 9.0)])  # 0.958: a new speaker at 0.99, merged at 0.9
    fake = FakeDiarizer([[a, b], []])
    events = feed(Diarization(config, fake), 20.0)
    assert [type(e).__name__ for e in events] == ["SpeakerNew", "SpeakerNew", "DiarTurns", "DiarTurns", "SpeakerMerged"]
    assert events[-1] == SpeakerMerged(speaker_id="S2", into="S1", score=0.958)
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd speech && .venv/bin/pytest tests/test_diarization.py -q`
Expected: FAIL with `ModuleNotFoundError: No module named 'speech.diarization'`.

- [ ] **Step 3: Implement** `speech/src/speech/diarizer.py`:

```python
"""A window of audio in, local speakers out. The pyannote wrapper imports torch lazily so tests never do."""

from dataclasses import dataclass, field
from typing import Protocol

import numpy as np

from speech.clock import SAMPLE_RATE

DEFAULT_DIAR_MODEL = "pyannote/speaker-diarization-community-1"


@dataclass
class LocalSpeaker:
    label: str
    embedding: np.ndarray | None
    turns: list[tuple[float, float]] = field(default_factory=list)

    @property
    def speech_s(self) -> float:
        return sum(b - a for a, b in self.turns)


class Diarizer(Protocol):
    name: str

    def diarize(self, audio: np.ndarray) -> list[LocalSpeaker]: ...


class FakeDiarizer:
    name = "fake"

    def __init__(self, script: list[list[LocalSpeaker]]) -> None:
        self._script = list(script)
        self.calls: list[float] = []

    def diarize(self, audio: np.ndarray) -> list[LocalSpeaker]:
        self.calls.append(len(audio) / SAMPLE_RATE)
        return self._script.pop(0) if self._script else []


class PyannoteDiarizer:
    """pyannote's pipeline inside one window: its clustering gives the local speakers, ours links windows."""

    def __init__(self, model: str = DEFAULT_DIAR_MODEL, device: str = "cuda") -> None:
        import torch
        from pyannote.audio import Pipeline

        self.name = model
        self._torch = torch
        # Loads from the local Hugging Face cache; with HF_HUB_OFFLINE=1 no token is needed.
        self._pipeline = Pipeline.from_pretrained(model)
        self._pipeline.to(torch.device(device))

    def diarize(self, audio: np.ndarray) -> list[LocalSpeaker]:
        waveform = self._torch.from_numpy(np.ascontiguousarray(audio, dtype=np.float32)).unsqueeze(0)
        out = self._pipeline({"waveform": waveform, "sample_rate": SAMPLE_RATE})
        # Embedding rows follow speaker_diarization's labels; the exclusive view has no overlap, which word assignment needs.
        labels = out.speaker_diarization.labels()
        exclusive = out.exclusive_speaker_diarization
        embeddings = out.speaker_embeddings
        speakers: list[LocalSpeaker] = []
        for i, label in enumerate(labels):
            embedding = None if embeddings is None or i >= len(embeddings) else np.asarray(embeddings[i], dtype=np.float32)
            turns = [(float(s.start), float(s.end)) for s in exclusive.label_timeline(label)] if label in exclusive.labels() else []
            speakers.append(LocalSpeaker(label, embedding, turns))
        return speakers
```

`speech/src/speech/diarization.py`:

```python
"""Every step, the last window of audio through the diarizer, and its local speakers through the registry."""

import time
from collections import deque
from typing import Callable

import numpy as np

from speech.clock import SAMPLE_RATE
from speech.diarizer import Diarizer, LocalSpeaker
from speech.events import DiarTurns, DiarWindow, Event, Match, SessionConfig, SpeakerMerged, SpeakerNew, Turn
from speech.registry import Registry


def _usable(local: LocalSpeaker, min_speech_s: float) -> bool:
    e = local.embedding
    if local.speech_s < min_speech_s or e is None or not local.turns:
        return False
    return bool(np.all(np.isfinite(e))) and bool(np.any(e != 0))


class Diarization:
    def __init__(self, config: SessionConfig, diarizer: Diarizer, now: Callable[[], float] = time.time) -> None:
        self.config = config
        self.diarizer = diarizer
        self.now = now
        self.registry = Registry(config.match_threshold, config.merge_threshold)
        self.gpu_ms = 0.0
        self._ring: deque[np.ndarray] = deque()
        self._ring_samples = 0
        self._next_step = config.diar_step_s
        self._next_merge = config.merge_every_s

    def push(self, frame: np.ndarray, t1: float) -> list[Event]:
        self._ring.append(frame)
        self._ring_samples += len(frame)
        limit = int(self.config.diar_window_s * SAMPLE_RATE)
        while self._ring_samples - len(self._ring[0]) >= limit:
            self._ring_samples -= len(self._ring.popleft())
        if t1 < self._next_step:
            return []
        while self._next_step <= t1:
            self._next_step += self.config.diar_step_s
        events = self._window(t1)
        if t1 >= self._next_merge:
            while self._next_merge <= t1:
                self._next_merge += self.config.merge_every_s
            events += [SpeakerMerged(speaker_id=gone, into=kept, score=score) for gone, kept, score in self.registry.merge()]
        return events

    def _window(self, t1: float) -> list[Event]:
        audio = np.concatenate(list(self._ring))
        w0 = round(max(0.0, t1 - len(audio) / SAMPLE_RATE), 3)
        before = self.now()
        locals_ = self.diarizer.diarize(audio)
        self.gpu_ms = round((self.now() - before) * 1000.0, 1)

        usable = [s for s in locals_ if _usable(s, self.config.min_speech_s)]
        assignments = self.registry.match([(s.embedding, w0 + s.turns[0][0], w0 + s.turns[-1][1]) for s in usable])
        by_label = dict(zip((s.label for s in usable), assignments))

        events: list[Event] = []
        matches: list[Match] = []
        turns: list[Turn] = []
        for local in locals_:
            a = by_label.get(local.label)
            if a is None:
                matches.append(Match(local=local.label, speech_s=round(local.speech_s, 1), speaker_id=None, scores={}))
                continue
            if a.new:
                events.append(SpeakerNew(speaker_id=a.speaker_id, first_seen_t=round(w0 + local.turns[0][0], 3)))
            matches.append(Match(local=local.label, speech_s=round(local.speech_s, 1), speaker_id=a.speaker_id, scores=a.scores, new=a.new))
            turns += [Turn(t0=round(w0 + x, 3), t1=round(w0 + y, 3), speaker_id=a.speaker_id) for x, y in local.turns]
        turns.sort(key=lambda t: t.t0)
        events.append(DiarTurns(window=DiarWindow(t0=w0, t1=round(t1, 3)), turns=turns, matches=matches, gpu_ms=self.gpu_ms))
        return events
```

- [ ] **Step 4: Run to verify they pass**

Run: `cd speech && .venv/bin/pytest -q`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add speech/src/speech/diarizer.py speech/src/speech/diarization.py speech/tests/test_diarization.py
git commit -m "feat(speech): windowed diarization stepper over the registry"
```

---

## Task 4: Wire diarization into the session loop and the server; GPU test on the box

**Files:**
- Modify: `speech/src/speech/session.py`
- Modify: `speech/src/speech/server.py`
- Modify: `speech/tests/test_session.py`, `speech/tests/test_server.py`
- Create: `speech/tests/test_pyannote_gpu.py`
- Modify: `deploy/run-speech.sh`

**Interfaces:**
- Consumes: `Diarization`, `Diarizer`, `FakeDiarizer`, `LocalSpeaker`, `PyannoteDiarizer`, `DEFAULT_DIAR_MODEL` (Task 3); `DiarTurns`, `SpeakerNew`, `Health.gpu_ms_diar` (Task 1).
- Produces:
  - `run_session(start, source, transcriber, recorder=None, now=time.time, stop=None, diarizer: Diarizer | None = None)`. When `diarizer` is given and `start.config.diarize` is true, every decoded frame also goes to a `Diarization(start.config, diarizer, now)`. The frame's events are yielded after the ASR events of that same frame, and each is recorded. `SessionStarted.models` gains `"diarization": diarizer.name` when diarization is on. Every `Health` carries `gpu_ms_diar=diarization.gpu_ms` (0.0 when off).
  - `create_app(transcriber_factory, data_root, diarizer_factory: Callable[[], Diarizer] | None = None)`. The diarizer is loaded once per process under a lock, like the transcriber, and only when a session asks for it. `/healthz` answers `{"status": "ok", "model_loaded": bool, "diarizer_loaded": bool}`.
  - `main()` passes `lambda: PyannoteDiarizer(model=os.environ.get("SPEECH_DIAR_MODEL", DEFAULT_DIAR_MODEL))`.

- [ ] **Step 1: Write the failing tests**

Append to `speech/tests/test_session.py`:

```python
from speech.diarizer import FakeDiarizer, LocalSpeaker
from speech.events import DiarTurns, SessionConfig, SpeakerNew


def test_diarization_events_follow_the_frame_that_completed_the_step():
    frames = [LOUD] * 20 + [QUIET] * 2  # 11 s
    diarizer = FakeDiarizer([[LocalSpeaker("SPEAKER_00", np.array([1.0, 0.0], dtype=np.float32), [(0.0, 9.0)])]])
    transcriber = FakeTranscriber([[Word(w="hi", t0=0.0, t1=0.5, p=1.0)]])
    start = StartMessage(session_id="s1", file="x.wav")
    events = list(run_session(start, ListSource(frames), transcriber, now=ticking(0.0), diarizer=diarizer))
    assert events[0].models == {"asr": "fake", "diarization": "fake"}
    kinds = [type(e).__name__ for e in events]
    assert kinds.index("SpeakerNew") < kinds.index("DiarTurns")
    turns = next(e for e in events if isinstance(e, DiarTurns))
    assert (turns.window.t0, turns.window.t1) == (0.0, 10.0)
    assert diarizer.calls == [10.0]


def test_diarize_false_or_no_diarizer_means_no_speaker_events():
    frames = [LOUD] * 22
    start = StartMessage(session_id="s1", file="x.wav", config=SessionConfig(diarize=False))
    diarizer = FakeDiarizer([])
    events = list(run_session(start, ListSource(frames), FakeTranscriber([]), now=ticking(0.0), diarizer=diarizer))
    assert diarizer.calls == [] and not any(isinstance(e, (DiarTurns, SpeakerNew)) for e in events)
    assert "diarization" not in events[0].models
    events = list(run_session(StartMessage(session_id="s1", file="x.wav"), ListSource(frames), FakeTranscriber([]), now=ticking(0.0)))
    assert not any(isinstance(e, DiarTurns) for e in events)


def test_health_carries_the_last_diarization_time():
    frames = [LOUD] * 10 + [QUIET] + [LOUD] * 10 + [QUIET]  # chunks end at 5.5 s and 11 s; the window runs at 10 s
    diarizer = FakeDiarizer([[]])
    transcriber = FakeTranscriber([[Word(w="a", t0=0.0, t1=0.5, p=1.0)], [Word(w="b", t0=0.0, t1=0.5, p=1.0)]])
    start = StartMessage(session_id="s1", file="x.wav")
    events = list(run_session(start, ListSource(frames), transcriber, now=ticking(0.1), diarizer=diarizer))
    healths = [e for e in events if isinstance(e, Health)]
    assert healths[0].gpu_ms_diar == 0.0
    assert healths[-1].gpu_ms_diar > 0.0
```

In `speech/tests/test_server.py`, find how the existing tests build the app (they pass a fake transcriber factory to `create_app`). Add a test next to the existing healthz test. It builds the app with `diarizer_factory=lambda: FakeDiarizer([])`, calls `/healthz`, and asserts the body is exactly `{"status": "ok", "model_loaded": False, "diarizer_loaded": False}`. Extend the existing session round-trip test, the one that sends a start message for a file source and reads events until `session.ended`, so it passes a `diarizer_factory`. Then assert `/healthz` reports `diarizer_loaded: True` after the session. Use the file's existing fixtures and helpers; do not invent new ones.

- [ ] **Step 2: Run to verify they fail**

Run: `cd speech && .venv/bin/pytest tests/test_session.py tests/test_server.py -q`
Expected: FAIL with `TypeError: run_session() got an unexpected keyword argument 'diarizer'`.

- [ ] **Step 3: Implement**

`speech/src/speech/session.py`:
- Import `Diarization` and `Diarizer`.
- Add the keyword `diarizer: Diarizer | None = None` to `run_session`.
- Before the loop: `diarization = Diarization(start.config, diarizer, now) if diarizer is not None and start.config.diarize else None`.
- `models={"asr": transcriber.name, **({"diarization": diarizer.name} if diarization else {})}`.
- In `transcribe`, the `Health` gains `gpu_ms_diar=diarization.gpu_ms if diarization else 0.0`.
- In the frame loop, after the chunk handling:

```python
            if diarization:
                for event in diarization.push(frame, clock.t):
                    yield record(event)
```

`speech/src/speech/server.py`:
- Import `Diarizer` and `DEFAULT_DIAR_MODEL, PyannoteDiarizer` from `speech.diarizer`.
- `create_app` gains `diarizer_factory: Callable[[], Diarizer] | None = None`. Keep a second slot `state["diarizer"]` and a function `diarizer() -> Diarizer | None` that returns `None` when there is no factory and otherwise loads once under the same lock pattern.
- `/healthz` adds `"diarizer_loaded": state["diarizer"] is not None`.
- In `work()`: `run_session(start, source, transcriber(), recorder=recorder, stop=stop, diarizer=diarizer() if start.config.diarize else None)`. The diarizer is loaded inside `work()`, so a load failure takes the existing path: it becomes a `SessionEnded(error)`.
- `main()`:

```python
    diar_model = os.environ.get("SPEECH_DIAR_MODEL", DEFAULT_DIAR_MODEL)
    app = create_app(
        lambda: WhisperTranscriber(model=model),
        data_root=Path(os.environ.get("SPEECH_DATA", "data")),
        diarizer_factory=lambda: PyannoteDiarizer(model=diar_model),
    )
```

`deploy/run-speech.sh`: after the `SPEECH_MODEL` export add:

```bash
export SPEECH_DIAR_MODEL="${SPEECH_DIAR_MODEL:-pyannote/speaker-diarization-community-1}"
# The pyannote model is gated; it is in this user's Hugging Face cache, so load it offline and need no token.
export HF_HUB_OFFLINE="${HF_HUB_OFFLINE:-1}"
```

`speech/tests/test_pyannote_gpu.py` (opt in; the GPU box only):

```python
"""Runs the real pipeline on recorded audio. Opt in: SPEECH_GPU_AUDIO=<path to a 16 kHz s16le audio.raw>."""

import os

import numpy as np
import pytest

from speech.diarization import Diarization
from speech.events import DiarTurns, SessionConfig

AUDIO = os.environ.get("SPEECH_GPU_AUDIO")

pytestmark = pytest.mark.skipif(not AUDIO, reason="set SPEECH_GPU_AUDIO to run on the GPU box")


def test_three_minutes_of_recorded_audio():
    from speech.diarizer import PyannoteDiarizer

    raw = np.fromfile(AUDIO, dtype=np.int16)[: 16000 * 180].astype(np.float32) / 32768.0
    d = Diarization(SessionConfig(), PyannoteDiarizer())
    events = []
    t = 0.0
    for i in range(0, len(raw), 8000):
        frame = raw[i : i + 8000]
        t = round(t + len(frame) / 16000, 3)
        events += d.push(frame, t)
    windows = [e for e in events if isinstance(e, DiarTurns)]
    assert len(windows) == 18
    assert all(w.window.t0 >= 0 and w.window.t1 > w.window.t0 for w in windows)
    assert all(b.window.t1 > a.window.t1 for a, b in zip(windows, windows[1:]))
    speakers = {t.speaker_id for w in windows for t in w.turns}
    assert 1 <= len(speakers) <= 6, speakers
    assert all(t.t0 >= w.window.t0 - 1e-6 and t.t1 <= w.window.t1 + 1e-6 for w in windows for t in w.turns)
```

- [ ] **Step 4: Run the local suite**

Run: `cd speech && .venv/bin/pytest -q`
Expected: all PASS, and `test_pyannote_gpu.py` reports 1 skipped.

- [ ] **Step 5: Run the GPU test on the box, in a scratch copy (not the production clone)**

From the repo root:

```bash
tar cz --exclude=.venv --exclude=data --exclude='*.egg-info' --exclude=.pytest_cache --exclude=__pycache__ speech | /root/ai/fiber/vps/monash.sh 'rm -rf ~/yt-stream-dev/speech && mkdir -p ~/yt-stream-dev && tar xz -C ~/yt-stream-dev'
/root/ai/fiber/vps/monash.sh 'source ~/miniforge3/bin/activate diarize && cd ~/yt-stream-dev/speech && HF_HUB_OFFLINE=1 SPEECH_GPU_AUDIO=$HOME/yt-stream/data/f36d44d2-14e5-49d9-b078-abd3ba6fb320/audio.raw PYTHONPATH=src python -m pytest -q tests/test_pyannote_gpu.py tests/test_diarization.py tests/test_registry.py 2>&1 | tail -5'
```

Expected: all PASS (the GPU test takes about 30 s). `~/yt-stream-dev` is a scratch directory owned by this phase; never touch `~/yt-stream` or `~/projects/yt-stream`. If the GPU test fails on the speaker-count bound, print the speakers and report back. Do not widen the bound without saying so in the report.

- [ ] **Step 6: Commit**

```bash
git add speech/src/speech/session.py speech/src/speech/server.py speech/tests/test_session.py speech/tests/test_server.py speech/tests/test_pyannote_gpu.py deploy/run-speech.sh
git commit -m "feat(speech): diarize live sessions with the cached pyannote pipeline"
```

---

## Task 5: Backend contract, migration and repositories for speakers

**Files:**
- Create: `backend/db/migrations/003_speakers.sql`
- Modify: `backend/src/contracts.ts`
- Create: `backend/src/repositories/speakers.ts`
- Create: `backend/src/repositories/diarization.ts`
- Modify: `backend/src/repositories/segments.ts`
- Test: `backend/test/speakers-repo.test.ts`, `backend/test/contracts.test.ts`

**Interfaces:**
- Consumes: the speech wire shapes of Task 1.
- Produces (TypeScript, used by Tasks 6 to 8):
  - `contracts.ts`:
    - `Turn = z.object({ t0: z.number(), t1: z.number(), speaker_id: z.string() })`
    - `Match = z.object({ local: z.string(), speech_s: z.number(), speaker_id: z.string().nullable(), scores: z.record(z.string(), z.number()), new: z.boolean() })`
    - `DiarWindow = z.object({ t0: z.number(), t1: z.number() })`
    - `SpeechEvent` gains `{ type: "diar.turns", window: DiarWindow, turns: z.array(Turn), matches: z.array(Match), gpu_ms: z.number() }`, `{ type: "speaker.new", speaker_id: z.string(), first_seen_t: z.number() }` and `{ type: "speaker.merged", speaker_id: z.string(), into: z.string(), score: z.number() }`. Speech `health` gains `gpu_ms_diar: z.number().default(0)`.
    - `export type DiarTurnsEvent = Extract<SpeechEvent, { type: "diar.turns" }>`, and likewise `SpeakerNewEvent` and `SpeakerMergedEvent`.
    - `Speaker = z.object({ speaker_id: z.string(), first_seen_t: z.number(), last_seen_t: z.number(), talk_s: z.number(), merged_into: z.string().nullable() })`
    - `WindowRecord = z.object({ id: z.number(), t0: z.number(), t1: z.number(), gpu_ms: z.number(), matches: z.array(Match) })`
    - `SpeakerDetail = z.object({ speaker: Speaker, windows: z.array(WindowRecord) })`
    - `TurnsUpdate = z.object({ window: DiarWindow, turns: z.array(Turn) })`
    - `Health` (the api one) gains `gpu_ms_diar: z.number()`.
    - `Snapshot` gains `speakers: z.array(Speaker)`.
    - `LiveEvent` gains `segment.updated` (data `Segment`), `turns` (data `TurnsUpdate`) and `speaker` (data `Speaker`).
  - `repositories/speakers.ts`:
    - `upsert(db, sessionId, input: { speakerId: string; firstSeenT: number; lastSeenT: number; talkS?: number }): Promise<Speaker>`. It inserts, or on conflict sets `first_seen_t = least(...)` and `last_seen_t = greatest(...)`, and sets `talk_s = coalesce($talkS, speakers.talk_s)`.
    - `markMerged(db, sessionId, speakerId: string, into: string): Promise<Speaker | null>`
    - `list(db, sessionId): Promise<Speaker[]>`, ordered by `first_seen_t`.
    - `get(db, sessionId, speakerId): Promise<Speaker | null>`
  - `repositories/diarization.ts`:
    - `insertWindow(db, sessionId, input: { t0: number; t1: number; gpuMs: number; matches: Match[]; turns: Turn[] }): Promise<WindowRecord>`. It inserts the window and all its turns (the turns in one statement with `unnest`).
    - `windowsFor(db, sessionId, speakerId, limit = 30): Promise<WindowRecord[]>`: the newest windows in which any match has this `speaker_id`, newest first.
  - `repositories/segments.ts`:
    - `overlapping(db, sessionId, from: number, to: number): Promise<Segment[]>`: `t1 > from and t0 < to`, ordered by `t0`.
    - `updateWords(db, id: number, words: Word[]): Promise<Segment>`. It throws `TerminalError` when the id is missing.

- [ ] **Step 1: Write the migration** `backend/db/migrations/003_speakers.sql`:

```sql
-- Phase 2: speakers. Additive only; the previous image never reads these tables.

-- One row per registry speaker of a session. merged_into names the survivor when the registry folded this one in.
create table speakers (
  session_id   uuid not null references sessions (id),
  speaker_id   text not null,
  first_seen_t double precision not null,
  last_seen_t  double precision not null,
  talk_s       double precision not null default 0,
  merged_into  text,
  created_at   timestamptz not null default now(),
  primary key (session_id, speaker_id)
);

-- One row per diarization window, with every local speaker's scores: the audit trail of a label.
create table diar_windows (
  id         bigserial primary key,
  session_id uuid not null references sessions (id),
  t0         double precision not null,
  t1         double precision not null,
  gpu_ms     double precision not null,
  matches    jsonb not null,
  created_at timestamptz not null default now()
);
create index diar_windows_session_t0 on diar_windows (session_id, t0);

-- Turns as each window saw them. Rows are never superseded in place: for any instant the
-- window with the latest t0 covering it is in force (backend/src/pipeline/timeline.ts).
create table turns (
  id         bigserial primary key,
  session_id uuid not null references sessions (id),
  window_id  bigint not null references diar_windows (id),
  t0         double precision not null,
  t1         double precision not null,
  speaker_id text not null
);
create index turns_session_t0 on turns (session_id, t0);
```

- [ ] **Step 2: Write the failing tests**

Append to `backend/test/contracts.test.ts` (follow its existing import style):

```ts
test("speech speaker events parse, and health without gpu_ms_diar defaults to 0", () => {
  const turns = SpeechEvent.parse({
    type: "diar.turns",
    window: { t0: 0, t1: 60 },
    turns: [{ t0: 1, t1: 4.2, speaker_id: "S1" }],
    matches: [{ local: "SPEAKER_00", speech_s: 24.9, speaker_id: "S1", scores: { S1: 0.98 }, new: false }],
    gpu_ms: 1612.3,
  });
  expect(turns.type).toBe("diar.turns");
  expect(SpeechEvent.parse({ type: "speaker.new", speaker_id: "S3", first_seen_t: 31.2 }).type).toBe("speaker.new");
  expect(SpeechEvent.parse({ type: "speaker.merged", speaker_id: "S5", into: "S2", score: 0.81 }).type).toBe("speaker.merged");
  const health = SpeechEvent.parse({ type: "health", t: 1, lag_s: 0, gpu_ms_asr: 1, buffer_s: 0 });
  expect(health.type === "health" && health.gpu_ms_diar).toBe(0);
});
```

`backend/test/speakers-repo.test.ts`:

```ts
import { afterAll, expect, test } from "vitest";

import { closePool } from "../src/db";
import * as diarization from "../src/repositories/diarization";
import * as segments from "../src/repositories/segments";
import * as sessions from "../src/repositories/sessions";
import * as speakers from "../src/repositories/speakers";
import { inRollback } from "./db";

afterAll(closePool);

const URL = "https://www.youtube.com/watch?v=QB5BNdBFujE";
const newSession = (tx: Parameters<typeof sessions.create>[0]) => sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });

test("upsert creates a speaker, then widens its seen range and keeps talk time unless given", async () => {
  await inRollback(async (tx) => {
    const s = await newSession(tx);
    expect(await speakers.upsert(tx, s.id, { speakerId: "S1", firstSeenT: 5, lastSeenT: 5 })).toEqual({
      speaker_id: "S1", first_seen_t: 5, last_seen_t: 5, talk_s: 0, merged_into: null,
    });
    await speakers.upsert(tx, s.id, { speakerId: "S1", firstSeenT: 8, lastSeenT: 20, talkS: 12.5 });
    const again = await speakers.upsert(tx, s.id, { speakerId: "S1", firstSeenT: 3, lastSeenT: 10 });
    expect(again).toMatchObject({ first_seen_t: 3, last_seen_t: 20, talk_s: 12.5 });
  });
});

test("markMerged names the survivor, list orders by first seen, get answers null for unknown", async () => {
  await inRollback(async (tx) => {
    const s = await newSession(tx);
    await speakers.upsert(tx, s.id, { speakerId: "S2", firstSeenT: 9, lastSeenT: 9 });
    await speakers.upsert(tx, s.id, { speakerId: "S1", firstSeenT: 1, lastSeenT: 1 });
    expect((await speakers.markMerged(tx, s.id, "S2", "S1"))?.merged_into).toBe("S1");
    expect((await speakers.list(tx, s.id)).map((x) => x.speaker_id)).toEqual(["S1", "S2"]);
    expect(await speakers.get(tx, s.id, "S9")).toBeNull();
    expect(await speakers.markMerged(tx, s.id, "S9", "S1")).toBeNull();
  });
});

test("insertWindow stores the window and its turns; windowsFor finds windows a speaker was matched in", async () => {
  await inRollback(async (tx) => {
    const s = await newSession(tx);
    const m = (sid: string | null) => ({ local: "SPEAKER_00", speech_s: 5, speaker_id: sid, scores: {}, new: false });
    const w1 = await diarization.insertWindow(tx, s.id, { t0: 0, t1: 10, gpuMs: 100, matches: [m("S1")], turns: [{ t0: 1, t1: 4, speaker_id: "S1" }] });
    await diarization.insertWindow(tx, s.id, { t0: 0, t1: 20, gpuMs: 110, matches: [m("S2")], turns: [] });
    const w3 = await diarization.insertWindow(tx, s.id, { t0: 0, t1: 30, gpuMs: 120, matches: [m("S1"), m(null)], turns: [] });
    expect(w1).toMatchObject({ t0: 0, t1: 10, gpu_ms: 100 });
    expect((await diarization.windowsFor(tx, s.id, "S1")).map((w) => w.id)).toEqual([w3.id, w1.id]);
    const { rows } = await tx.query("select t0, t1, speaker_id from turns where window_id = $1", [w1.id]);
    expect(rows).toEqual([{ t0: 1, t1: 4, speaker_id: "S1" }]);
  });
});

test("overlapping finds segments crossing a range; updateWords replaces words", async () => {
  await inRollback(async (tx) => {
    const s = await newSession(tx);
    const word = { w: "a", t0: 0, t1: 1, p: 1, speaker_id: null };
    for (const [t0, t1] of [[0, 5], [5, 10], [12, 15]] as const) await segments.insert(tx, s.id, { t0, t1, text: "a", words: [{ ...word, t0, t1 }] });
    const hits = await segments.overlapping(tx, s.id, 4, 12);
    expect(hits.map((x) => x.t0)).toEqual([0, 5]);
    const updated = await segments.updateWords(tx, hits[0]!.id, [{ ...word, speaker_id: "S1" }]);
    expect(updated.words[0]?.speaker_id).toBe("S1");
    await expect(segments.updateWords(tx, 987654321, [])).rejects.toThrow(/not found/);
  });
});
```

- [ ] **Step 3: Run to verify they fail**

Run: `cd backend && docker compose -f compose.local.yaml up -d && pnpm test`
Expected: FAIL. `speakers-repo.test.ts` cannot resolve `../src/repositories/speakers`, and the contracts test fails on `diar.turns`. The global setup applies migration 003 to `yt_stream_test`; if it does not, read `test/global-setup.ts` and run the migrations the way it expects.

- [ ] **Step 4: Implement**

In `contracts.ts`, add the schemas listed under Interfaces. Keep the file under 200 lines; if it goes over, move the speaker schemas (`Turn`, `Match`, `DiarWindow`, `Speaker`, `WindowRecord`, `SpeakerDetail`, `TurnsUpdate`) to `src/contracts-speakers.ts` and re-export them from `contracts.ts` with `export * from "./contracts-speakers"`. Add the three events to `SpeechEvent`, `gpu_ms_diar` to both health shapes, `speakers` to `Snapshot`, and the three live events to `LiveEvent`:

```ts
  z.object({ seq: z.number(), type: z.literal("segment.updated"), data: Segment }),
  z.object({ seq: z.number(), type: z.literal("turns"), data: TurnsUpdate }),
  z.object({ seq: z.number(), type: z.literal("speaker"), data: Speaker }),
```

Existing code must keep compiling. `SpeechEvent`'s inferred type makes `gpu_ms_diar` required, so every test fixture typed `SpeechEvent` that builds a `health` needs `gpu_ms_diar: 0` added. This applies to `test/session-runner.test.ts` and any other file type-check flags.
- `session-runner.ts`'s health branch spreads `rest`, which now includes `gpu_ms_diar`, so it flows through unchanged.
- `buildSnapshot` must now return `speakers`: add `speakers: await speakers.list(db, session.id)` in `src/routes/snapshot.ts`.
- The `switch` in `handle` must stay exhaustive: add the three new cases as `return;` for now. Task 7 fills them.

`repositories/speakers.ts`:

```ts
import { Speaker } from "../contracts";
import type { Queryable } from "../db";

interface Row {
  speaker_id: string;
  first_seen_t: number;
  last_seen_t: number;
  talk_s: number;
  merged_into: string | null;
}

const COLUMNS = "speaker_id, first_seen_t, last_seen_t, talk_s, merged_into";
const toSpeaker = (row: Row): Speaker => Speaker.parse(row);

export async function upsert(
  db: Queryable,
  sessionId: string,
  input: { speakerId: string; firstSeenT: number; lastSeenT: number; talkS?: number },
): Promise<Speaker> {
  const { rows } = await db.query<Row>(
    `insert into speakers (session_id, speaker_id, first_seen_t, last_seen_t, talk_s)
     values ($1, $2, $3, $4, coalesce($5, 0))
     on conflict (session_id, speaker_id) do update set
       first_seen_t = least(speakers.first_seen_t, excluded.first_seen_t),
       last_seen_t = greatest(speakers.last_seen_t, excluded.last_seen_t),
       talk_s = coalesce($5, speakers.talk_s)
     returning ${COLUMNS}`,
    [sessionId, input.speakerId, input.firstSeenT, input.lastSeenT, input.talkS ?? null],
  );
  return toSpeaker(rows[0]!);
}

export async function markMerged(db: Queryable, sessionId: string, speakerId: string, into: string): Promise<Speaker | null> {
  const { rows } = await db.query<Row>(
    `update speakers set merged_into = $3 where session_id = $1 and speaker_id = $2 returning ${COLUMNS}`,
    [sessionId, speakerId, into],
  );
  return rows[0] ? toSpeaker(rows[0]) : null;
}

export async function list(db: Queryable, sessionId: string): Promise<Speaker[]> {
  const { rows } = await db.query<Row>(`select ${COLUMNS} from speakers where session_id = $1 order by first_seen_t asc, speaker_id asc`, [sessionId]);
  return rows.map(toSpeaker);
}

export async function get(db: Queryable, sessionId: string, speakerId: string): Promise<Speaker | null> {
  const { rows } = await db.query<Row>(`select ${COLUMNS} from speakers where session_id = $1 and speaker_id = $2`, [sessionId, speakerId]);
  return rows[0] ? toSpeaker(rows[0]) : null;
}
```

`repositories/diarization.ts`:

```ts
import { WindowRecord, type Match, type Turn } from "../contracts";
import type { Queryable } from "../db";

interface Row {
  id: string;
  t0: number;
  t1: number;
  gpu_ms: number;
  matches: Match[];
}

const COLUMNS = "id, t0, t1, gpu_ms, matches";
// bigserial comes back as a string from pg.
const toWindow = (row: Row): WindowRecord => WindowRecord.parse({ ...row, id: Number(row.id) });

export async function insertWindow(
  db: Queryable,
  sessionId: string,
  input: { t0: number; t1: number; gpuMs: number; matches: Match[]; turns: Turn[] },
): Promise<WindowRecord> {
  const { rows } = await db.query<Row>(
    `insert into diar_windows (session_id, t0, t1, gpu_ms, matches) values ($1, $2, $3, $4, $5) returning ${COLUMNS}`,
    [sessionId, input.t0, input.t1, input.gpuMs, JSON.stringify(input.matches)],
  );
  const window = toWindow(rows[0]!);
  if (input.turns.length > 0) {
    await db.query(
      `insert into turns (session_id, window_id, t0, t1, speaker_id)
       select $1, $2, * from unnest($3::float8[], $4::float8[], $5::text[])`,
      [sessionId, window.id, input.turns.map((t) => t.t0), input.turns.map((t) => t.t1), input.turns.map((t) => t.speaker_id)],
    );
  }
  return window;
}

export async function windowsFor(db: Queryable, sessionId: string, speakerId: string, limit = 30): Promise<WindowRecord[]> {
  const { rows } = await db.query<Row>(
    `select ${COLUMNS} from diar_windows
     where session_id = $1 and matches @> $2::jsonb
     order by t1 desc, id desc limit $3`,
    [sessionId, JSON.stringify([{ speaker_id: speakerId }]), limit],
  );
  return rows.map(toWindow);
}
```

`repositories/segments.ts`, add:

```ts
export async function overlapping(db: Queryable, sessionId: string, from: number, to: number): Promise<Segment[]> {
  const { rows } = await db.query<Row>(
    `select ${COLUMNS} from segments where session_id = $1 and t1 > $2 and t0 < $3 order by t0 asc`,
    [sessionId, from, to],
  );
  return rows.map(toSegment);
}

export async function updateWords(db: Queryable, id: number, words: Word[]): Promise<Segment> {
  const { rows } = await db.query<Row>(`update segments set words = $2 where id = $1 returning ${COLUMNS}`, [id, JSON.stringify(words)]);
  if (!rows[0]) throw new TerminalError(`segment ${id} not found`);
  return toSegment(rows[0]);
}
```

(import `TerminalError` from `../lib/errors`). `segments_session_t0` already serves `overlapping`.

Note: `updateWords` rewrites the `words` column of an existing row. The global constraint forbids overwriting *rows*, meaning deleting or replacing records. Refining the speaker labels on a segment is the designed correction path of spec 5.2, and the raw ASR words stay in `events` untouched, so this is allowed.

- [ ] **Step 5: Run to verify they pass**

Run: `cd backend && pnpm test && pnpm type-check`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/db/migrations/003_speakers.sql backend/src/contracts*.ts backend/src/repositories backend/src/routes/snapshot.ts backend/src/ingest/session-runner.ts backend/test/speakers-repo.test.ts backend/test/contracts.test.ts
git commit -m "feat(backend): speakers, windows and turns schema and repositories"
```

---

## Task 6: Pure timeline and word assignment

**Files:**
- Create: `backend/src/pipeline/timeline.ts`
- Create: `backend/src/pipeline/assign.ts`
- Test: `backend/test/timeline.test.ts`, `backend/test/assign.test.ts`

**Interfaces:**
- Consumes: `Turn`, `Word` types from `contracts.ts` (Task 5).
- Produces:
  - `timeline.ts`:
    - `interface TimelineWindow { t0: number; t1: number; turns: Turn[] }`
    - `interface Timeline { windows: TimelineWindow[]; finalTalk: Record<string, number>; aliases: Record<string, string> }`
    - `emptyTimeline(): Timeline`
    - `pushWindow(tl: Timeline, w: TimelineWindow, keep = 12): Timeline`. It inserts `w` in `t0` order. While more than `keep` windows are held, it drops the oldest and adds the talk time of its clipped turns (`[w.t0, next.t0)`) to `finalTalk`.
    - `effectiveTurns(windows: TimelineWindow[]): Turn[]`. Window i's turns are clipped to `[w_i.t0, w_{i+1}.t0)`; the last window is clipped to `[t0, t1]`. Empty clips are dropped and the result is sorted by `t0`.
    - `currentTurns(tl: Timeline): Turn[]`, which is `effectiveTurns(tl.windows)` with every `speaker_id` resolved through the aliases.
    - `resolve(tl: Timeline, id: string): string`. It follows `aliases` to the end (with a guard of 32 hops against cycles).
    - `addAlias(tl: Timeline, from: string, into: string): Timeline`
    - `talkSeconds(tl: Timeline): Record<string, number>`. It is `finalTalk` (resolved) plus the durations of `currentTurns`, keyed by resolved id, with each value rounded to 0.1.
  - `assign.ts`:
    - `speakerAt(turns: Turn[], t0: number, t1: number): string | null`. It returns the speaker of the turn with the largest overlap with `[t0, t1]`, and `null` when no turn overlaps by more than 0. On a tie the earlier turn wins.
    - `assignWords(words: ReadonlyArray<Omit<Word, "speaker_id"> & { speaker_id?: string | null }>, turns: Turn[]): Word[]`. A zero-length word (`t0 === t1`) is looked up as `[t0 - 0.01, t1 + 0.01]`.
    - `sameSpeakers(a: Word[], b: Word[]): boolean`

- [ ] **Step 1: Write the failing tests**

`backend/test/timeline.test.ts`:

```ts
import { describe, expect, test } from "vitest";

import { addAlias, currentTurns, effectiveTurns, emptyTimeline, pushWindow, resolve, talkSeconds, type TimelineWindow } from "../src/pipeline/timeline";

const turn = (t0: number, t1: number, speaker_id: string) => ({ t0, t1, speaker_id });
const win = (t0: number, t1: number, turns: ReturnType<typeof turn>[]): TimelineWindow => ({ t0, t1, turns });

describe("effectiveTurns", () => {
  test.each([
    ["one window is taken whole", [win(0, 10, [turn(1, 4, "S1"), turn(4, 9, "S2")])], [turn(1, 4, "S1"), turn(4, 9, "S2")]],
    [
      "a later window wins the region it covers",
      [win(0, 10, [turn(0, 10, "S1")]), win(5, 15, [turn(5, 15, "S2")])],
      [turn(0, 5, "S1"), turn(5, 15, "S2")],
    ],
    [
      "an older turn is clipped at the next window's start and dropped when nothing is left",
      [win(0, 10, [turn(2, 3, "S1"), turn(6, 9, "S1")]), win(5, 15, [])],
      [turn(2, 3, "S1")],
    ],
    ["no windows, no turns", [], []],
  ])("%s", (_name, windows, expected) => {
    expect(effectiveTurns(windows)).toEqual(expected);
  });
});

test("pushWindow keeps at most `keep` windows and moves the dropped window's talk into finalTalk", () => {
  let tl = emptyTimeline();
  tl = pushWindow(tl, win(0, 10, [turn(0, 10, "S1")]), 2);
  tl = pushWindow(tl, win(5, 15, [turn(5, 15, "S2")]), 2);
  tl = pushWindow(tl, win(10, 20, [turn(10, 20, "S2")]), 2);
  expect(tl.windows.map((w) => w.t0)).toEqual([5, 10]);
  expect(tl.finalTalk).toEqual({ S1: 5 });
  expect(talkSeconds(tl)).toEqual({ S1: 5, S2: 15 });
});

test("a window that arrives out of order is placed by t0", () => {
  let tl = emptyTimeline();
  tl = pushWindow(tl, win(10, 20, []));
  tl = pushWindow(tl, win(0, 10, []));
  expect(tl.windows.map((w) => w.t0)).toEqual([0, 10]);
});

test("talkSeconds folds merged speakers into the survivor, also through chains", () => {
  let tl = pushWindow(emptyTimeline(), win(0, 30, [turn(0, 10, "S1"), turn(10, 20, "S2"), turn(20, 30, "S3")]));
  tl = addAlias(addAlias(tl, "S3", "S2"), "S2", "S1");
  expect(resolve(tl, "S3")).toBe("S1");
  expect(talkSeconds(tl)).toEqual({ S1: 30 });
  expect(currentTurns(tl).map((t) => t.speaker_id)).toEqual(["S1", "S1", "S1"]);
});

test("resolve survives an alias cycle", () => {
  const tl = addAlias(addAlias(emptyTimeline(), "S1", "S2"), "S2", "S1");
  expect(["S1", "S2"]).toContain(resolve(tl, "S1"));
});
```

`backend/test/assign.test.ts`:

```ts
import { expect, test } from "vitest";

import { assignWords, sameSpeakers, speakerAt } from "../src/pipeline/assign";

const turns = [
  { t0: 0, t1: 5, speaker_id: "S1" },
  { t0: 5, t1: 9, speaker_id: "S2" },
  { t0: 12, t1: 15, speaker_id: "S1" },
];

test.each([
  ["inside one turn", 1, 2, "S1"],
  ["straddling, the larger overlap wins", 4.5, 6, "S2"],
  ["an exact tie goes to the earlier turn", 4.5, 5.5, "S1"],
  ["in the gap between turns", 9.5, 11.5, null],
  ["after every turn", 20, 21, null],
  ["touching a boundary without overlap", 9, 10, null],
])("speakerAt %s", (_name, t0, t1, expected) => {
  expect(speakerAt(turns, t0, t1)).toBe(expected);
});

test("assignWords labels each word and leaves words outside every turn null", () => {
  const words = [
    { w: "a", t0: 1, t1: 1.5, p: 1 },
    { w: "b", t0: 10, t1: 10.5, p: 1 },
    { w: "c", t0: 13, t1: 13, p: 1 },
  ];
  expect(assignWords(words, turns).map((w) => w.speaker_id)).toEqual(["S1", null, "S1"]);
  expect(assignWords(words, []).map((w) => w.speaker_id)).toEqual([null, null, null]);
});

test("sameSpeakers compares labels only", () => {
  const a = assignWords([{ w: "a", t0: 1, t1: 2, p: 1 }], turns);
  const b = assignWords([{ w: "a", t0: 1, t1: 2, p: 1 }], [{ t0: 0, t1: 5, speaker_id: "S2" }]);
  expect(sameSpeakers(a, a)).toBe(true);
  expect(sameSpeakers(a, b)).toBe(false);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd backend && pnpm vitest run test/timeline.test.ts test/assign.test.ts`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement** `backend/src/pipeline/timeline.ts`:

```ts
import type { Turn } from "../contracts";

/**
 * Which speaker is in force at each instant. Windows overlap; for any instant the window
 * with the latest t0 covering it wins, so a window only ever speaks for [its t0, the next
 * window's t0). Windows older than `keep` are folded into finalTalk and forgotten.
 */
export interface TimelineWindow {
  t0: number;
  t1: number;
  turns: Turn[];
}

export interface Timeline {
  windows: TimelineWindow[];
  finalTalk: Record<string, number>;
  aliases: Record<string, string>;
}

export const emptyTimeline = (): Timeline => ({ windows: [], finalTalk: {}, aliases: {} });

function clip(turns: Turn[], from: number, to: number): Turn[] {
  return turns.flatMap((t) => {
    const t0 = Math.max(t.t0, from);
    const t1 = Math.min(t.t1, to);
    return t1 > t0 ? [{ ...t, t0, t1 }] : [];
  });
}

export function effectiveTurns(windows: TimelineWindow[]): Turn[] {
  return windows
    .flatMap((w, i) => clip(w.turns, w.t0, windows[i + 1]?.t0 ?? w.t1))
    .sort((a, b) => a.t0 - b.t0);
}

export function resolve(tl: Timeline, id: string): string {
  let current = id;
  for (let hop = 0; hop < 32 && tl.aliases[current] !== undefined; hop++) current = tl.aliases[current]!;
  return current;
}

export function addAlias(tl: Timeline, from: string, into: string): Timeline {
  return { ...tl, aliases: { ...tl.aliases, [from]: into } };
}

function addTalk(into: Record<string, number>, turns: Turn[], name: (id: string) => string): Record<string, number> {
  const out = { ...into };
  for (const t of turns) out[name(t.speaker_id)] = (out[name(t.speaker_id)] ?? 0) + (t.t1 - t.t0);
  return out;
}

export function pushWindow(tl: Timeline, w: TimelineWindow, keep = 12): Timeline {
  const windows = [...tl.windows, w].sort((a, b) => a.t0 - b.t0);
  let finalTalk = tl.finalTalk;
  while (windows.length > keep) {
    const dropped = windows.shift()!;
    finalTalk = addTalk(finalTalk, clip(dropped.turns, dropped.t0, windows[0]!.t0), (id) => id);
  }
  return { ...tl, windows, finalTalk };
}

export function currentTurns(tl: Timeline): Turn[] {
  return effectiveTurns(tl.windows).map((t) => ({ ...t, speaker_id: resolve(tl, t.speaker_id) }));
}

export function talkSeconds(tl: Timeline): Record<string, number> {
  const final: Record<string, number> = {};
  for (const [id, s] of Object.entries(tl.finalTalk)) final[resolve(tl, id)] = (final[resolve(tl, id)] ?? 0) + s;
  const total = addTalk(final, currentTurns(tl), (id) => id);
  return Object.fromEntries(Object.entries(total).map(([id, s]) => [id, Math.round(s * 10) / 10]));
}
```

`backend/src/pipeline/assign.ts`:

```ts
import type { Turn, Word } from "../contracts";

type RawWord = Omit<Word, "speaker_id"> & { speaker_id?: string | null };

/** Spec 5.2: the turn with the most time overlap, null when none overlaps at all. */
export function speakerAt(turns: Turn[], t0: number, t1: number): string | null {
  let best: string | null = null;
  let bestOverlap = 0;
  for (const turn of turns) {
    const overlap = Math.min(turn.t1, t1) - Math.max(turn.t0, t0);
    if (overlap > bestOverlap) {
      best = turn.speaker_id;
      bestOverlap = overlap;
    }
  }
  return best;
}

export function assignWords(words: ReadonlyArray<RawWord>, turns: Turn[]): Word[] {
  return words.map(({ speaker_id: _old, ...w }) => {
    // Whisper sometimes gives a word no duration; widen it so it can still overlap a turn.
    const [t0, t1] = w.t1 > w.t0 ? [w.t0, w.t1] : [w.t0 - 0.01, w.t1 + 0.01];
    return { ...w, speaker_id: speakerAt(turns, t0, t1) };
  });
}

export function sameSpeakers(a: Word[], b: Word[]): boolean {
  return a.length === b.length && a.every((w, i) => w.speaker_id === b[i]?.speaker_id);
}
```

- [ ] **Step 4: Run to verify they pass**

Run: `cd backend && pnpm vitest run test/timeline.test.ts test/assign.test.ts && pnpm type-check`
Expected: all PASS. (`effectiveTurns` sorts, so the tie rule in `speakerAt`, strictly greater, keeps the earlier turn.)

- [ ] **Step 5: Commit**

```bash
git add backend/src/pipeline backend/test/timeline.test.ts backend/test/assign.test.ts
git commit -m "feat(backend): speaker timeline and word assignment"
```

---

## Task 7: Speaker tracker in the session runner, and the speaker detail route

**Files:**
- Create: `backend/src/ingest/speaker-tracker.ts`
- Modify: `backend/src/ingest/session-runner.ts`
- Create: `backend/src/routes/speakers.routes.ts`
- Modify: `backend/src/app.ts`
- Test: `backend/test/session-runner.test.ts`, `backend/test/app.test.ts`

**Interfaces:**
- Consumes: Tasks 5 and 6 (repositories, `Timeline` functions, `assignWords`, `sameSpeakers`, contract types); `Hub` and `Queryable`.
- Produces:
  - `speaker-tracker.ts`:
    - `interface SpeakerTracker { assign(words: SpeechWord[]): Word[]; onTurns(event: DiarTurnsEvent): Promise<void>; onNew(event: SpeakerNewEvent): Promise<void>; onMerged(event: SpeakerMergedEvent): Promise<void> }`
    - `createSpeakerTracker(deps: { db: Queryable; hub: Hub; sessionId: string }): SpeakerTracker`
    - `SpeechWord` is `Omit<Word, "speaker_id">`. Export it from `contracts.ts` as `export type SpeechWord = Omit<Word, "speaker_id">` if it is not already exported.
  - The runner keeps one tracker per live session (`Map<string, SpeakerTracker>`). It is created in `connectSession` and deleted in `release`.
  - `GET /sessions/:id/speakers/:sid` answers `SpeakerDetail` (`{ speaker, windows }` with the newest 30 windows first). It returns 404 `{ error: "session not found" }` or `{ error: "speaker not found" }`.

Tracker behaviour (persist first, publish second, like the runner):
- `assign(words)`: `assignWords(words, currentTurns(timeline))`.
- `onTurns(e)`:
  1. `insertWindow(db, sessionId, { t0: e.window.t0, t1: e.window.t1, gpuMs: e.gpu_ms, matches: e.matches, turns: e.turns })`.
  2. `timeline = pushWindow(timeline, { t0, t1, turns })`.
  3. For each `segments.overlapping(db, sessionId, e.window.t0, e.window.t1)`, compute `next = assignWords(seg.words, currentTurns(timeline))`. When `!sameSpeakers(seg.words, next)`, run `updateWords` and publish `segment.updated`.
  4. `talk = talkSeconds(timeline)`. Refresh every speaker id that appears in `e.turns` (resolved), and every id whose talk differs from the last value this tracker published. Refresh means `speakers.upsert` with `talkS: talk[id] ?? 0`, then publish `speaker`. The seen range is the min `t0` and max `t1` of that id's turns in this window. An id with no turns in this window keeps its stored range: read it with `speakers.get`, and skip the id when no row exists.
  5. Publish `turns` with `{ window: e.window, turns: currentTurns(timeline).filter(t => t.t1 > e.window.t0) }`.
- `onNew(e)`: `speakers.upsert(db, sessionId, { speakerId: e.speaker_id, firstSeenT: e.first_seen_t, lastSeenT: e.first_seen_t })`, then publish `speaker`.
- `onMerged(e)`:
  - `timeline = addAlias(timeline, e.speaker_id, e.into)`.
  - `markMerged`, then publish `speaker` for the gone row.
  - Upsert the survivor with `talkS: talkSeconds(timeline)[e.into]`, its own seen range from `speakers.get`, widened by the gone row's range. Publish `speaker` for the survivor.
  - Stored segments are **not** rewritten. Clients resolve `merged_into` for display, and every later assignment already yields the survivor.

Runner changes (`session-runner.ts`):
- `asr.segment`: `const words = trackers.get(sessionId)?.assign(event.words) ?? event.words.map((w) => ({ ...w, speaker_id: null }))`.
- `case "diar.turns": await trackers.get(sessionId)?.onTurns(event); return;`, and likewise `speaker.new` → `onNew` and `speaker.merged` → `onMerged`.
- `release()` also deletes the tracker.
- Keep the file under 200 lines.

- [ ] **Step 1: Write the failing tests**

Append to `backend/test/session-runner.test.ts` (it already has `started`, `URL`, `inRollback`, `fakeSpeech`):

```ts
import * as speakersRepo from "../src/repositories/speakers";

const words = (...ws: [string, number, number][]) => ws.map(([w, t0, t1]) => ({ w, t0, t1, p: 0.9 }));
const diar = (t0: number, t1: number, turns: [number, number, string][], matches: string[] = []): SpeechEvent => ({
  type: "diar.turns",
  window: { t0, t1 },
  turns: turns.map(([a, b, speaker_id]) => ({ t0: a, t1: b, speaker_id })),
  matches: matches.map((id) => ({ local: `L${id}`, speech_s: 5, speaker_id: id, scores: {}, new: false })),
  gpu_ms: 1500,
});

test("a window that arrives after a segment re-assigns it and publishes segment.updated", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const seen: LiveEvent[] = [];
    const speech = fakeSpeech([
      started,
      { type: "asr.segment", t0: 1, t1: 3, text: "hello there", words: words(["hello", 1, 2], ["there", 2, 3]) },
      { type: "speaker.new", speaker_id: "S1", first_seen_t: 0.5 },
      diar(0, 10, [[0.5, 2, "S1"]], ["S1"]),
    ], { closeAfter: false });
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    hub.subscribe(created.id, (e) => seen.push(e));
    await runner.start(created.id);
    await speech.done;

    expect(seen.map((e) => e.type)).toEqual(["session", "segment", "speaker", "segment.updated", "speaker", "turns"]);
    const [stored] = await segments.list(tx, created.id, {});
    expect(stored?.words.map((w) => w.speaker_id)).toEqual(["S1", null]);
    expect(await speakersRepo.get(tx, created.id, "S1")).toMatchObject({ first_seen_t: 0.5, last_seen_t: 2, talk_s: 1.5 });
    const turnsEvent = seen.at(-1);
    expect(turnsEvent?.type === "turns" && turnsEvent.data.turns).toEqual([{ t0: 0.5, t1: 2, speaker_id: "S1" }]);
  });
});

test("a segment arriving after a window is labelled on insert", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const speech = fakeSpeech([
      started,
      { type: "speaker.new", speaker_id: "S1", first_seen_t: 0 },
      diar(0, 10, [[0, 10, "S1"]], ["S1"]),
      { type: "asr.segment", t0: 4, t1: 5, text: "late", words: words(["late", 4, 5]) },
    ], { closeAfter: false });
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    await runner.start(created.id);
    await speech.done;
    const [stored] = await segments.list(tx, created.id, {});
    expect(stored?.words[0]?.speaker_id).toBe("S1");
  });
});

test("speaker.merged marks the row and later assignments use the survivor", async () => {
  await inRollback(async (tx) => {
    const hub = createHub(100);
    const speech = fakeSpeech([
      started,
      { type: "speaker.new", speaker_id: "S1", first_seen_t: 0 },
      { type: "speaker.new", speaker_id: "S2", first_seen_t: 5 },
      diar(0, 10, [[0, 5, "S1"], [5, 10, "S2"]], ["S1", "S2"]),
      { type: "speaker.merged", speaker_id: "S2", into: "S1", score: 0.8 },
      { type: "asr.segment", t0: 6, t1: 7, text: "after", words: words(["after", 6, 7]) },
    ], { closeAfter: false });
    const runner = createSessionRunner({ db: tx, hub, connect: speech.connector });
    const created = await sessions.create(tx, { sourceUrl: URL, sourceFile: null, config: {} });
    await runner.start(created.id);
    await speech.done;
    expect((await speakersRepo.get(tx, created.id, "S2"))?.merged_into).toBe("S1");
    expect((await speakersRepo.get(tx, created.id, "S1"))?.talk_s).toBe(10);
    const [stored] = await segments.list(tx, created.id, {});
    expect(stored?.words[0]?.speaker_id).toBe("S1");
  });
});
```

Append to `backend/test/app.test.ts`, following how that file builds the app and authenticates (reuse its helpers for the bearer header and for seeding a session):

```ts
test("GET /sessions/:id/speakers/:sid answers the speaker and its windows, 404 otherwise", async () => {
  // Seed: a session, speaker S1 via speakers.upsert, two windows via diarization.insertWindow
  // (one matching S1, one matching S2), all inside the file's rollback helper.
  // Expect 200 with body.speaker.speaker_id === "S1" and body.windows.length === 1,
  // 404 { error: "speaker not found" } for S9, 404 { error: "session not found" } for a random uuid.
});
```

Write that test fully, using the file's existing seeding and request helpers. The comment above is the specification of its assertions, not its body.

Also extend the existing snapshot test in `app.test.ts` to expect `speakers: []` for a session with no speakers.

- [ ] **Step 2: Run to verify they fail**

Run: `cd backend && pnpm test`
Expected: the new runner tests FAIL (no `segment.updated`, words null) and the route test FAILs with 404 on every request.

- [ ] **Step 3: Implement** `backend/src/ingest/speaker-tracker.ts`:

```ts
import type { DiarTurnsEvent, SpeakerMergedEvent, SpeakerNewEvent, SpeechWord, Word } from "../contracts";
import type { Queryable } from "../db";
import { assignWords, sameSpeakers } from "../pipeline/assign";
import { addAlias, currentTurns, emptyTimeline, pushWindow, resolve, talkSeconds } from "../pipeline/timeline";
import type { Hub } from "../realtime/hub";
import * as diarization from "../repositories/diarization";
import * as segments from "../repositories/segments";
import * as speakers from "../repositories/speakers";

export interface SpeakerTracker {
  assign(words: SpeechWord[]): Word[];
  onTurns(event: DiarTurnsEvent): Promise<void>;
  onNew(event: SpeakerNewEvent): Promise<void>;
  onMerged(event: SpeakerMergedEvent): Promise<void>;
}

/** One per live session: holds the recent windows so every word is labelled by the newest verdict. */
export function createSpeakerTracker({ db, hub, sessionId }: { db: Queryable; hub: Hub; sessionId: string }): SpeakerTracker {
  let timeline = emptyTimeline();
  const published = new Map<string, number>();

  async function refresh(id: string, range: { first: number; last: number } | null, talk: number): Promise<void> {
    const stored = range ? null : await speakers.get(db, sessionId, id);
    if (!range && !stored) return;
    const speaker = await speakers.upsert(db, sessionId, {
      speakerId: id,
      firstSeenT: range?.first ?? stored!.first_seen_t,
      lastSeenT: range?.last ?? stored!.last_seen_t,
      talkS: talk,
    });
    published.set(id, talk);
    hub.publish(sessionId, { type: "speaker", data: speaker });
  }

  return {
    assign: (words) => assignWords(words, currentTurns(timeline)),

    async onTurns(event) {
      const { window, turns, matches, gpu_ms } = event;
      await diarization.insertWindow(db, sessionId, { t0: window.t0, t1: window.t1, gpuMs: gpu_ms, matches, turns });
      timeline = pushWindow(timeline, { t0: window.t0, t1: window.t1, turns });
      const now = currentTurns(timeline);
      for (const segment of await segments.overlapping(db, sessionId, window.t0, window.t1)) {
        const words = assignWords(segment.words, now);
        if (sameSpeakers(segment.words, words)) continue;
        hub.publish(sessionId, { type: "segment.updated", data: await segments.updateWords(db, segment.id, words) });
      }
      const talk = talkSeconds(timeline);
      const ranges = new Map<string, { first: number; last: number }>();
      for (const t of turns) {
        const id = resolve(timeline, t.speaker_id);
        const r = ranges.get(id);
        ranges.set(id, { first: Math.min(r?.first ?? t.t0, t.t0), last: Math.max(r?.last ?? t.t1, t.t1) });
      }
      const changed = new Set([...ranges.keys(), ...Object.keys(talk).filter((id) => published.get(id) !== talk[id])]);
      for (const id of changed) await refresh(id, ranges.get(id) ?? null, talk[id] ?? 0);
      hub.publish(sessionId, { type: "turns", data: { window, turns: now.filter((t) => t.t1 > window.t0) } });
    },

    async onNew(event) {
      const speaker = await speakers.upsert(db, sessionId, { speakerId: event.speaker_id, firstSeenT: event.first_seen_t, lastSeenT: event.first_seen_t });
      hub.publish(sessionId, { type: "speaker", data: speaker });
    },

    async onMerged(event) {
      timeline = addAlias(timeline, event.speaker_id, event.into);
      const gone = await speakers.markMerged(db, sessionId, event.speaker_id, event.into);
      if (gone) hub.publish(sessionId, { type: "speaker", data: gone });
      const kept = await speakers.get(db, sessionId, event.into);
      const range = kept && {
        first: Math.min(kept.first_seen_t, gone?.first_seen_t ?? kept.first_seen_t),
        last: Math.max(kept.last_seen_t, gone?.last_seen_t ?? kept.last_seen_t),
      };
      await refresh(event.into, range, talkSeconds(timeline)[event.into] ?? 0);
    },
  };
}
```

Check the expected event order in the first runner test against this code:
- `speaker.new` publishes `speaker`.
- `onTurns` publishes `segment.updated`, then `speaker` (S1 is in the window's turns), then `turns`.

That gives `["session", "segment", "speaker", "segment.updated", "speaker", "turns"]`. If the implementation reorders anything, fix the implementation, not the test.

`backend/src/routes/speakers.routes.ts`:

```ts
import { Router } from "express";

import type { Queryable } from "../db";
import * as diarization from "../repositories/diarization";
import * as sessions from "../repositories/sessions";
import * as speakers from "../repositories/speakers";

/** GET /sessions/:id/speakers/:sid: the registry row and the windows whose scores put this label there. */
export function speakersRouter({ db }: { db: Queryable }): Router {
  const router = Router();
  router.get("/:id/speakers/:sid", async (req, res, next) => {
    try {
      const session = await sessions.get(db, req.params.id);
      if (!session) {
        res.status(404).json({ error: "session not found" });
        return;
      }
      const speaker = await speakers.get(db, session.id, req.params.sid);
      if (!speaker) {
        res.status(404).json({ error: "speaker not found" });
        return;
      }
      res.json({ speaker, windows: await diarization.windowsFor(db, session.id, speaker.speaker_id) });
    } catch (error) {
      next(error);
    }
  });
  return router;
}
```

In `app.ts`, mount it: `app.use("/sessions", speakersRouter(deps));` after the events router.

- [ ] **Step 4: Run to verify they pass**

Run: `cd backend && pnpm test && pnpm type-check`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src backend/test
git commit -m "feat(backend): label words by speaker, correct them in place, speaker detail route"
```

---

## Task 8: Frontend state for speakers

**Files:**
- Modify: `frontend/lib/api/schemas.ts`, `frontend/lib/api/sessions.ts`
- Modify: `frontend/lib/session-state.ts`, `frontend/lib/session-state.test.ts`
- Create: `frontend/lib/transcript-lines.ts`, `frontend/lib/transcript-lines.test.ts`
- Create: `frontend/lib/speaker-color.ts`, `frontend/lib/speaker-color.test.ts`
- Modify: `frontend/components/session/use-session-stream.ts`

**Interfaces:**
- Consumes: the backend contract of Task 5 (mirror it by hand, field for field).
- Produces:
  - `schemas.ts`: `Turn`, `Match`, `DiarWindow`, `Speaker`, `WindowRecord`, `SpeakerDetail`, `TurnsUpdate`. `Health` gains `gpu_ms_diar`, `Snapshot` gains `speakers`, and `LiveEvent` gains `segment.updated`, `turns` and `speaker`.
  - `sessions.ts`: `getSpeaker(id: string, sid: string): Promise<SpeakerDetail | null>` (null on 404).
  - `session-state.ts`:
    - `SessionState` gains `speakers: Speaker[]` (ordered by `first_seen_t`), `revisions: Record<number, number>` (segment id → seq of its last `segment.updated`), and `lastTurns: TurnsUpdate | null`.
    - `resolveSpeaker(speakers: Speaker[], id: string | null): string | null` follows `merged_into` (guarded at 32 hops).
    - `activeSpeakers(state: SessionState, withinS = 10): Set<string>` returns the resolved ids with a turn in `lastTurns` whose `t1 >= lastTurns.window.t1 - withinS`.
  - `transcript-lines.ts`:
    - `interface Line { key: string; segmentId: number; t0: number; speakerId: string | null; text: string; revision: number }`
    - `toLines(segments: Segment[], speakers: Speaker[], revisions: Record<number, number>): Line[]` splits each segment into runs of consecutive words with the same *resolved* speaker. `key` is `${segmentId}:${index}`, `t0` is the run's first word `t0`, `text` is the run's words joined by spaces, and `revision` is `revisions[segmentId] ?? 0`. A segment with no words gives one line with its `text`, `speakerId` null.
  - `speaker-color.ts`: `speakerColor(id: string | null): string` returns `var(--spk-N)` with `N = ((number in the id) - 1) % 8 + 1`, and `var(--ink-dim)` for null or an id without a number.

- [ ] **Step 1: Write the failing tests**

Update the `snapshot` fixture in `frontend/lib/session-state.test.ts` to include `speakers: []`. Add `gpu_ms_diar: 0` where health objects are built. Then append:

```ts
import type { Speaker } from "./api/schemas";
import { activeSpeakers, resolveSpeaker } from "./session-state";

const spk = (speaker_id: string, first_seen_t: number, merged_into: string | null = null): Speaker => ({
  speaker_id, first_seen_t, last_seen_t: first_seen_t, talk_s: 0, merged_into,
});

test("speaker events upsert by id and keep first-seen order", () => {
  let state = initialState(snapshot);
  state = applyEvent(state, { seq: 3, type: "speaker", data: spk("S2", 9) });
  state = applyEvent(state, { seq: 4, type: "speaker", data: spk("S1", 1) });
  state = applyEvent(state, { seq: 5, type: "speaker", data: { ...spk("S2", 9), talk_s: 4 } });
  expect(state.speakers.map((s) => [s.speaker_id, s.talk_s])).toEqual([["S1", 0], ["S2", 4]]);
});

test("segment.updated replaces the segment and records its revision", () => {
  let state = initialState(snapshot);
  state = applyEvent(state, { seq: 7, type: "segment.updated", data: seg(2, 5, "relabelled") });
  expect(state.segments[1]?.text).toBe("relabelled");
  expect(state.revisions).toEqual({ 2: 7 });
});

test("resolveSpeaker follows merged_into", () => {
  const speakers = [spk("S1", 0), spk("S2", 1, "S1"), spk("S3", 2, "S2")];
  expect(resolveSpeaker(speakers, "S3")).toBe("S1");
  expect(resolveSpeaker(speakers, "S1")).toBe("S1");
  expect(resolveSpeaker(speakers, null)).toBeNull();
  expect(resolveSpeaker(speakers, "S9")).toBe("S9");
});

test("activeSpeakers are those with a turn in the last seconds of the latest window", () => {
  let state = initialState({ ...snapshot, speakers: [spk("S1", 0), spk("S2", 0, "S1"), spk("S3", 0)] });
  state = applyEvent(state, {
    seq: 3,
    type: "turns",
    data: { window: { t0: 0, t1: 60 }, turns: [{ t0: 10, t1: 20, speaker_id: "S3" }, { t0: 52, t1: 58, speaker_id: "S2" }] },
  });
  expect([...activeSpeakers(state)]).toEqual(["S1"]);
});
```

`frontend/lib/transcript-lines.test.ts`:

```ts
import { expect, test } from "vitest";

import type { Segment, Speaker } from "./api/schemas";
import { toLines } from "./transcript-lines";

const w = (text: string, t0: number, speaker_id: string | null) => ({ w: text, t0, t1: t0 + 0.4, p: 1, speaker_id });
const segment = (id: number, words: Segment["words"], text = words.map((x) => x.w).join(" ")): Segment => ({
  id, session_id: "s", t0: words[0]?.t0 ?? 0, t1: 99, text, words,
});
const merged: Speaker = { speaker_id: "S2", first_seen_t: 0, last_seen_t: 0, talk_s: 0, merged_into: "S1" };

test("a segment splits into runs of the same resolved speaker", () => {
  const lines = toLines([segment(1, [w("a", 0, "S1"), w("b", 1, "S2"), w("c", 2, "S3"), w("d", 3, null)])], [merged], { 1: 5 });
  expect(lines.map((l) => [l.key, l.speakerId, l.text, l.t0, l.revision])).toEqual([
    ["1:0", "S1", "a b", 0, 5],
    ["1:1", "S3", "c", 2, 5],
    ["1:2", null, "d", 3, 5],
  ]);
});

test("a segment without words is one unlabelled line", () => {
  expect(toLines([segment(4, [], "raw")], [], {})).toEqual([{ key: "4:0", segmentId: 4, t0: 0, speakerId: null, text: "raw", revision: 0 }]);
});
```

`frontend/lib/speaker-color.test.ts`:

```ts
import { expect, test } from "vitest";

import { speakerColor } from "./speaker-color";

test.each([
  ["S1", "var(--spk-1)"],
  ["S8", "var(--spk-8)"],
  ["S9", "var(--spk-1)"],
  [null, "var(--ink-dim)"],
  ["odd", "var(--ink-dim)"],
])("speakerColor(%s)", (id, expected) => {
  expect(speakerColor(id)).toBe(expected);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd frontend && pnpm test`
Expected: FAIL. The new modules are missing and `segment.updated` is not accepted.

- [ ] **Step 3: Implement**

`schemas.ts`: mirror Task 5's contract exactly, keeping the header comment. `sessions.ts`: add `getSpeaker`, shaped like `getSnapshot`:

```ts
export async function getSpeaker(id: string, sid: string): Promise<SpeakerDetail | null> {
  const response = await request(`/sessions/${encodeURIComponent(id)}/speakers/${encodeURIComponent(sid)}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new BackendError(await refusalMessage(response), response.status);
  return parseAs(SpeakerDetail, response, "GET /sessions/:id/speakers/:sid");
}
```

`session-state.ts`:
- `initialState` sets `speakers: snapshot.speakers`, `revisions: {}`, `lastTurns: null`.
- New `applyEvent` cases:
  - `"segment.updated"`: `{ ...state, seq, segments: upsert(state.segments, event.data), revisions: { ...state.revisions, [event.data.id]: event.seq } }`.
  - `"speaker"`: replace by `speaker_id` or insert, then sort by `first_seen_t` and then `speaker_id`.
  - `"turns"`: `{ ...state, seq, lastTurns: event.data }`.
- Export `resolveSpeaker` and `activeSpeakers` as specified.

`transcript-lines.ts`:

```ts
import type { Segment, Speaker } from "./api/schemas";
import { resolveSpeaker } from "./session-state";

export interface Line {
  key: string;
  segmentId: number;
  t0: number;
  speakerId: string | null;
  text: string;
  revision: number;
}

/** One line per run of words by the same speaker, after merges, so a merge recolours history too. */
export function toLines(segments: Segment[], speakers: Speaker[], revisions: Record<number, number>): Line[] {
  return segments.flatMap((segment) => {
    const revision = revisions[segment.id] ?? 0;
    if (segment.words.length === 0) {
      return [{ key: `${segment.id}:0`, segmentId: segment.id, t0: segment.t0, speakerId: null, text: segment.text, revision }];
    }
    const lines: Line[] = [];
    for (const word of segment.words) {
      const speakerId = resolveSpeaker(speakers, word.speaker_id);
      const last = lines.at(-1);
      if (last && last.speakerId === speakerId) {
        last.text = `${last.text} ${word.w}`;
        continue;
      }
      lines.push({ key: `${segment.id}:${lines.length}`, segmentId: segment.id, t0: word.t0, speakerId, text: word.w, revision });
    }
    return lines;
  });
}
```

`speaker-color.ts`:

```ts
const PALETTE_SIZE = 8;

/** Speaker ids are S1, S2, ...; colours cycle through the eight --spk tokens in globals.css. */
export function speakerColor(id: string | null): string {
  const n = id ? Number(/^S(\d+)$/.exec(id)?.[1]) : NaN;
  return Number.isInteger(n) && n > 0 ? `var(--spk-${((n - 1) % PALETTE_SIZE) + 1})` : "var(--ink-dim)";
}
```

`use-session-stream.ts`: change the `TYPES` constant to `["snapshot", "segment", "segment.updated", "turns", "speaker", "health", "session"] as const`.

- [ ] **Step 4: Run to verify they pass**

Run: `cd frontend && pnpm test && pnpm type-check`
Expected: all PASS. Type-check may flag components that build `Snapshot` or `Health` objects; fix each by adding the new fields, not by loosening schemas.

- [ ] **Step 5: Commit**

```bash
git add frontend/lib frontend/components/session/use-session-stream.ts
git commit -m "feat(frontend): speakers, revisions and transcript runs in session state"
```

---

## Task 9: Speakers panel, coloured transcript and layout

**Files:**
- Create: `frontend/app/api/sessions/[id]/speakers/[sid]/route.ts`
- Create: `frontend/components/session/speakers-panel.tsx`
- Create: `frontend/components/session/speaker-detail.tsx`
- Modify: `frontend/components/session/transcript.tsx`, `session-view.tsx`, `status-bar.tsx`
- Modify: `frontend/app/globals.css`

**Interfaces:**
- Consumes: Task 8 (`toLines`, `speakerColor`, `activeSpeakers`, `resolveSpeaker`, `SessionState`, `getSpeaker`, `SpeakerDetail`).
- Produces: UI only.

Read first: `frontend/node_modules/next/dist/docs/` on route handlers and dynamic params. Also read the existing `frontend/app/api/sessions/[id]/events/route.ts` and copy its shape (`params` is a Promise, errors mapped to JSON).

- [ ] **Step 1: Colour tokens and flash**

In `globals.css`, add to `:root` eight speaker colours that read on `--bg: #0b0e13`. They must not reuse the three state colours:

```css
  --spk-1: #60a5fa;
  --spk-2: #f472b6;
  --spk-3: #34d399;
  --spk-4: #c084fc;
  --spk-5: #fbbf24;
  --spk-6: #22d3ee;
  --spk-7: #fb923c;
  --spk-8: #a3e635;
```

Add them to `@theme inline` as `--color-spk-1: var(--spk-1);` and so on. Update the file's top comment to say speakers have their own eight. Add:

```css
@keyframes relabel {
  from { background: var(--panel-raised); }
  to { background: transparent; }
}
.relabel {
  animation: relabel 1.2s ease-out;
}
```

- [ ] **Step 2: The detail route** `frontend/app/api/sessions/[id]/speakers/[sid]/route.ts`:

```ts
import { NextResponse } from "next/server";

import { getSpeaker } from "@/lib/api/sessions";
import { BackendError } from "@/lib/api/transport";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; sid: string }> }) {
  const { id, sid } = await params;
  try {
    const detail = await getSpeaker(id, sid);
    if (!detail) return NextResponse.json({ error: "speaker not found" }, { status: 404 });
    return NextResponse.json(detail);
  } catch (error) {
    const status = error instanceof BackendError ? error.status : 502;
    return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status });
  }
}
```

Match the events route's conventions where they differ (for example if it uses `RouteContext` types or a different error mapper), and check `BackendError`'s real export path and field names in `lib/api/transport.ts`.

- [ ] **Step 3: Components**

`speaker-detail.tsx` (client) fetches `/api/sessions/${id}/speakers/${sid}` on mount and parses the response with `SpeakerDetail`. It shows a loading line and an error line on failure. Then it renders a compact table of the windows, newest first, one row per window:
- `formatT(t0)`–`formatT(t1)`
- the match for this speaker: its `local`, `speech_s`, and `new` as "new"
- its score against every other id in `scores`, as `S2 0.23`, with the id coloured by `speakerColor`

Its own score, when present in `scores`, is shown first and in `text-ink`. Cap at the 30 windows the API returns.

`speakers-panel.tsx` (client) takes `{ state: SessionState }`:
- One row per speaker in `state.speakers`, in first-seen order.
- Each row shows a colour dot (`speakerColor`), the id, a green `●` when it is in `activeSpeakers(state)` and a faint one otherwise, talk time as `formatT(talk_s)`, and "since `formatT(first_seen_t)`".
- A merged speaker is dimmed and reads "merged into S1" instead of the talk time.
- Clicking a row toggles `<SpeakerDetail>` under it. Only one open at a time.
- Empty state: "No speakers yet. The first window closes 10 s in."

`transcript.tsx`: take `{ state: SessionState }` instead of `segments`/`startedAt`, and render `toLines(state.segments, state.speakers, state.revisions)`:
- Each line: `formatT(line.t0)`, the wall time, a speaker tag (`line.speakerId ?? "--"`) in `speakerColor(line.speakerId)` at a fixed width, and the text.
- The React key is `` `${line.key}:${line.revision}` `` with `className={line.revision ? "relabel" : undefined}`. A relabelled line remounts and flashes once.
- Keep the follow and "Jump to live" behaviour; its effect depends on `state.segments`.

`session-view.tsx` layout:

```
grid h-screen grid-rows-[auto_1fr_auto]
 row 1: grid grid-cols-[minmax(0,3fr)_minmax(16rem,2fr)] gap-px  -> VideoEmbed | SpeakersPanel (overflow-y-auto, max height of the video)
 row 2: Transcript
 row 3: error line + StatusBar
```

Below the `lg` breakpoint, stack the video and the speakers panel (`grid-cols-1 lg:grid-cols-[...]`).

`status-bar.tsx`: after `asr`, add `<span className="text-ink-dim">diar {health && health.gpu_ms_diar > 0 ? `${Math.round(health.gpu_ms_diar)}ms` : "--"}</span>`. After the asr model name, show `session.models.diarization` when present, shortened to the text after the last `/`.

- [ ] **Step 4: Verify**

Run: `cd frontend && pnpm test && pnpm type-check && pnpm lint`
Expected: all PASS.

Then render it with the backend's fake data, not the box:
1. `cd backend && pnpm dev` against the local compose Postgres.
2. Seed one session with speakers and a few labelled segments. Use a short `node --import tsx` script in the scratchpad that calls the repositories. Do not commit the script.
3. `cd frontend && pnpm dev`, log in with the `ACCESS_PASSWORD` from `.env.local`, and open `/session/<id>`.
4. Confirm the speaker colours, the panel, the detail expansion and a narrow viewport. Take a screenshot with the playwright tools.

- [ ] **Step 5: Commit**

```bash
git add frontend/app frontend/components frontend/app/globals.css
git commit -m "feat(frontend): speakers panel with match scores and speaker-coloured transcript"
```

---

## Task 10: Docs and runbook for phase 2

**Files:**
- Create: `docs/phases/phase-02-speakers.md`
- Modify: `docs/PROGRESS.md`, `README.md`, `speech/README.md`, `deploy/README.md`

- [ ] **Step 1:** `docs/phases/phase-02-speakers.md`, in the shape of `phase-01-thinnest-slice.md`:

```markdown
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
```

- [ ] **Step 2:** `docs/PROGRESS.md`: phase 2 "In progress", and add under Deferred anything the plan pushed out:
  - Names, roles and confidence columns come in phase 4.
  - Overlapping speech is flattened by pyannote's exclusive view, so each word has one speaker by design.
  - Nothing reads the `turns` table yet; it is audit data for the phase 3 drawer.

- [ ] **Step 3:** `speech/README.md`:
  - Env gains `SPEECH_DIAR_MODEL` (default `pyannote/speaker-diarization-community-1`) and `HF_HUB_OFFLINE=1`. The gated model is already in `~/.cache/huggingface` on the box, so no token is needed. A new box needs one `HF_TOKEN` download first.
  - Add the GPU test command from Task 4 Step 5.

  `README.md`: add one line that speech needs the pyannote model cached. `deploy/README.md`: note that `run-speech.sh` exports `HF_HUB_OFFLINE=1`, and that GPU memory with both models is about 14 GB of 24.

- [ ] **Step 4: Commit**

```bash
git add docs README.md speech/README.md deploy/README.md
git commit -m "docs: phase 2 checklist, progress and diarization runbook"
```

---

## Task 11: Live walk on the box and exit (controller)

Run by the controller, not a subagent. Nothing here touches production.

- [ ] **Step 1:** Sync `speech/` to `~/yt-stream-dev/speech` as in Task 4 Step 5. Start a second speech on the box from it, on loopback port 8101, with `SPEECH_DATA=~/yt-stream-dev/data`, `HF_HUB_OFFLINE=1`, detached, and logging to `~/yt-stream-dev/speech.log`. Use the start pattern in `speech/README.md` with `SPEECH_PORT=8101 SPEECH_HOST=127.0.0.1`, and replace `exec python -m speech.server` with `exec -a speech-dev python -m speech.server` so it can be stopped on its own.
- [ ] **Step 2:** Tunnel it with `/root/ai/fiber/vps/monash.sh -N -L 8101:127.0.0.1:8101` in the background. Run the local backend with `SPEECH_URL=ws://127.0.0.1:8101/sessions` and a migrated local database, then the local frontend.
- [ ] **Step 3:** Start a session from the dashboard on the Bloomberg live URL. Walk every exit checklist item, with screenshots (playwright) under `.superpowers/sdd/2026-09-24-phase-02-speakers/`. Record numbers in the phase doc's Observed section:
  - time to the first labelled line
  - the speaker count at 1, 5 and 10 minutes
  - `gpu_ms_diar`
  - `nvidia-smi` memory
  - any relabel seen
- [ ] **Step 4:** Stop the dev speech without touching production. `pkill -f "[p]ython -m speech.server"` would match both, so Step 1 starts the dev one under its own argv0 (`exec -a speech-dev python -m speech.server`). Stop it with `pkill -f "[s]peech-dev"`, then check with `pgrep -af "[p]ython -m speech.server"` that production is still up. Close the tunnel.
- [ ] **Step 5:** Tick the checklist, commit the docs, run the final whole-branch review, then `git switch main && git merge --no-ff phase-02-speakers`. Push only when the user asks: a push to `main` deploys to the box within three minutes (backend rebuilt, speech restarted from the clone with diarization on).
