import pytest
from pydantic import ValidationError

from speech.events import AsrSegment, Health, SessionConfig, SessionEnded, StartMessage, Word, parse_event


def test_start_message_needs_exactly_one_source():
    StartMessage(session_id="s1", url="https://youtube.com/watch?v=abc")
    StartMessage(session_id="s1", file="/tmp/a.wav")
    with pytest.raises(ValidationError):
        StartMessage(session_id="s1")
    with pytest.raises(ValidationError):
        StartMessage(session_id="s1", url="u", file="f")


def test_start_message_defaults_config():
    start = StartMessage(session_id="s1", url="u")
    assert start.config == SessionConfig()
    assert start.config.chunk_min_s == 5.0
    assert start.config.chunk_max_s == 15.0
    assert start.config.model == "large-v3"
    assert start.speed == 1.0


def test_parse_event_round_trips_every_type():
    events = [
        AsrSegment(t0=1.0, t1=2.5, text="hello there", words=[Word(w="hello", t0=1.0, t1=1.4, p=0.9), Word(w="there", t0=1.5, t1=2.5, p=0.8)]),
        Health(t=10.0, lag_s=3.2, gpu_ms_asr=800.0, buffer_s=2.0),
        SessionEnded(reason="source_ended"),
    ]
    for event in events:
        assert parse_event(event.model_dump_json()) == event


def test_parse_event_rejects_unknown_type():
    with pytest.raises(ValidationError):
        parse_event('{"type": "nope"}')


def test_start_message_rejects_an_unsafe_session_id():
    for unsafe in ["../x", "/etc/x"]:
        with pytest.raises(ValidationError):
            StartMessage(session_id=unsafe, url="u")
    StartMessage(session_id="3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c", url="u")
