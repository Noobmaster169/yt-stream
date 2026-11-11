"""What a session leaves behind: the raw audio and every event, so it can be replayed."""

import json
from pathlib import Path

from speech.events import Event


class Recorder:
    def __init__(self, root: Path, session_id: str) -> None:
        directory = root / session_id
        directory.mkdir(parents=True, exist_ok=True)
        self._path = directory / "audio.raw"
        self._audio = self._path.open("ab")
        self._events = (directory / "events.jsonl").open("a", encoding="utf-8")

    def align(self, t: float) -> None:
        """Cut or zero-pad audio.raw to where the audio starts, so a byte offset is always t * 32000."""
        size = int(t * 16000) * 2
        self._audio.flush()
        with self._path.open("r+b") as f:
            end = f.seek(0, 2)
            if end > size:
                f.truncate(size)
            elif end < size:
                f.write(b"\0" * (size - end))
        self._audio.seek(0, 2)

    def write_audio(self, frame: bytes) -> None:
        self._audio.write(frame)

    def write_event(self, event: Event) -> None:
        self._events.write(json.dumps(event.model_dump()) + "\n")
        self._events.flush()

    def close(self) -> None:
        self._audio.close()
        self._events.close()
