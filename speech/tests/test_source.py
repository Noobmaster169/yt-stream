import io

import pytest

from speech.clock import FRAME_SAMPLES
from speech.source import FRAME_BYTES, FileSource, HlsSource, SourceError, read_frames


class FakeProc:
    def __init__(self, data: bytes) -> None:
        self.stdout = io.BytesIO(data)
        self.killed = False

    def wait(self, timeout=None):
        return 0

    def kill(self):
        self.killed = True


def test_read_frames_yields_whole_frames_and_drops_the_tail():
    data = b"\x01\x00" * (FRAME_SAMPLES * 2 + 10)
    frames = list(read_frames(io.BytesIO(data)))
    assert len(frames) == 2
    assert all(len(f) == FRAME_BYTES for f in frames)


def test_file_source_paces_by_speed():
    sleeps: list[float] = []
    proc = FakeProc(b"\x00" * FRAME_BYTES * 3)
    source = FileSource("x.wav", speed=2.0, spawn=lambda path: proc, sleep=sleeps.append)
    assert len(list(source.frames())) == 3
    assert sleeps == pytest.approx([0.25, 0.25, 0.25])


def test_file_source_speed_zero_never_sleeps():
    sleeps: list[float] = []
    proc = FakeProc(b"\x00" * FRAME_BYTES * 2)
    source = FileSource("x.wav", speed=0, spawn=lambda path: proc, sleep=sleeps.append)
    list(source.frames())
    assert sleeps == []


def test_hls_source_reconnects_and_keeps_going():
    procs = [FakeProc(b"\x00" * FRAME_BYTES * 2), FakeProc(b"\x00" * FRAME_BYTES * 3)]
    resolved: list[str] = []
    sleeps: list[float] = []

    def resolve(url: str) -> str:
        resolved.append(url)
        return f"manifest-{len(resolved)}"

    source = HlsSource("https://yt/live", resolve=resolve, spawn=lambda m: procs.pop(0), sleep=sleeps.append)
    frames = []
    for frame in source.frames():
        frames.append(frame)
        if len(frames) == 5:
            source.stop()
    assert len(frames) == 5
    assert resolved == ["https://yt/live", "https://yt/live"]


def test_hls_source_gives_up_after_consecutive_empty_connections():
    source = HlsSource("u", resolve=lambda u: "m", spawn=lambda m: FakeProc(b""), sleep=lambda s: None, max_failures=3)
    with pytest.raises(SourceError):
        list(source.frames())


def test_hls_source_describe_names_the_url():
    assert HlsSource("u").describe() == {"url": "u"}
    assert FileSource("f.wav").describe() == {"file": "f.wav"}


def test_hls_source_retries_a_failed_resolve():
    calls: list[str] = []

    def resolve(url: str) -> str:
        calls.append(url)
        if len(calls) == 1:
            raise SourceError("yt-dlp failed")
        return "manifest"

    source = HlsSource("u", resolve=resolve, spawn=lambda m: FakeProc(b"\x00" * FRAME_BYTES * 2), sleep=lambda s: None)
    frames = []
    for frame in source.frames():
        frames.append(frame)
        if len(frames) == 2:
            source.stop()
    assert len(frames) == 2
    assert len(calls) == 2


def test_raw_pcm_spawn_names_the_input_format(monkeypatch):
    seen = {}

    def fake_popen(cmd, **kwargs):
        seen["cmd"] = cmd
        return FakeProc(b"")

    monkeypatch.setattr("speech.source.subprocess.Popen", fake_popen)
    from speech.source import ffmpeg_raw_pcm

    ffmpeg_raw_pcm("/data/s1/audio.raw")
    cmd = seen["cmd"]
    # The format flags must come before -i: they describe the input, which has no header to probe.
    assert cmd[cmd.index("-i") - 6 : cmd.index("-i")] == ["-f", "s16le", "-ar", "16000", "-ac", "1"]
    assert cmd[cmd.index("-i") + 1] == "/data/s1/audio.raw"
