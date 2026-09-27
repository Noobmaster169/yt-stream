import shutil
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from speech.asr import FakeTranscriber
from speech.diarizer import FakeDiarizer
from speech.events import Word, parse_event
from speech.server import create_app

FIXTURE = str(Path(__file__).parent / "fixtures" / "tone-3s.wav")
needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not on PATH")


def test_healthz_reports_model_state(tmp_path: Path):
    app = create_app(lambda: FakeTranscriber([]), data_root=tmp_path)
    with TestClient(app) as client:
        assert client.get("/healthz").json() == {"status": "ok", "model_loaded": False, "diarizer_loaded": False}


def test_healthz_reports_diarizer_state(tmp_path: Path):
    app = create_app(lambda: FakeTranscriber([]), data_root=tmp_path, diarizer_factory=lambda: FakeDiarizer([]))
    with TestClient(app) as client:
        assert client.get("/healthz").json() == {"status": "ok", "model_loaded": False, "diarizer_loaded": False}


@needs_ffmpeg
def test_websocket_session_over_a_file(tmp_path: Path):
    app = create_app(
        lambda: FakeTranscriber([[Word(w="tone", t0=0.0, t1=1.0, p=1.0)]]),
        data_root=tmp_path,
        diarizer_factory=lambda: FakeDiarizer([]),
    )
    with TestClient(app) as client, client.websocket_connect("/sessions") as ws:
        ws.send_json({"session_id": "t1", "file": FIXTURE, "speed": 0})
        events = []
        while True:
            event = parse_event(ws.receive_text())
            events.append(event)
            if event.type == "session.ended":
                break
    # The 3 s file never reaches a scheduled step; source end still diarizes it once.
    assert [e.type for e in events] == ["session.started", "asr.segment", "health", "diar.turns", "session.ended"]
    assert (events[3].window.t0, events[3].window.t1) == (0.0, 3.0)
    assert events[1].text == "tone" and events[1].t0 == 0.0
    assert events[-1].reason == "source_ended"
    assert (tmp_path / "t1" / "audio.raw").stat().st_size == 16000 * 3 * 2
    assert client.get("/healthz").json()["model_loaded"] is True
    assert client.get("/healthz").json()["diarizer_loaded"] is True


def test_websocket_rejects_a_bad_start_message(tmp_path: Path):
    app = create_app(lambda: FakeTranscriber([]), data_root=tmp_path)
    with TestClient(app) as client, client.websocket_connect("/sessions") as ws:
        ws.send_json({"session_id": "t2"})
        event = parse_event(ws.receive_text())
    assert event.type == "session.ended" and event.reason == "error" and "url or file" in event.message


@needs_ffmpeg
def test_client_disconnect_stops_the_session(tmp_path: Path):
    app = create_app(lambda: FakeTranscriber([]), data_root=tmp_path)
    events_file = tmp_path / "t3" / "events.jsonl"
    with TestClient(app) as client:
        with client.websocket_connect("/sessions") as ws:
            ws.send_json({"session_id": "t3", "file": FIXTURE, "speed": 0.25})
            assert parse_event(ws.receive_text()).type == "session.started"
        last = None
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            lines = events_file.read_text().splitlines() if events_file.exists() else []
            last = parse_event(lines[-1]) if lines else None
            if last is not None and last.type == "session.ended":
                break
            time.sleep(0.1)
    assert last is not None and last.type == "session.ended" and last.reason == "stopped"
