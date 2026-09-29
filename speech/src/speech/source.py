"""Where audio comes from: a live HLS manifest resolved by yt-dlp, or a file. Both yield s16le frames."""

import subprocess
import time
from typing import BinaryIO, Callable, Iterator, Protocol

from speech.clock import FRAME_SAMPLES, SAMPLE_RATE

FRAME_BYTES = FRAME_SAMPLES * 2
FRAME_S = FRAME_SAMPLES / SAMPLE_RATE


class SourceError(Exception):
    pass


class Source(Protocol):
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


def resolve_hls(url: str) -> str:
    # --remote-components: yt-dlp's JS-challenge solver; without it YouTube hides some formats.
    try:
        result = subprocess.run(
            ["yt-dlp", "-g", "-f", "bestaudio/best", "--no-playlist", "--no-warnings", "--remote-components", "ejs:github", url],
            capture_output=True,
            text=True,
            timeout=60,
        )
    except subprocess.TimeoutExpired as exc:
        raise SourceError("yt-dlp timed out resolving the stream") from exc
    if result.returncode != 0:
        raise SourceError(f"yt-dlp failed: {result.stderr.strip()[-500:]}")
    lines = [line for line in result.stdout.splitlines() if line.strip()]
    if not lines:
        raise SourceError("yt-dlp resolved no stream URL")
    return lines[0]


def ffmpeg_pcm(input_url: str) -> subprocess.Popen:
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
        "-i", input_url, "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-acodec", "pcm_s16le", "-f", "s16le", "-",
    ]
    return subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)


def ffmpeg_raw_pcm(path: str) -> subprocess.Popen:
    """A recording this service wrote: headerless PCM that ffmpeg cannot probe, so its format is given."""
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
        "-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", "1",
        "-i", path, "-vn", "-ac", "1", "-ar", str(SAMPLE_RATE), "-acodec", "pcm_s16le", "-f", "s16le", "-",
    ]
    return subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)


def _end(proc) -> None:
    try:
        proc.kill()
    finally:
        proc.wait(timeout=5)


class HlsSource:
    """Reconnects on ffmpeg exit or manifest expiry; the caller's clock continues by sample count."""

    def __init__(
        self,
        url: str,
        resolve: Callable[[str], str] = resolve_hls,
        spawn: Callable[[str], subprocess.Popen] = ffmpeg_pcm,
        sleep: Callable[[float], None] = time.sleep,
        max_failures: int = 5,
    ) -> None:
        self.url = url
        self._resolve = resolve
        self._spawn = spawn
        self._sleep = sleep
        self._max_failures = max_failures
        self._stopped = False

    def describe(self) -> dict[str, str]:
        return {"url": self.url}

    def stop(self) -> None:
        self._stopped = True

    def frames(self) -> Iterator[bytes]:
        failures = 0
        while not self._stopped:
            try:
                manifest = self._resolve(self.url)
            except SourceError:
                # A transient yt-dlp failure must not end a live session; it counts like an empty connection.
                failures += 1
                if failures >= self._max_failures:
                    raise
                self._sleep(2.0)
                continue
            proc = self._spawn(manifest)
            got_any = False
            try:
                for frame in read_frames(proc.stdout):
                    got_any = True
                    yield frame
                    if self._stopped:
                        return
            finally:
                _end(proc)
            failures = 0 if got_any else failures + 1
            if failures >= self._max_failures:
                raise SourceError(f"no audio from {self.url} after {failures} attempts")
            self._sleep(2.0)


class FileSource:
    """A recording, paced at `speed` times real time. 0 means as fast as possible."""

    def __init__(
        self,
        path: str,
        speed: float = 1.0,
        spawn: Callable[[str], subprocess.Popen] = ffmpeg_pcm,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.path = path
        self.speed = speed
        self._spawn = spawn
        self._sleep = sleep
        self._stopped = False

    def describe(self) -> dict[str, str]:
        return {"file": self.path}

    def stop(self) -> None:
        self._stopped = True

    def frames(self) -> Iterator[bytes]:
        proc = self._spawn(self.path)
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
