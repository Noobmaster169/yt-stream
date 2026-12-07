import io

import pytest

from speech.clock import FRAME_SAMPLES
from speech.events import Region
from speech.source import FRAME_BYTES, FRAME_S, FileSource, Probe, SourceError, VideoSpec, YoutubeSource, read_frames


class FakeProc:
    def __init__(self, data: bytes, code: int = 0, pictures: int | None = None) -> None:
        self.stdout = io.BytesIO(data)
        # A read with video: `pictures` frames of the tiny SPEC below on the second output.
        self.video = None if pictures is None else io.BytesIO(bytes(SPEC.width * SPEC.height * 3 * pictures))
        self.killed = False
        self.code = code

    def end_video(self):
        pass

    def wait(self, timeout=None):
        return self.code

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


FRAME = b"\x00" * FRAME_BYTES
RECORDING = Probe(live=False, duration_s=None, media_url="media")
LIVE = Probe(live=True, duration_s=None, media_url="edge")


SPEC = VideoSpec(every_s=1.0, region=Region(), width=2, height=2)


def youtube(probes, video=None, on_picture=None, **spawns):
    """A source whose probe answers from a list (the last answer repeats) and records what it was asked to open."""
    opened: list[tuple] = []
    answers = list(probes)

    def probe(url: str) -> Probe:
        answer = answers.pop(0) if len(answers) > 1 else answers[0]
        if isinstance(answer, Exception):
            raise answer
        return answer

    def opener(kind):
        def spawn(*args):
            opened.append((kind, *args))
            return spawns[kind].pop(0)

        return spawn

    def spawn(url: str, live: bool, video=None):
        return opener("live" if live else "recording")(url, *([video] if video is not None else []))

    source = YoutubeSource(
        "https://yt/v", probe=probe, spawn=spawn, spawn_edge=opener("edge"), sleep=lambda s: None, max_failures=3,
        video=video, on_picture=on_picture,
    )
    return source, opened


def test_a_recording_is_read_once_and_the_source_ends_with_it():
    source, opened = youtube([RECORDING], recording=[FakeProc(FRAME * 3)])
    assert len(list(source.frames())) == 3
    # Read from the top, and never opened a second time: a recording that is over is not read again.
    assert opened == [("recording", "https://yt/v")]


def test_a_recording_cut_off_midway_is_read_again_past_what_was_delivered():
    # A download that failed, and one that ended cleanly well short of the known length, are both a cut, not the end.
    marked = b"\x01" * FRAME_BYTES
    source, opened = youtube(
        [Probe(live=False, duration_s=5 * FRAME_S + 60, media_url="media")],
        recording=[FakeProc(FRAME * 2, code=1), FakeProc(FRAME * 2 + marked), FakeProc(FRAME * 3 + marked * 2), FakeProc(FRAME * 5)],
    )
    frames = list(source.frames())
    # Each read starts at the top; only what is new comes out, and a read with nothing new is the end.
    assert frames == [FRAME, FRAME, marked, marked, marked]
    assert len(opened) == 4


def test_a_live_stream_is_read_from_its_start_and_ends_when_the_broadcast_does():
    # The second answer is what YouTube says once the stream is over: its recording, which must not be read.
    source, opened = youtube([LIVE, RECORDING], live=[FakeProc(FRAME * 4)])
    assert len(list(source.frames())) == 4
    assert opened == [("live", "https://yt/v")]


def test_a_live_stream_that_drops_reconnects_from_the_start_and_skips_what_it_already_delivered():
    first = FRAME * 2
    again = FRAME * 2 + b"\x01" * FRAME_BYTES * 2
    source, opened = youtube([LIVE, LIVE, RECORDING], live=[FakeProc(first), FakeProc(again)])
    frames = list(source.frames())
    assert len(frames) == 4
    # The two frames already delivered are read past; only the new ones come out.
    assert frames[2:] == [b"\x01" * FRAME_BYTES] * 2
    assert [kind for kind, *_ in opened] == ["live", "live"]


def test_a_live_stream_with_no_rewind_falls_back_to_its_live_edge():
    source, opened = youtube([LIVE, LIVE, RECORDING], live=[FakeProc(b"")], edge=[FakeProc(FRAME * 2)])
    assert len(list(source.frames())) == 2
    assert opened == [("live", "https://yt/v"), ("edge", "edge")]


def test_youtube_source_stops_when_told_and_names_its_url():
    source, _ = youtube([LIVE], live=[FakeProc(FRAME * 10)])
    frames = []
    for frame in source.frames():
        frames.append(frame)
        if len(frames) == 3:
            source.stop()
    assert len(frames) == 3
    assert source.describe() == {"url": "https://yt/v"}
    assert FileSource("f.wav").describe() == {"file": "f.wav"}


def test_youtube_source_retries_a_failed_probe_and_gives_up_after_consecutive_failures():
    source, _ = youtube([SourceError("yt-dlp failed"), RECORDING], recording=[FakeProc(FRAME * 2)])
    assert len(list(source.frames())) == 2
    failing, _ = youtube([SourceError("yt-dlp failed")])
    with pytest.raises(SourceError):
        list(failing.frames())
    silent, _ = youtube([LIVE], live=[FakeProc(b"")], edge=[FakeProc(b""), FakeProc(b""), FakeProc(b"")])
    with pytest.raises(SourceError):
        list(silent.frames())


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


def test_pictures_from_a_read_again_from_the_top_are_handed_on_once():
    seen: list[float] = []
    source, _ = youtube(
        [Probe(live=False, duration_s=5 * FRAME_S + 60, media_url="media")],
        video=SPEC,
        on_picture=lambda t, rgb: seen.append(t),
        recording=[FakeProc(FRAME * 2, code=1, pictures=3), FakeProc(FRAME * 3, pictures=5), FakeProc(FRAME * 3, pictures=5)],
    )
    list(source.frames())
    assert seen == [0.0, 1.0, 2.0, 3.0, 4.0]



class BrokenVideo:
    def read(self, n):
        raise OSError("video pipe broke")

    def close(self):
        pass


def test_a_video_read_that_breaks_leaves_the_audio_running():
    broken = FakeProc(FRAME * 4)
    broken.video = BrokenVideo()
    source, _ = youtube([RECORDING], video=SPEC, on_picture=lambda t, rgb: None, recording=[broken])
    assert len(list(source.frames())) == 4
