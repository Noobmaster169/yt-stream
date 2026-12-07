# Phase 6: caption names

Spec: `docs/superpowers/specs/2026-12-07-caption-names-design.md`. Plan: `docs/superpowers/plans/2026-12-07-phase-06-captions.md`.

## Scope

Speaker names from the on-screen lower-third caption, live, outranking transcript names. Speech reads the video beside
the audio (a second, video-only yt-dlp read from the stream's start, same clock), crops the band at 0.55 to 0.875 of
the frame height once a second, reads its text locally with RapidOCR, and sends a crop (`caption.frame`) only when the
text changed. The backend stores the crop, reads it with a vision model (`caption/v1`, sonnet, four at a time),
builds caption spans, and once diarization has settled a span, names the voice holding at least 70% of its labelled
speech. Every crop, reading and judged span is stored; the speaker drawer shows the crops behind a speaker's name.

## What the box taught (2026-12-07, Bloomberg `QB5BNdBFujE`)

- YouTube serves the stream as HLS/DASH only, audio and video apart. yt-dlp cannot mux a `--live-from-start` read to
  stdout (only video comes out), so video is its own read. Two live reads in one directory collide on yt-dlp's fixed
  fragment names (`--Frag40`); each read now gets its own temp dir.
- Name captions are brief (one to five seconds) over moving video: pixel change detection missed them or fired up to
  2,200 times an hour. Text change detection fired 8 times in 160 s and caught every name caption.
- RapidOCR: 0.13 s a crop on the box's GPU (`onnxruntime-gpu` 1.22, CUDA 12 from torch), 0.7 s on the CPU with the
  angle classifier off. A live-from-start read caught up ~1,485 s of stream in 150 s with every crop read; 238 crops
  were sent, most during a fast-cut guest promo.
- On a strip holding a name caption beside a `HUSAIN:` headline, haiku first called it `other`; after the prompt said
  a person caption beside headlines is still `person`, both read "Arif Husain". sonnet was faster (5.5 s vs 9.8 s).

## Deploying

The box's `diarize` env needs `pip install pillow rapidocr-onnxruntime`, then, for the GPU,
`pip uninstall -y onnxruntime && pip install onnxruntime-gpu==1.22.0` (without it captions run on the CPU). Migration
`006_captions.sql` runs with the api's usual migrate step.

## Exit checklist

- [x] `pnpm test` and `pnpm type-check` green in `backend/` (184); `pnpm test`, `tsc`, `pnpm lint`, `pnpm build` in
      `frontend/` (96); speech `pytest` (87 passed, 1 skipped). 2026-12-07.
- [x] On the box, a live session on `QB5BNdBFujE` produced `caption.frame` events with name captions in their OCR text
      (Scarlet Fu, Haidi Stroud-Watts, Guy Johnson, Arif Husain), `frames/` and `frames.jsonl` written.
- [x] A real vision call reads "Arif Husain, T. Rowe Price CIO & Fixed Income Global Head" from a crop that also holds
      a `HUSAIN:` headline.
- [x] Deployed 2026-12-07 (`0560a02`, then `be16b97` so auto-deploy keeps `onnxruntime-gpu` over the CPU build that
      `rapidocr-onnxruntime` pulls in). A 90 s live session on `QB5BNdBFujE` (extraction off) through the deployed api:
      23 crops sent and read (12 other, 8 headline, 2 promo, 1 person), 23 vision calls at 8.6 s mean, no errors; one
      accepted span named S1 "Maria Municchi, M&G Investments, Multi-Asset Fund Manager" (share 1.0), checked against
      the crop, whose "OHB FALLS…" headline was rightly ignored.
- [ ] Watch on the dashboard: the "caption" marker in the speakers panel, the crop in the drawer, and a host asking a
      question under a guest's caption left unnamed (a rejected "no dominant speaker" span).
