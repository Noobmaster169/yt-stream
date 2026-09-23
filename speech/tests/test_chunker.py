import numpy as np

from speech.chunker import Chunker, rms_silent

FRAME_S = 0.5
SR = 16000


def loud() -> np.ndarray:
    return np.full(int(SR * FRAME_S), 0.3, dtype=np.float32)


def quiet() -> np.ndarray:
    return np.zeros(int(SR * FRAME_S), dtype=np.float32)


def push_all(chunker: Chunker, frames: list[np.ndarray]):
    out = []
    t = 0.0
    for frame in frames:
        chunk = chunker.push(frame, t)
        if chunk is not None:
            out.append(chunk)
        t += FRAME_S
    return out


def test_rms_silent_threshold():
    assert rms_silent(quiet())
    assert not rms_silent(loud())


def test_cuts_at_first_silence_after_min():
    chunker = Chunker(min_s=5.0, max_s=15.0, silence_s=0.5)
    frames = [loud()] * 10 + [quiet()] + [loud()] * 4  # 5 s loud, 0.5 s quiet, 2 s loud
    chunks = push_all(chunker, frames)
    assert len(chunks) == 1
    assert (chunks[0].t0, chunks[0].t1) == (0.0, 5.5)
    assert len(chunks[0].audio) == int(SR * 5.5)


def test_silence_before_min_does_not_cut():
    chunker = Chunker(min_s=5.0, max_s=15.0, silence_s=0.5)
    frames = [loud()] * 4 + [quiet()] + [loud()] * 4  # quiet at 2 s, total 4.5 s
    assert push_all(chunker, frames) == []


def test_hard_cut_at_max():
    chunker = Chunker(min_s=5.0, max_s=15.0, silence_s=0.5)
    chunks = push_all(chunker, [loud()] * 31)
    assert len(chunks) == 1
    assert (chunks[0].t0, chunks[0].t1) == (0.0, 15.0)
    assert chunker.buffered_s == 0.5


def test_all_silent_chunk_is_dropped():
    chunker = Chunker(min_s=5.0, max_s=15.0, silence_s=0.5)
    chunks = push_all(chunker, [quiet()] * 30)
    assert chunks == []
    assert chunker.buffered_s == 0.0


def test_flush_returns_the_tail():
    chunker = Chunker(min_s=5.0, max_s=15.0, silence_s=0.5)
    push_all(chunker, [loud()] * 3)
    tail = chunker.flush()
    assert tail is not None and (tail.t0, tail.t1) == (0.0, 1.5)
    assert chunker.flush() is None


def test_next_chunk_starts_where_the_last_ended():
    chunker = Chunker(min_s=5.0, max_s=15.0, silence_s=0.5)
    chunks = push_all(chunker, ([loud()] * 10 + [quiet()]) * 2)
    assert [(c.t0, c.t1) for c in chunks] == [(0.0, 5.5), (5.5, 11.0)]
