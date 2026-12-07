# Caption names (phase 6)

Bloomberg and similar shows put a lower-third caption on screen (name, title) for most guests. This phase reads those
captions and turns them into speaker names, live, from the first session that has video. A caption name outranks a
transcript name: it is the more accurate source of truth. It builds on the proposal in `docs/how-it-works.md` §9.

## 1. Intent

- **Why.** Transcript naming only works when someone says the name on air. Guests are often never introduced aloud, so
  they stay `S7` for the whole session, and an unnamed speaker costs a naming call every minute. The caption names them
  without anyone speaking the name.
- **Success.** On a Bloomberg session, every guest who gets a caption shows the caption's name and title beside their
  lines and claims, with the frame viewable as evidence. Hosts who never get a caption still rely on transcript naming.
- **Data for later.** Every changed crop and every reading of it is kept. That is the raw material for measuring the
  feature later and, eventually, for replacing the paid vision model with our own tools. No labelling UI in this phase.

### Goals

1. The speech service captures video frames from the same download as the audio, on the same clock.
2. Only crops of the lower third that changed are sent on; each is stored on disk so a replay has it too.
3. The backend reads each crop with a vision model (through the proxy), and stores every reading.
4. A stable person caption becomes a name proposal for the voice that dominates its time on screen, once speaker labels
   have settled.
5. An accepted caption name is shown live, marked as from a caption, and replaces any transcript name.
6. The speaker drawer shows the crop, the caption span and the speech share behind a caption name.

### Non-goals

- Our own OCR or detector model, face recognition, lip or active-speaker detection.
- Panels: a crop that shows more than one person caption yields no name.
- Per-channel caption layouts. One configurable crop region for every session.
- A labelling or review screen. Readings are stored; reviewing them is later work.
- Frames for sessions from a local file or for replays of sessions recorded before this phase (they have no frames).

### Anti-goals (a failure even if it technically works)

- **The guest's name on the host.** The caption often stays up while the host asks the next question. A caption name
  given to the wrong voice now overwrites a correct transcript name, so the link rule (§4.3) must stay strict. When in
  doubt, no name.
- **Video breaking audio.** If the video part fails, the session carries on as audio-only, exactly as today.
- **Vision calls on every frame.** Calls happen only when the crop changes and has held still (§3.2).

## 2. Approaches

1. **Speech captures frames, backend reads them (chosen).** One download, one clock; frames saved beside `audio.raw`
   so replays have them; every model call stays in the backend with the existing call audit.
2. Backend runs its own download of the video. Rejected: two reads drift apart in time, so captions line up with the
   wrong voices, and replays would have no frames.
3. Speech also calls the vision model. Rejected: splits model calls and their audit across two services.

## 3. Speech service

### 3.1 Video in, same clock

- For a YouTube URL, one yt-dlp process delivers audio and video together, capped at 720p: either a format that
  already carries both, or a video-only and an audio-only format muxed by that same process into one piped stream
  (`bv[height<=720]+ba` or similar). Either way it is one download on one clock. Live (`--live-from-start`) may only
  offer the muxed route; the spike decides. The audio path out of it is
  unchanged (mono 16 kHz PCM). The same downloaded stream is decoded a second time into frames, one every
  `caption_every_s` (default 2 s) of stream time. How (one ffmpeg with two outputs, or two decoders on a tee of the
  download) is the builder's call, as long as frame time `t` is on the same stream clock as the audio.
- **Spike first, before the rest**, on a real Bloomberg recording and a live stream: the format selection that works for
  both (combined formats stop at 360p for recordings; muxed avoids that), whether the lower third is readable at what it
  gives, and the crop region and masks that survive the ticker (§3.2). Stop and report only if no route gives a
  readable caption, or no region and mask keeps the ticker and clock from defeating change detection.
- If the video part fails, the session carries on as audio-only: a download with video that fails to start, or fails
  again on the source's reconnect, is restarted as today's audio-only download for the rest of the session, with one
  log line. Frames simply stop.
- Sessions from a local file get no frames in this phase.

### 3.2 Crop, change detection, storage

- Crop region: `caption_region` in `SessionConfig`, fractions of the frame `{ x0, y0, x1, y1 }`, plus
  `caption_masks`, a list of rectangles inside the region (same fractions of the frame) ignored by change detection,
  for the scrolling ticker and the clock. The spike sets the defaults from real Bloomberg frames; the region may be
  narrower than the full bottom third. Still one layout for every session, not per channel. The masks only affect
  change detection: the crop sent to the model is the whole region.
- A crop is **sent** when it differs from the last sent crop (a cheap pixel difference on a small greyscale copy, over
  `caption_diff` threshold) and the next sample matches it (it has held still for one step, which skips wipes and
  animations). Exact metric and threshold are the builder's call; tune on the spike recording.
- A sent crop is written as JPEG to `data/<session_id>/frames/<t>.jpg`, plus one line in `frames.jsonl`
  (`t`, file name, size). The recorder already owns the session directory.
- Each sent crop becomes an event `caption.frame { t, jpeg_b64 }`. A crop is small (tens of KB), and the backend has no
  access to the speech host's disk, so the bytes travel in the event.

### 3.3 Replay

A replay of a session that has `frames.jsonl` emits each stored crop as `caption.frame` when the replay's audio clock
passes its `t`, so frames and audio stay aligned at any speed. A replay copies the crops into its own directory like it
records its own `audio.raw`.

Only sent crops are stored, not full frames, so the speech-side settings (`caption_every_s`, `caption_region`,
`caption_masks`, `caption_diff`) take effect on live sessions only; a replay ignores them and says so in the config
help. The backend reads every replayed crop again with the vision model (new calls, new readings), matching the
replay rule that a replay makes the same model calls a live run would, so a prompt or model change can be compared.

