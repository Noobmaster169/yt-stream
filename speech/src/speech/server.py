"""The one door: a WebSocket per session, a health probe, nothing else."""

import asyncio
import logging
import os
import threading
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from speech.asr import Transcriber, WhisperTranscriber
from speech.captions import CaptionFeed, CaptionGate, LiveCaptionFeed, RapidReader, ReplayCaptionFeed, TextReader
from speech.diarizer import DEFAULT_DIAR_MODEL, Diarizer, PyannoteDiarizer
from speech.events import SessionEnded, StartMessage
from speech.recorder import Recorder
from speech.session import run_session
from speech.source import FileSource, Source, SourceError, VideoSpec, YoutubeSource, ffmpeg_raw_pcm

log = logging.getLogger(__name__)


# One reader for the process, like the transcriber: its models load once, on the first crop of the first session.
_shared_reader: RapidReader | None = None


def shared_reader() -> TextReader:
    global _shared_reader
    if _shared_reader is None:
        _shared_reader = RapidReader()
    return _shared_reader


def live_captions(start: StartMessage, reader_factory: Callable[[], TextReader]) -> LiveCaptionFeed:
    """A reader that fails to load turns the feed off after a few crops; the session still runs on its audio."""
    config = start.config
    return LiveCaptionFeed(CaptionGate(reader_factory(), config.caption_change), config.caption_region, config.caption_masks)


def build_source(
    start: StartMessage, data_root: Path, reader_factory: Callable[[], TextReader] = shared_reader
) -> tuple[Source, CaptionFeed | None]:
    config = start.config
    if start.url is not None:
        if not config.captions:
            return YoutubeSource(start.url), None
        feed = live_captions(start, reader_factory)
        video = VideoSpec.for_region(config.caption_every_s, config.caption_region)
        return YoutubeSource(start.url, video=video, on_picture=feed.push), feed
    if start.replay_of is not None:
        directory = data_root / start.replay_of
        recording = directory / "audio.raw"
        if not recording.is_file():
            raise SourceError(f"no recording for {start.replay_of}")
        # A session recorded before captions, or with them off, has no frames.jsonl and replays as audio only.
        feed = ReplayCaptionFeed(directory) if config.captions and (directory / "frames.jsonl").is_file() else None
        return FileSource(str(recording), speed=start.speed, spawn=ffmpeg_raw_pcm), feed
    assert start.file is not None
    return FileSource(start.file, speed=start.speed), None


def describe(error: dict) -> str:
    where = ".".join(str(part) for part in error["loc"])
    return f"{where}: {error['msg']}" if where else str(error["msg"])


async def refuse(ws: WebSocket, message: str) -> None:
    await ws.send_text(SessionEnded(reason="error", message=message).model_dump_json())
    await ws.close()


def create_app(
    transcriber_factory: Callable[[], Transcriber],
    data_root: Path,
    diarizer_factory: Callable[[], Diarizer] | None = None,
) -> FastAPI:
    app = FastAPI()
    state: dict = {"transcriber": None, "diarizer": None}
    lock = threading.Lock()

    def transcriber() -> Transcriber:
        # One model for the process: loading large-v3 takes seconds and gigabytes.
        with lock:
            if state["transcriber"] is None:
                state["transcriber"] = transcriber_factory()
            return state["transcriber"]

    def diarizer() -> Diarizer | None:
        if diarizer_factory is None:
            return None
        # One pipeline for the process too: pyannote holds about 10 GB of GPU memory.
        with lock:
            if state["diarizer"] is None:
                state["diarizer"] = diarizer_factory()
            return state["diarizer"]

    @app.get("/healthz")
    def healthz() -> dict:
        return {"status": "ok", "model_loaded": state["transcriber"] is not None, "diarizer_loaded": state["diarizer"] is not None}

    @app.websocket("/sessions")
    async def sessions(ws: WebSocket) -> None:
        await ws.accept()
        try:
            start = StartMessage.model_validate_json(await ws.receive_text())
        except ValidationError as error:
            await refuse(ws, describe(error.errors()[0]))
            return
        captions = None
        try:
            source, captions = build_source(start, data_root)
            recorder = Recorder(data_root, start.session_id)
        except Exception as error:  # an unwritable data root must still answer with an event
            if isinstance(captions, LiveCaptionFeed):
                captions.close()
            await refuse(ws, str(error))
            return

        def close_captions() -> None:
            # A stop must not wait for crops still queued to be read.
            if isinstance(captions, LiveCaptionFeed):
                captions.close()

        loop = asyncio.get_running_loop()
        queue: asyncio.Queue = asyncio.Queue()
        stop = threading.Event()

        def work() -> None:
            try:
                # Loaded here so a diarizer that fails to load ends this session with an error event.
                diar = diarizer() if start.config.diarize else None
                for event in run_session(start, source, transcriber(), recorder=recorder, stop=stop, diarizer=diar, captions=captions):
                    loop.call_soon_threadsafe(queue.put_nowait, event)
            except Exception as error:  # a model that fails to load is reported, never silent
                loop.call_soon_threadsafe(queue.put_nowait, SessionEnded(reason="error", message=str(error)))
            finally:
                close_captions()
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
                close_captions()

        watcher = asyncio.create_task(watch_close())
        try:
            while (event := await queue.get()) is not None:
                await ws.send_text(event.model_dump_json())
        finally:
            # Whatever ended the loop (disconnect, shutdown, a failed send), nobody is listening any more.
            stop.set()
            source.stop()
            close_captions()
            watcher.cancel()
            await asyncio.gather(watcher, return_exceptions=True)
            try:
                await ws.close()
            except RuntimeError:
                # The client may have closed first, and Starlette raises on a second close.
                pass

    return app


def main() -> None:
    import uvicorn

    model = os.environ.get("SPEECH_MODEL", "large-v3")
    diar_model = os.environ.get("SPEECH_DIAR_MODEL", DEFAULT_DIAR_MODEL)
    app = create_app(
        lambda: WhisperTranscriber(model=model),
        data_root=Path(os.environ.get("SPEECH_DATA", "data")),
        diarizer_factory=lambda: PyannoteDiarizer(model=diar_model),
    )
    uvicorn.run(app, host=os.environ.get("SPEECH_HOST", "127.0.0.1"), port=int(os.environ.get("SPEECH_PORT", "8100")))


if __name__ == "__main__":
    main()
