import numpy as np

from speech.asr import FakeTranscriber, to_segment
from speech.events import Word


def test_to_segment_shifts_times_by_offset_and_joins_text():
    words = [Word(w="the", t0=0.1, t1=0.3, p=0.9), Word(w="fed", t0=0.4, t1=0.8, p=0.7)]
    segment = to_segment(words, offset=100.0)
    assert segment is not None
    assert (segment.t0, segment.t1) == (100.1, 100.8)
    assert segment.text == "the fed"
    assert [w.t0 for w in segment.words] == [100.1, 100.4]


def test_to_segment_returns_none_for_no_words():
    assert to_segment([], offset=5.0) is None


def test_fake_transcriber_plays_its_script_then_silence():
    fake = FakeTranscriber([[Word(w="a", t0=0.0, t1=0.5, p=1.0)]])
    audio = np.zeros(16000, dtype=np.float32)
    assert [w.w for w in fake.transcribe(audio)] == ["a"]
    assert fake.transcribe(audio) == []
    assert fake.name == "fake"
