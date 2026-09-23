"""Cuts the audio stream into chunks Whisper can take: at silence once long enough, by force at the maximum."""

from dataclasses import dataclass
from math import ceil
from typing import Callable

import numpy as np

from speech.clock import SAMPLE_RATE


def rms_silent(frame: np.ndarray, threshold: float = 0.01) -> bool:
    return float(np.sqrt(np.mean(np.square(frame)))) < threshold


@dataclass
class Chunk:
    audio: np.ndarray
    t0: float
    t1: float


class Chunker:
    def __init__(
        self,
        min_s: float,
        max_s: float,
        silence_s: float,
        sample_rate: int = SAMPLE_RATE,
        is_silent: Callable[[np.ndarray], bool] = rms_silent,
    ) -> None:
        self.min_s = min_s
        self.max_s = max_s
        self.silence_s = silence_s
        self.sample_rate = sample_rate
        self.is_silent = is_silent
        self._frames: list[np.ndarray] = []
        self._silent: list[bool] = []
        self._t0: float | None = None

    @property
    def buffered_s(self) -> float:
        return sum(len(f) for f in self._frames) / self.sample_rate

    def push(self, frame: np.ndarray, t0: float) -> Chunk | None:
        if self._t0 is None:
            self._t0 = t0
        self._frames.append(frame)
        self._silent.append(self.is_silent(frame))
        duration = self.buffered_s
        if duration >= self.max_s:
            return self._emit()
        frame_s = len(frame) / self.sample_rate
        trailing = ceil(self.silence_s / frame_s)
        if duration >= self.min_s and len(self._silent) >= trailing and all(self._silent[-trailing:]):
            return self._emit()
        return None

    def flush(self) -> Chunk | None:
        if not self._frames:
            return None
        return self._emit()

    def _emit(self) -> Chunk | None:
        assert self._t0 is not None
        audio = np.concatenate(self._frames)
        t0 = self._t0
        t1 = t0 + len(audio) / self.sample_rate
        all_silent = all(self._silent)
        self._frames, self._silent, self._t0 = [], [], None
        # Whisper given pure silence invents text; there is nothing here to transcribe.
        if all_silent:
            return None
        return Chunk(audio=audio, t0=t0, t1=t1)
