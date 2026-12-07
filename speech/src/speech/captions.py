"""Read the text in the caption region and pass a frame on only when that text changed."""

import io
import re
from typing import Protocol

import numpy as np
from PIL import Image

from speech.events import Region

MIN_SCORE = 0.6
_TOKEN = re.compile(r"[A-Z0-9]{2,}")


def tokens(text: str) -> frozenset[str]:
    return frozenset(_TOKEN.findall(text.upper()))


def changed(a: frozenset[str] | None, b: frozenset[str], threshold: float) -> bool:
    """True for the first frame, or when the token sets overlap (Jaccard) less than the threshold."""
    if a is None:
        return True
    union = a | b
    if not union:
        return False
    return len(a & b) / len(union) < threshold


class TextReader(Protocol):
    def read(self, rgb: np.ndarray) -> str: ...


class RapidReader:
    """RapidOCR on the CPU; lines below MIN_SCORE are dropped and the rest joined by a space."""

    def __init__(self) -> None:
        from rapidocr_onnxruntime import RapidOCR  # heavy; only loaded when captions run

        self._ocr = RapidOCR()

    def read(self, rgb: np.ndarray) -> str:
        result, _ = self._ocr(rgb)
        return " ".join(text for _, text, score in result or [] if float(score) >= MIN_SCORE)


def mask(rgb: np.ndarray, region: Region, masks: list[Region]) -> np.ndarray:
    """A copy of the region's crop with each mask, given in whole-frame fractions, filled black."""
    out = rgb.copy()
    h, w = out.shape[:2]
    rw, rh = region.x1 - region.x0, region.y1 - region.y0
    for m in masks:
        x0 = max(0, round((m.x0 - region.x0) / rw * w))
        x1 = min(w, round((m.x1 - region.x0) / rw * w))
        y0 = max(0, round((m.y0 - region.y0) / rh * h))
        y1 = min(h, round((m.y1 - region.y0) / rh * h))
        if x0 < x1 and y0 < y1:
            out[y0:y1, x0:x1] = 0
    return out


def encode_jpeg(rgb: np.ndarray, quality: int = 80) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(rgb).save(buf, format="JPEG", quality=quality)
    return buf.getvalue()


class CaptionGate:
    """Remembers the tokens it last sent and lets a frame through only when they changed."""

    def __init__(self, reader: TextReader, change: float) -> None:
        self.reader = reader
        self.change = change
        self._last: frozenset[str] | None = None

    def offer(self, t: float, rgb: np.ndarray) -> tuple[float, str, bytes] | None:
        text = self.reader.read(rgb)
        toks = tokens(text)
        if not changed(self._last, toks, self.change):
            return None
        self._last = toks
        return t, text, encode_jpeg(rgb)
