# Replay and compare

The rest of phase 5. Every session keeps its audio; a replay runs that audio through the whole pipeline again as a new
session with different settings, and the compare page shows the two side by side by stream time. This is how a
threshold, prompt or model change gets judged when there is no labelled data and a live stream never happens twice.

## 1. Intent

- One click from a stopped session to a replay with changed settings, and one click from the replay to the comparison.
- A replay makes the same model calls a live run of that audio would, at any speed.
- Replays are experiments: they do not show up in the claims explorer.

Out of scope: the checked-in fixture and the smoke script from the original spec (QA is manual on the live site),
comparing more than two sessions, comparing sessions of different audio, replaying from a byte offset, editing a
replay's config after it starts.

## 2. Speech: a third source

`StartMessage` gains `replay_of: str | None`, validated with the same pattern as `session_id`. Exactly one of `url`,
`file`, `replay_of` is set.

- `build_source` turns `replay_of` into `FileSource(data_root / replay_of / "audio.raw", speed=start.speed, spawn=ffmpeg_raw_pcm)`.
  A missing file refuses the session with `session.ended` `error` `no recording for <id>`.
- `ffmpeg_raw_pcm` spawns ffmpeg with `-f s16le -ar 16000 -ac 1` before `-i`: the recording is headerless PCM
  and ffmpeg cannot guess it. Every other file keeps probing as today.
- The replay records its own `audio.raw` like any session, so a replay can be replayed.

## 3. Backend

### 3.1 Schema and contract

No migration: `sessions.replay_of` exists since `001`. `Session` gains `replay_of: string | null`; the repository
selects it. `StartMessage` gains `replay_of?: string`.

### 3.2 `POST /sessions/:id/replay`

Body `{ config?: SessionConfig, speed?: number >= 0 }`, behind the usual auth.

- 404 when the session does not exist; 409 `session is still running` when its status is `starting` or `live` (its
  recording is still growing). `stopped` and `degraded` sessions can be replayed.
- The new session: `source_url` and `source_file` copied from the original (so the embed, the show title and the
  home list's label keep working; the runner sends speech `replay_of`, never these), `replay_of` the original's id, `config` = original config, then `speed`, then the body's
  `config` keys on top (a key set to `null` in the body removes it, falling back to the default). The merged config
  goes through the same `ExtractConfig`, `NameConfig` and prompt-version checks as `POST /sessions`; a failure is a
  400 naming the key.
- `speed` defaults to `0`, as fast as the GPU goes.
- Answers 201 with the started session, like `POST /sessions`.

### 3.3 The runner

`connectSession` sends `replay_of` instead of `url` and `file` when the session has one.

### 3.4 Stream-time loops

The extractor (`extract_interval_s`, default 30) and namer (`name_interval_s`, default 60) run on stream time instead
of a wall-clock timer, so a replay at any speed makes the calls a live run would.

- `Loop` loses `start()`'s timer and gains `advance(t: number)`. The runner calls it for each loop with the segment's
  `t1` after the segment is stored.
- A loop keeps its next boundary (`interval`, `2 × interval`, ...). Each boundary that `t` passes is queued as a run
  with `upTo = boundary`; runs execute one at a time, in order, and none is skipped or merged.
- The run function takes `upTo`: the extractor and namer only read lines with `t1 <= upTo`. A line that ends after
  the boundary goes to the next run.
- `flush()` waits for the queue, then, for loops made with `finalRun` (the extractor), runs once more with
  `upTo = Infinity`. `stop()` drops what is still queued and nothing runs after it; `release` still flushes before it
  stops, as today.
- Live sessions tick about as often as before, since stream time moves with wall time. A fast replay falls behind
  on model calls and finishes its claims after the audio ends; the session is already `stopped` by then and claims
  keep arriving over SSE as they do after a live stop today.

Tests (the only ones this phase adds): runs happen in boundary order with the right `upTo`; a jump across several
boundaries queues each one; nothing is skipped while a run is in flight; `flush` runs the final pass;
nothing runs after `stop`; the extractor's window never includes a line past `upTo`.

### 3.5 Claims explorer

`GET /claims` counts only sessions with `replay_of is null`, in the items and in every facet.

## 4. Frontend

### 4.1 Starting a replay

On a session page whose status is `stopped` or `degraded`, a **Replay** button opens a panel:

- Speed: `max` (0), `4×`, `1×`; default `max`.
- A JSON text box pre-filled with the original's stored config, and beside it the settings worth changing with their
  defaults. Diarization (speech's `SessionConfig`): `match_threshold 0.6`, `merge_threshold 0.75`, `min_speech_s 1.5`,
  `diar_window_s 60`, `diar_step_s 10`, `merge_every_s 120`. Claims: `extract_model sonnet`, `extract_prompt v2`,
  `extract_interval_s 30`, `extract_max_s 120`, `context_tail_s 60`. Names: `name_model sonnet`, `name_prompt v1`,
  `name_interval_s 60`, `name_window_s 180`, `name_floor 0.7`. A static list in the frontend, next to a comment
  naming where each default lives.
- Invalid JSON is caught before sending; a 400 from the backend shows its message under the box.
- Start goes through a server action, like Ingest, and redirects to the new session's page.

### 4.2 A replay's page

A banner above the video: `Replay of <show title or id> · <changed settings> · Compare`, where changed settings are
the keys whose values differ from the original's (`match_threshold 0.6 → 0.65`), `speed` excluded. Compare links to
`/compare?a=<original>&b=<replay>`.

The home list shows `replay` beside a replay session.

### 4.3 `/compare?a=<id>&b=<id>`

Server-rendered from the two existing snapshots (`GET /sessions/:id`); no new backend route. A missing or unknown id
shows "Pick two sessions" with a link home. Two sessions of different audio (neither a replay of the other, nor
replays of the same original) show a warning but still render.

Top to bottom:

1. **Header.** For A and B: title, created time, status, models, cost, and counts of speakers (after merges), named
   speakers and `ok` claims. Below, the config keys that differ, as `key: A → B`.
2. **Speaker strips.** One horizontal bar per session over the stream's length, coloured by the resolved speaker of
   each word run, with the speakers' names or ids in a legend. A thin time axis in minutes. Different speaker
   splitting is visible at a glance.
3. **Claims by minute.** Rows grouped by stream minute; A's claims on the left, B's on the right. Two claims are the
   same claim when their `t0` are within 30 s and the word overlap of their `claim` text (lower-cased, punctuation
   stripped, Jaccard over words) is at least 0.5; matching is greedy, best pair first, one-to-one. Matched claims
   share a row; the rest are tagged `only A` / `only B`. A filter above toggles `all`, `only A`, `only B`, `matched`.
   Clicking a claim opens the existing audit drawer for that session's call.

Under 640 px the two columns of each row stack, A above B.

The matching and the strip segments are pure functions in `lib/compare.ts`, with a few unit tests for the matching
(within the window, outside it, one-to-one).

## 5. Checks

Manual, on the live site after deploy:

- Replay a stopped session at `max` with `match_threshold` changed; it runs to the end, its claims keep arriving after
  it stops, and the banner shows the change.
- The compare page shows different speaker strips and sensible matched / only-A / only-B claims.
- A replay at `max` with no config change produces roughly the same claims as its original.
- `/claims` counts do not change after a replay.
- The Replay button is absent on a live session, and the API answers 409 there.

## 6. Housekeeping

`docs/phases/phase-05-replay.md` with the exit checklist; `PROGRESS.md` marks phase 5 done and drops "`replay_of` is
unread" from its text.