## 4. Backend

### 4.1 Storage

New tables (one migration, additive):

- `caption_frames`: `id, session_id, t, image bytea, created_at`. The crop itself, served to the drawer.
- `caption_readings`: `id, session_id, frame_id, call_id, kind, name, title, text, created_at`. What the model read in
  that crop. `kind` is `person`, `headline`, `promo`, `other` or `none`.
- `caption_spans`: `id, session_id, name, title, text, t0, t1, first_frame_id, shares jsonb` (speech seconds per
  speaker id in the span, merges resolved), `speaker_id` (the dominant one, null when none), `status`
  (`accepted` | `rejected`), `reason`, `created_at`. Every judged span, accepted or not. Caption proposals live here,
  not in `name_proposals`, which stays transcript-only and unchanged.
- `speakers` gains `name_source text` (`transcript` | `caption`, null while unnamed) and `name_frame_id`.

The `events` table stores the raw `caption.frame` event without `jpeg_b64` (the bytes live in `caption_frames` only).

### 4.2 Reading a crop

On `caption.frame`: store the crop, then call the vision model (alias `haiku`, prompt `caption/v1` in the prompt
registry, image block plus a short instruction, structured output). The answer: `kind`, and for a single person caption
the `name`, `title` and the caption's full `text`; two or more person captions in one crop is `kind: other`. Every call
is stored in `llm_calls` like the others; every answer in `caption_readings`. A failed call stores the call with its
error and no reading; that crop is simply not used.

Calls run off the event handler (a queue per session), so a slow vision call never holds up transcript events.

### 4.3 From readings to a name

- **Caption span.** Consecutive person readings with the same name (case and spacing ignored) form a span from the
  first reading's `t` to the `t` of the first later reading that differs (a different name, a non-person kind, or
  none). A span with only one reading counts; the hold-still rule in §3.2 already filtered flicker.
- **Settled.** A span is judged only once diarization has settled it: the backend has received a window whose `t0` is
  past the span's end (about 60 s later). Until then it waits.
- **Dominance.** Using the speaker labels in force for the span (merges resolved), the speech time of each speaker id
  inside the span. If one id holds at least `caption_share` (default 0.7) of the labelled speech, and the span has at
  least `caption_min_speech_s` (default 3 s) of labelled speech, that id gets a proposal. Otherwise the span is stored
  as a rejected span with the reason (`no dominant speaker: S2 0.55, S4 0.45`).
- **Span row.** Name, role from the title, the caption text, the span, the first frame, the shares, the dominant
  speaker and the verdict, stored in `caption_spans` whatever the outcome. A dominant span is still rejected when
  precedence (§4.4) keeps the current name; the reason says so. Spans still open or not yet settled when the session
  ends are judged once at the end with the labels in force then.

### 4.4 Precedence

- A caption name always replaces a transcript name.
- A transcript name never replaces a caption name.
- Between two caption names for one speaker, the higher share wins; equal keeps the current one.
- The transcript namer no longer counts a speaker holding a caption name as needing a name, so it stops spending calls
  on them. It still sees their caption name in the roster.
- On a merge, the survivor keeps the caption name if either has one (higher share between two); otherwise the existing
  confidence rule.
- The same caption name landing on two different unmerged speakers is allowed and stored as is (it is a sign of a
  diarization split). It is not auto-merged in this phase.

### 4.5 Live updates

An accepted caption name publishes `speaker` over SSE like a transcript name. A reading publishes nothing (no UI for
it yet). The crop is served by an authed `GET /sessions/:id/caption-frames/:frameId` as `image/jpeg`.

## 5. Frontend

- A name from a caption shows a small "caption" marker beside it wherever the name appears in the speakers panel and the
  speaker drawer. Lines and claims show the name as today.
- The speaker drawer's proposal list includes the caption spans that speaker spoke in (any share, so a rejected
  "no dominant speaker" span shows in the drawer of each speaker in it): the crop image, the caption text, the span
  (`mm:ss` to `mm:ss`) and that speaker's share, accepted or with the rejection reason. These rejections are the
  visible evidence that the caption-on-host guard works.

## 6. Config defaults (all in `SessionConfig`, replayable)

| Key | Default |
| --- | --- |
| `captions` | `true` (off means no video download at all) |
| `caption_every_s` | `2.0` |
| `caption_region` | set by the spike (starting point `{ x0: 0, y0: 0.67, x1: 1, y1: 1 }`) |
| `caption_masks` | set by the spike (ticker, clock) |
| `caption_diff` | builder tunes on the spike recording |
| `caption_share` | `0.7` |
| `caption_min_speech_s` | `3.0` |

`caption_share` and `caption_min_speech_s` are read by the backend, and change on replay; the rest by speech, live only.

## 7. Constraints

- Branch `phase-06-captions`, clean commits, `--no-ff` merge to main.
- Tests only where they are needed: span building, dominance and precedence (pure functions), the event contract on
  both sides, and that a video failure leaves audio running. QA is manual on the live site, walking a Bloomberg session.
- Update `docs/how-it-works.md` (§9 becomes built, with the real numbers from the walk) and `docs/PROGRESS.md`.

## 8. Left to the builder

- The yt-dlp format selection and the ffmpeg arrangement for two outputs, given the spike result.
- The change-detection metric and its default threshold.
- JPEG quality and crop resize (keep text readable; tens of KB).
- The exact wording of `caption/v1`, within §4.2.
- How the backend knows a span has settled (from the tracker's timeline or stored windows).
