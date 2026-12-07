"""The loop: frames in, chunks cut, chunks transcribed, events out. Pure apart from the injected clock."""

import logging
import threading
import time
from datetime import datetime, timezone
from typing import Callable, Iterator

import numpy as np

from speech.asr import Transcriber, to_segment
from speech.captions import CaptionFeed
from speech.chunker import Chunk, Chunker
from speech.clock import StreamClock
from speech.diarization import Diarization
from speech.diarizer import Diarizer
from speech.events import Event, Health, SessionEnded, SessionStarted, StartMessage
from speech.recorder import Recorder
from speech.source import Source

log = logging.getLogger(__name__)

# How long the end of a session waits for crops still being read. A recording's backlog on the CPU can take minutes;
# a reader that hangs must not hold session.ended for ever.
CAPTION_FINISH_TIMEOUT_S = 600.0


def run_session(
    start: StartMessage,
    source: Source,
    transcriber: Transcriber,
    recorder: Recorder | None = None,
    now: Callable[[], float] = time.time,
    stop: threading.Event | None = None,
    diarizer: Diarizer | None = None,
    captions: CaptionFeed | None = None,
) -> Iterator[Event]:
    clock = StreamClock()
    chunker = Chunker(start.config.chunk_min_s, start.config.chunk_max_s, start.config.silence_s)
    started_wall = now()
    diarization = Diarization(start.config, diarizer, now) if diarizer is not None and start.config.diarize else None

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
        yield record(Health(
            t=clock.t,
            lag_s=round((now() - started_wall) - chunk.t1, 3),
            gpu_ms_asr=round(asr_ms, 1),
            gpu_ms_diar=diarization.gpu_ms if diarization is not None else 0.0,
            buffer_s=chunker.buffered_s,
        ))

    def caption_frames(upto_t: float) -> Iterator[Event]:
        if captions is None:
            return
        for frame in captions.take(upto_t):
            if recorder:
                recorder.write_crop(frame)
            yield record(frame)

    def ended(event: SessionEnded) -> SessionEnded:
        # The event already carries the first error; failing to write it must not replace that error.
        try:
            record(event)
        except OSError:
            pass
        return event

    stopped = False
    try:
        yield record(SessionStarted(
            session_id=start.session_id,
            started_at=datetime.now(timezone.utc).isoformat(),
            source=source.describe(),
            models={"asr": transcriber.name, **({"diarization": diarization.diarizer.name} if diarization is not None else {})},
            config=start.config,
        ))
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
            if diarization is not None:
                for event in diarization.push(frame, clock.t):
                    yield record(event)
            # A crop is handed on once the audio has reached its time, so frames and audio stay in step at any speed.
            yield from caption_frames(clock.t)
        tail = chunker.flush()
        if tail:
            yield from transcribe(tail)
        if diarization is not None and not stopped:
            for event in diarization.finish(clock.t):
                yield record(event)
        if captions is not None and not stopped:
            # The video can run ahead of what has been read; a recording's last captions are still worth having.
            if not captions.finish(timeout=CAPTION_FINISH_TIMEOUT_S):
                log.warning("caption reader still busy after %.0f s; ending without its last crops", CAPTION_FINISH_TIMEOUT_S)
        yield from caption_frames(float("inf") if not stopped else clock.t)
        yield record(SessionEnded(reason="stopped" if stopped else "source_ended"))
    except Exception as error:
        yield ended(SessionEnded(reason="error", message=str(error)))
    finally:
        # A consumer that closes early (socket gone) must still release the source.
        source.stop()
