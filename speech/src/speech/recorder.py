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
