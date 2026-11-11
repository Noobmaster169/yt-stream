"""What a session leaves behind: the raw audio and every event, so it can be replayed."""

import json
from pathlib import Path

from speech.events import Event


class Recorder:
    def __init__(self, root: Path, session_id: str, start_at: float = 0.0) -> None:
        directory = root / session_id
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / "audio.raw"
        if start_at > 0:
            # A byte offset in the file is t * 32000: cut what a failed leg wrote past start_at, or pad a gap.
            size = int(start_at * 16000) * 2
            with path.open("ab"):
                pass
            with path.open("r+b") as f:
                f.seek(0, 2)
                if f.tell() > size:
                    f.truncate(size)
                elif f.tell() < size:
                    f.write(b"\0" * (size - f.tell()))
        self._audio = path.open("ab")
        self._events = (directory / "events.jsonl").open("a", encoding="utf-8")

    def write_audio(self, frame: bytes) -> None:
        self._audio.write(frame)

    def write_event(self, event: Event) -> None:
        self._events.write(json.dumps(event.model_dump()) + "\n")
        self._events.flush()

    def close(self) -> None:
        self._audio.close()
        self._events.close()
