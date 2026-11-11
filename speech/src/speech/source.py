"""Where audio comes from: a YouTube URL (a recording or a live stream), or a file. Both yield s16le frames."""

import math
import subprocess
import time
from dataclasses import dataclass
from typing import BinaryIO, Callable, Iterator, Protocol

from speech.clock import FRAME_SAMPLES, SAMPLE_RATE

FRAME_BYTES = FRAME_SAMPLES * 2
FRAME_S = FRAME_SAMPLES / SAMPLE_RATE


class SourceError(Exception):
    pass


class Source(Protocol):
    # Stream time of the first frame; set by the source before it yields that frame.
    first_t: float
    # Unix seconds at which the broadcast began; None unless the source is live.
    broadcast_start: float | None

    def frames(self) -> Iterator[bytes]: ...
    def stop(self) -> None: ...
    def describe(self) -> dict[str, str]: ...


def read_frames(stream: BinaryIO) -> Iterator[bytes]:
    buffer = b""
    while True:
        data = stream.read(FRAME_BYTES - len(buffer))
        if not data:
            return
        buffer += data
        if len(buffer) == FRAME_BYTES:
            yield buffer
            buffer = b""


# --remote-components: yt-dlp's JS-challenge solver; without it YouTube hides some formats.
YTDLP = ["yt-dlp", "--no-playlist", "--no-warnings", "--remote-components", "ejs:github", "-f", "bestaudio/best"]
PCM_OUT = ["-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-acodec", "pcm_s16le", "-f", "s16le", "-"]
FFMPEG = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin"]


@dataclass(frozen=True)
class Probe:
    """What YouTube says the URL is right now."""

    live: bool
    # Seconds, for a recording; None for a live stream, whose length is not known yet.
    duration_s: float | None
    # The audio the resolver picked: a media file for a recording, the manifest at its live edge for a live stream.
    media_url: str
    # Unix seconds at which a live broadcast began, when YouTube says; None if unknown.
    started_at: float | None = None


def floor_to_frame(seconds: float) -> float:
    return math.floor(seconds / FRAME_S) * FRAME_S


def probe_youtube(url: str) -> Probe:
    try:
        result = subprocess.run(
            [*YTDLP, "--print", "%(live_status)s\t%(duration)s\t%(url)s\t%(release_timestamp)s", url],
            capture_output=True,
            text=True,
            timeout=90,
        )
    except subprocess.TimeoutExpired as exc:
        raise SourceError("yt-dlp timed out resolving the stream") from exc
    if result.returncode != 0:
        raise SourceError(f"yt-dlp failed: {result.stderr.strip()[-500:]}")
    lines = [line for line in result.stdout.splitlines() if line.strip()]
    parts = lines[0].split("\t") if lines else []
    if len(parts) != 4 or not parts[2].startswith("http"):
        raise SourceError("yt-dlp resolved no stream URL")
    status, duration, media_url, released = parts
    try:
        duration_s = float(duration)
    except ValueError:
        duration_s = None
    try:
        started_at = float(released)
    except ValueError:
        started_at = None
    return Probe(live=status == "is_live", duration_s=duration_s, media_url=media_url, started_at=started_at)


def _seek(start_s: float) -> list[str]:
    return ["-ss", str(start_s)] if start_s > 0 else []


def ffmpeg_pcm_args(input_url: str, start_s: float = 0.0) -> list[str]:
    return [*FFMPEG, *_seek(start_s), "-i", input_url, *PCM_OUT]


def ffmpeg_pcm(input_url: str, start_s: float = 0.0) -> subprocess.Popen:
    return subprocess.Popen(ffmpeg_pcm_args(input_url, start_s), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)


class Pipeline:
    """yt-dlp feeding ffmpeg, behind the three things a source needs from a process."""

    def __init__(self, first: subprocess.Popen, last: subprocess.Popen) -> None:
        self._first = first
        self._last = last
        self.stdout = last.stdout

    def wait(self, timeout: float | None = None) -> int:
        # The decoder exits cleanly whenever its input ends, so a download that died shows only in the downloader's code.
        return self._last.wait(timeout=timeout) or self._first.wait(timeout=timeout)

    def kill(self) -> None:
        self._first.kill()
        self._last.kill()


