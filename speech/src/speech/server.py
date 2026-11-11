"""The one door: a WebSocket per session, a health probe, nothing else."""

import asyncio
import os
import threading
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from pydantic import ValidationError

from speech.asr import Transcriber, WhisperTranscriber
from speech.diarizer import DEFAULT_DIAR_MODEL, Diarizer, PyannoteDiarizer
from speech.events import SessionEnded, StartMessage
from speech.recorder import Recorder
from speech.registry import Registry
from speech.registry_store import RegistryStore
from speech.session import run_session
from speech.source import FileSource, Source, SourceError, YoutubeSource, ffmpeg_raw_pcm


def build_source(start: StartMessage, data_root: Path) -> Source:
    if start.url is not None:
        return YoutubeSource(start.url, start_s=start.start_at, max_speed=start.max_speed)
    if start.replay_of is not None:
        recording = data_root / start.replay_of / "audio.raw"
        if not recording.is_file():
            raise SourceError(f"no recording for {start.replay_of}")
        return FileSource(str(recording), speed=start.speed, spawn=ffmpeg_raw_pcm, start_s=start.start_at)
    assert start.file is not None
    return FileSource(start.file, speed=start.speed, start_s=start.start_at)


def describe(error: dict) -> str:
    where = ".".join(str(part) for part in error["loc"])
    return f"{where}: {error['msg']}" if where else str(error["msg"])


async def refuse(ws: WebSocket, message: str) -> None:
    await ws.send_text(SessionEnded(reason="error", message=message).model_dump_json())
    await ws.close()


def build_registry(start: StartMessage, data_root: Path) -> tuple[Registry, RegistryStore]:
    """The leg's registry: the one it is told to inherit, or its own earlier legs', else a fresh one past the floor."""
    config = start.config
    own = RegistryStore(data_root / start.session_id)
    saved = None
    if start.registry_from is not None:
        saved = RegistryStore(data_root / start.registry_from).load()
    elif start.start_at > 0:
        saved = own.load()
    if saved is None:
        return Registry(config.match_threshold, config.merge_threshold, floor=start.speaker_floor), own
    try:
        return Registry.restore(saved, config.match_threshold, config.merge_threshold, floor=start.speaker_floor), own
    except (KeyError, TypeError, ValueError):
        return Registry(config.match_threshold, config.merge_threshold, floor=start.speaker_floor), own


def create_app(
    transcriber_factory: Callable[[], Transcriber],
    data_root: Path,
    diarizer_factory: Callable[[], Diarizer] | None = None,
) -> FastAPI:
    app = FastAPI()
    state: dict = {"transcriber": None, "diarizer": None}
    lock = threading.Lock()
    running: set[str] = set()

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
        return {"status": "ok", "model_loaded": state["transcriber"] is not None, "diarizer_loaded": state["diarizer"] is not None, "sessions": sorted(running)}

    @app.websocket("/sessions")
    async def sessions(ws: WebSocket) -> None:
        await ws.accept()
        try:
            start = StartMessage.model_validate_json(await ws.receive_text())
        except ValidationError as error:
            await refuse(ws, describe(error.errors()[0]))
            return
        with lock:
            taken = start.session_id in running
            running.add(start.session_id)
        if taken:
            await refuse(ws, f"session {start.session_id} is already running")
            return
        try:
            source = build_source(start, data_root)
            recorder = Recorder(data_root, start.session_id, start_at=start.start_at) if start.record else None
        except Exception as error:  # an unwritable data root must still answer with an event
            with lock:
                running.discard(start.session_id)
            await refuse(ws, str(error))
            return

        loop = asyncio.get_running_loop()
        queue: asyncio.Queue = asyncio.Queue()
        stop = threading.Event()

        def work() -> None:
            try:
                # Loaded here so a diarizer that fails to load ends this session with an error event.
                diar = diarizer() if start.config.diarize else None
                registry, store = build_registry(start, data_root)
                for event in run_session(
                    start, source, transcriber(), recorder=recorder, stop=stop, diarizer=diar,
                    registry=registry, persist=store.save,
                ):
                    loop.call_soon_threadsafe(queue.put_nowait, event)
            except Exception as error:  # a model that fails to load is reported, never silent
                loop.call_soon_threadsafe(queue.put_nowait, SessionEnded(reason="error", message=str(error)))
            finally:
                if recorder:
                    recorder.close()
                with lock:
                    running.discard(start.session_id)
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
        finally:
            # Whatever ended the loop (disconnect, shutdown, a failed send), nobody is listening any more.
            stop.set()
            source.stop()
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
