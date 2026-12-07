# Progress

Phases 1 to 6 and 5b are done (`docs/phases/`); phase 6 awaits live QA after deploy.

## Phases

1. Thinnest slice: ASR only, transcript under the video. Done 2026-09-23.
2. Speakers: windowed diarization, registry, turns, speakers panel. Done 2026-09-27.
3. Claims: extraction, evidence check, claims feed, audit drawer. Done 2026-09-28.
4. Names and polish: naming, merges, topics, delay slider, status bar. Done 2026-09-29 (walked on a replay).
5. Replay and deploy: file input, replay, compare page, compose on the box. Done 2026-09-29 (live QA pending).
5b. Claims explorer: `/claims`, every claim across sessions with topic and speaker overviews. Done 2026-09-29.
6. Caption names: lower-third captions read from the video become speaker names, outranking transcript names. Built 2026-12-07 (live QA pending).

## Deployed

Since 2026-09-23 the api runs on the Monash box behind `https://antiques-hazelnut-footman.ngrok-free.dev`
with speech on the same box's GPU; `deploy/README.md` is the runbook. A push to `main` reaches
the box within three minutes. The frontend is a Vercel project pointed at that URL.

## ASR chunking for fast talkers (2026-12-06)

On Bloomberg live, 50 to 66 % of ASR chunks were cut at the 15 s cap mid-speech, because a fast talker never leaves
the quiet half-second the cutter waited for, and the word on the cut was lost or garbled. The cutter now moves a
forced cut to the quietest 100 ms of the last 5 s, transcribes each chunk with the 2 s before it, keeps only the words
whose midpoint is its own (the last second is taken from the next chunk), reads a chunk again without context when
Whisper stops early on loud audio, and drops a word repeated across a join. Settings `cut_search_s`,
`chunk_overlap_s`, `chunk_holdback_s`; all 0 is the old cutter.

Measured on the box with the real `run_session`, seven 5 min excerpts of stored audio (five of them the fastest
stretches, 215 to 240 words a minute), against Whisper large-v3 run once over each whole excerpt: words missing
144 before, 102 after (-29 %); difference from the reference 3.85 % before, 3.40 % after; extra words 60 and 62.
Two excerpts got slightly worse (+0.6 and +1.0 points, substitutions where a chunk heard different context). Cost:
about 15 % more GPU time per chunk, and the last second of a chunk reaches the transcript with the next chunk. The
reference is the same model, so words Whisper drops in both readings are not counted. Five long transcript gaps
over loud audio in stored sessions were checked and held no speech (music, breaks).

## Deferred

Anything found outside the current phase's scope is written here, not built.

- `lag_s` is negative because ffmpeg starts from the HLS backlog and reads it faster than real
  time; decide what lag should mean, and consider `-live_start_index -1` or the HLS program
  date time as the reference.
- The SSE stream stays open, sending only pings, after a session stops; close it on a
  terminal status.
- Starlette's TestClient warns that using `httpx` is deprecated and asks for `httpx2`; move
  the speech tests over when upgrading.
- Speech logs an unhandled `WebSocketDisconnect` traceback on stop, when it sends
  `session.ended` after the backend has closed the socket; catch it.
- Overlapping speech is flattened by pyannote's exclusive view, so each word has one speaker by design.
- Nothing reads the `turns` table yet; it is audit data for the phase 3 drawer.
- A diarizer exception ends the whole session with an error, and ASR stops with it. Decide
  whether a failed window should be skipped instead, which needs a warning event.
- Backend tests default to Postgres on 5434. `TEST_PG_PORT` overrides it for when another
  local stack holds that port.
- Speaker history (timeline, talk totals) lives in the backend process only, which is fine
  while sessions are never resumed after a restart.
- The speaker palette cycles every 8 ids, so S1 and S9 share a colour; the id label still tells
  them apart.
- Within-window splits create extra speakers: when pyannote gives one voice two local speakers,
  the one-to-one rule makes the weaker one new even above the match threshold (S12 at 0.614,
  S13 at 0.831 in the phase 2 walk). Consider letting it fall back to the taken entry above the
  merge threshold.
- Production speech still runs phase 1 code until this branch is pushed to `main`; the push
  restarts it with diarization on and about 16 GB of GPU memory in use.
- The relabel flash compares stored speakers, not displayed ones: a word with no speaker is drawn
  in its neighbour's colour, and when a later window gives it another speaker its colour changes
  without a flash. Compare the folded, resolved ids of the segment before and after instead.
- The speaker drawer has name proposals and match scores; the turn list is still not shown, and the `turns` table is still unread.
- A claim keeps the speaker its quote's line had at extraction time; a later relabel of that line
  does not re-attribute the claim. The drawer shows the window as it was.
- `llm_calls.input_tokens` is the proxy's uncached count and excludes cache reads, so the drawer shows
  single-digit input tokens for a 5 KB prompt. Store the cache read count too, or sum them.
- The extraction window after an outage can be 140 s long and take 19 s; a cap on the fresh part below
  `extract_max_s` would trade completeness for latency. Decide which the demo wants.
- A quote from the middle of a long same-speaker run carries the run's start time, not the word's.

- `auto-deploy.sh` fast-forwards the clone before it builds, so a build that fails or a run that dies
  leaves the clone at the target commit and the next cron run sees nothing to do. The 2026-09-28
  deploy of phase 3 died this way (the script overwrote itself, fixed since) and had to be finished
  by hand. Deploy from a marker of the last successful commit instead of the clone's HEAD.
- The naming loop asks about every unnamed speaker in the window each minute; a speaker who is never introduced costs one `sonnet` call a minute while they talk. Consider backing off per speaker after N empty answers.
- Phase 4 was walked on a replay of the phase 3 transcript, because the box's SSH port was unreachable from this network on
  2026-09-29. On the next live session, watch a name arrive on an open page over SSE, and the status bar's `proxy` turn red
  while the proxy is stopped.
- `haiku` on the `claude -p` rail thinks for 40 to 105 s per naming call and the proxy's `claudecli` provider takes no thinking
  controls; naming defaults to `sonnet` for that reason. Revisit if the proxy gains an effort setting for that provider.
- A name given on weak evidence (addressed mid-answer, 0.75 to 0.80) labels every line and claim of that speaker. Consider a
  higher floor for the "addressed by name" kind of evidence, or showing names under 0.85 with a marker.
- Caption names: the crop region and the OCR text gate are one layout for every channel; a channel with captions
  elsewhere needs its own `caption_region`. The same caption name on two unmerged speakers (a diarization split) is
  stored, not merged. Every crop is kept, which is the data for measuring the feature and, later, for replacing the
  vision model; a labelling view would turn it into ground truth.
- Topics are free text from the model; near-duplicates (`polls`, `polling`, `politics`, `us politics`) split the
  explorer's topic counts. An alias table or a fixed vocabulary would merge them.
- A fast replay runs its claim and naming calls behind the audio, so a run sees the speaker names, merges and diarization relabels from past its `upTo` that a live run would only have got later. Minor for comparisons; note it when a replay's speakers disagree with its claims (see the phase 5 note).
