"""What a session leaves behind: the raw audio and every event, so it can be replayed."""

import base64
import json
from pathlib import Path

from speech.events import CaptionFrame, Event


class Recorder:
    def __init__(self, root: Path, session_id: str) -> None:
        directory = root / session_id
        directory.mkdir(parents=True, exist_ok=True)
        self._directory = directory
        self._audio = (directory / "audio.raw").open("ab")
        self._events = (directory / "events.jsonl").open("a", encoding="utf-8")
        self._frames = None

    def write_audio(self, frame: bytes) -> None:
        self._audio.write(frame)

    def write_event(self, event: Event) -> None:
        # A caption frame's bytes are kept as a file by write_crop, not inside the event log.
        data = event.model_dump(exclude={"jpeg_b64"}) if isinstance(event, CaptionFrame) else event.model_dump()
        self._events.write(json.dumps(data) + "\n")
        self._events.flush()

    def write_crop(self, frame: CaptionFrame) -> None:
        """The crop as a JPEG under frames/, and a line in frames.jsonl, which a replay reads back."""
        if self._frames is None:
            (self._directory / "frames").mkdir(exist_ok=True)
            self._frames = (self._directory / "frames.jsonl").open("a", encoding="utf-8")
        name = f"{frame.t:.3f}.jpg"
        (self._directory / "frames" / name).write_bytes(base64.b64decode(frame.jpeg_b64))
        self._frames.write(json.dumps({"t": frame.t, "file": name, "ocr_text": frame.ocr_text}) + "\n")
        self._frames.flush()

    def close(self) -> None:
        self._audio.close()
        self._events.close()
        if self._frames is not None:
            self._frames.close()