def ytdlp_pipe(url: str, live: bool) -> Pipeline:
    """
    The whole of a YouTube video, from its first second, as yt-dlp downloads it and ffmpeg decodes it.

    yt-dlp fetches in ranges, which YouTube serves at full speed: a 22 minute recording arrives in seconds, where
    ffmpeg reading the media URL itself is throttled to about playback speed. For a live stream, --live-from-start
    downloads everything broadcast so far as fast as it can and then keeps up with the stream, which is how a stage
    that has been live for two hours is transcribed from the start and then followed in real time.
    """
    from_start = ["--live-from-start"] if live else []
    downloader = subprocess.Popen([*YTDLP, *from_start, "-o", "-", url], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    decoder = subprocess.Popen([*FFMPEG, "-i", "pipe:0", *PCM_OUT], stdin=downloader.stdout, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    # The decoder holds the pipe now; closing our copy lets the downloader see a broken pipe if the decoder dies.
    downloader.stdout.close()
    return Pipeline(downloader, decoder)


def ffmpeg_raw_pcm_args(path: str, start_s: float = 0.0) -> list[str]:
    return [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
        *_seek(start_s),
        "-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", "1",
        "-i", path, "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-acodec", "pcm_s16le", "-f", "s16le", "-",
    ]


def ffmpeg_raw_pcm(path: str, start_s: float = 0.0) -> subprocess.Popen:
    """A recording this service wrote: headerless PCM that ffmpeg cannot probe, so its format is given."""
    return subprocess.Popen(ffmpeg_raw_pcm_args(path, start_s), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)


def _end(proc) -> None:
    try:
        proc.kill()
    finally:
        proc.wait(timeout=5)


def _exit_code(proc) -> int:
    """How a process that reached the end of its output finished. One that will not exit is killed and counts as failed."""
    try:
        return proc.wait(timeout=15)
    except subprocess.TimeoutExpired:
        _end(proc)
        return -1


# A recording is over when it has delivered its length, give or take the container's rounding.
END_SLACK_S = 5.0
# Reads from the start that must come back empty in a row before a live stream counts as having no rewind: one empty
# read is as likely a transient failure, and taking it for no rewind would turn a resume's catch-up into a gap.
NO_REWIND_AFTER = 3
# Pacing credit a stalled consumer may spend at once, in seconds of real time: after a stall the source bursts this
# much at most, then paces again, instead of pouring out everything the stall would have allowed.
PACE_CREDIT_S = 1.0


class YoutubeSource:
    """
    A YouTube URL, read from its first second to its latest, whatever it is.

    A recording is read once, as fast as the consumer takes it, and the source ends when the recording does. A live
    stream is read from the start of the broadcast at full speed until it has caught up, then in real time, and the
    source ends when the broadcast does. After a dropped connection the audio already delivered is read past and
    never delivered twice: the caller's clock is a count of the frames delivered.
    """

    def __init__(
        self,
        url: str,
        start_s: float = 0.0,
        max_speed: float | None = None,
        probe: Callable[[str], Probe] = probe_youtube,
        spawn: Callable[[str, bool], Pipeline] = ytdlp_pipe,
        spawn_edge: Callable[[str], subprocess.Popen] = ffmpeg_pcm,
        sleep: Callable[[float], None] = time.sleep,
        now: Callable[[], float] = time.time,
        max_failures: int = 5,
    ) -> None:
        self.url = url
        self._start_s = floor_to_frame(start_s)
        self._max_speed = max_speed
        self._now = now
        self._probe = probe
        self._spawn = spawn
        self._spawn_edge = spawn_edge
        self._sleep = sleep
        self._max_failures = max_failures
        self._stopped = False
        self.first_t = self._start_s
        self.broadcast_start: float | None = None

    def describe(self) -> dict[str, str]:
        return {"url": self.url}

    def stop(self) -> None:
        self._stopped = True

    def frames(self) -> Iterator[bytes]:
        # Frames of the stream already passed: the start offset counts, so a reconnect skips to the same place.
        delivered = round(self._start_s / FRAME_S)
        # Frames this source has yielded (not skipped), and when the first went out, for pacing.
        yielded = 0
        paced_from: float | None = None
        failures = 0
        was_live = False
        # Until a from-the-start read yields nothing (a stream with rewind turned off), a live stream is read from its start.
        from_start = True
        empty_starts = 0
        while not self._stopped:
            try:
                info = self._probe(self.url)
            except SourceError:
                # A transient yt-dlp failure must not end a live session; it counts like an empty connection.
                failures += 1
                if failures >= self._max_failures:
                    raise
                self._sleep(2.0)
                continue
            # The broadcast is over. What YouTube serves now is its recording, and reading that would say it all again.
            if was_live and not info.live:
                return
            was_live = info.live
            if info.live:
                self.broadcast_start = info.started_at
            elif info.duration_s is not None and self._start_s >= info.duration_s:
                return
            # Every read but one at the live edge begins at the top, so what was already delivered is read past, by count.
            at_edge = info.live and not from_start
            skip = 0 if at_edge else delivered
            proc = self._spawn_edge(info.media_url) if at_edge else self._spawn(self.url, info.live)
            got = 0
            seen = 0
            finished = False
            try:
                for frame in read_frames(proc.stdout):
                    seen += 1
                    if skip > 0:
                        skip -= 1
                        # Reading past an hour of delivered audio takes a while; a stop must not wait for it.
                        if self._stopped:
                            return
                        continue
                    got += 1
                    delivered += 1
                    if self._max_speed:
                        if paced_from is None:
                            paced_from = self._now()
                        wait = paced_from + yielded * FRAME_S / self._max_speed - self._now()
                        if wait < -PACE_CREDIT_S:
                            # Behind by more than the credit (a stall): move the origin so at most that much is left.
                            paced_from += -wait - PACE_CREDIT_S
                        elif wait > 0:
                            self._sleep(wait)
                    yielded += 1
                    yield frame
                    if self._stopped:
                        return
                finished = True
            finally:
                code = _exit_code(proc) if finished else _end(proc)
            if not info.live:
                short = info.duration_s is not None and delivered * FRAME_S < info.duration_s - END_SLACK_S
                # Read to its end, or read again and found nothing new: the recording is over. Anything else was cut off.
                if code == 0 and (not short or got == 0):
                    return
            elif from_start and yielded == 0:
                empty_starts = empty_starts + 1 if seen == 0 else 0
            switched = False
            if info.live and from_start and yielded == 0 and empty_starts >= NO_REWIND_AFTER:
                from_start = False
                switched = True
                # Rewind is off: the stream is joined at its edge, where its own clock says it has got to.
                if info.started_at is not None:
                    self.first_t = floor_to_frame(self._now() - info.started_at)
                    delivered = round(self.first_t / FRAME_S)
            # The empty reads that showed rewind is off are not failures of the edge read that follows.
            failures = 0 if got or switched else failures + 1
            if failures >= self._max_failures:
                raise SourceError(f"no audio from {self.url} after {failures} attempts")
            self._sleep(2.0)


class FileSource:
    """A recording, paced at `speed` times real time. 0 means as fast as possible."""

    def __init__(
        self,
        path: str,
        speed: float = 1.0,
        spawn: Callable[[str, float], subprocess.Popen] = ffmpeg_pcm,
        sleep: Callable[[float], None] = time.sleep,
        start_s: float = 0.0,
    ) -> None:
        self.path = path
        self.speed = speed
        self._spawn = spawn
        self._sleep = sleep
        self._stopped = False
        self._start_s = floor_to_frame(start_s)
        self.first_t = self._start_s
        self.broadcast_start: float | None = None

    def describe(self) -> dict[str, str]:
        return {"file": self.path}

    def stop(self) -> None:
        self._stopped = True

    def frames(self) -> Iterator[bytes]:
        proc = self._spawn(self.path, self._start_s)
        pause = FRAME_S / self.speed if self.speed > 0 else 0.0
        try:
            for frame in read_frames(proc.stdout):
                yield frame
                if self._stopped:
                    return
                if pause:
                    self._sleep(pause)
        finally:
            _end(proc)
