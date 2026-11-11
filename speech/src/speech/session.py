"""The loop: frames in, chunks cut, chunks transcribed, events out. Pure apart from the injected clock."""

import itertools
import threading
import time
from datetime import datetime, timezone
from typing import Callable, Iterator

import numpy as np

from speech.asr import Transcriber, to_segment
from speech.chunker import Chunk, Chunker
from speech.clock import StreamClock
from speech.diarization import Diarization
from speech.diarizer import Diarizer
from speech.events import Event, Health, SessionEnded, SessionStarted, StartMessage
from speech.recorder import Recorder
from speech.registry import Registry
from speech.source import Source


def run_session(
    start: StartMessage,
    source: Source,
    transcriber: Transcriber,
    recorder: Recorder | None = None,
    now: Callable[[], float] = time.time,
    stop: threading.Event | None = None,
    diarizer: Diarizer | None = None,
    registry: Registry | None = None,
    persist: Callable[[dict], None] | None = None,
) -> Iterator[Event]:
    chunker = Chunker(start.config.chunk_min_s, start.config.chunk_max_s, start.config.silence_s)
    started_wall = now()
    use_diarization = diarizer is not None and start.config.diarize
    diarization: Diarization | None = None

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
            lag_s=round((now() - started_wall) - (chunk.t1 - first_t), 3),
            gpu_ms_asr=round(asr_ms, 1),
            gpu_ms_diar=diarization.gpu_ms if diarization is not None else 0.0,
            buffer_s=chunker.buffered_s,
            behind_s=(
                round(now() - (source.broadcast_start + clock.t), 3) if source.broadcast_start is not None else None
            ),
        ))

    def ended(event: SessionEnded) -> SessionEnded:
        # The event already carries the first error; failing to write it must not replace that error.
        try:
            record(event)
        except OSError:
            pass
        return event

    def started(start_at: float) -> SessionStarted:
        return record(SessionStarted(
            session_id=start.session_id,
            started_at=datetime.now(timezone.utc).isoformat(),
            source=source.describe(),
            models={"asr": transcriber.name, **({"diarization": diarizer.name} if use_diarization else {})},
            config=start.config,
            start_at=start_at,
            broadcast_start=source.broadcast_start,
        ))

    first_t = start.start_at
    stopped = False
    try:
        try:
            frames = iter(source.frames())
            first = next(frames)
        except StopIteration:
            # Nothing to read (for instance a resume past the end of a recording): started, then over.
            yield started(start.start_at)
            yield record(SessionEnded(reason="source_ended"))
            return
        except Exception:
            yield started(start.start_at)
            raise
        # The source knows where its first frame sits on the stream clock only once it has found it.
        first_t = source.first_t
        clock = StreamClock(start_s=first_t)
        if recorder and (first_t > 0 or start.start_at > 0):
            recorder.align(first_t)
        if use_diarization:
            diarization = Diarization(start.config, diarizer, now, start_t=first_t, registry=registry, persist=persist)
        yield started(first_t)
        for raw in itertools.chain([first], frames):
            # A frame is processed only if it ends by stop_at; the one that would pass it ends the session.
            if start.stop_at is not None and clock.t + len(raw) / 2 / clock.sample_rate > start.stop_at + 1e-9:
                source.stop()
                break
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
        # A source told to stop ends its frames quietly; that is still a stop, not the end of the stream.
        if stop is not None and stop.is_set():
            stopped = True
        tail = chunker.flush()
        if tail:
            yield from transcribe(tail)
        if diarization is not None and not stopped:
            for event in diarization.finish(clock.t):
                yield record(event)
        yield record(SessionEnded(reason="stopped" if stopped else "source_ended"))
    except Exception as error:
        yield ended(SessionEnded(reason="error", message=str(error)))
    finally:
        # A consumer that closes early (socket gone) must still release the source.
        source.stop()
