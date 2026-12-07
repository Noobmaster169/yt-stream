import numpy as np
import pytest
from pydantic import ValidationError

from speech.captions import CaptionGate, changed, mask, tokens
from speech.events import Region


def test_tokens_keeps_upper_case_runs_of_two_or_more():
    assert tokens("Arif Husain T.ROWE a") == {"ARIF", "HUSAIN", "ROWE"}


def test_changed():
    assert changed(None, frozenset(), 0.5) is True
    assert changed(frozenset(), frozenset(), 0.5) is False
    assert changed(frozenset({"A1", "B2"}), frozenset(), 0.5) is True
    assert changed(frozenset({"AB", "CD", "EF"}), frozenset({"AB", "CD", "EF", "GH"}), 0.5) is False


class FakeReader:
    def __init__(self, texts: list[str]) -> None:
        self.texts = iter(texts)

    def read(self, rgb: np.ndarray) -> str:
        return next(self.texts)


def test_gate_sends_only_when_the_text_changes():
    texts = ["", "", "TYLER KENDALL", "TYLER KENDALL", "TYLER KENDALL BREAKING", ""]
    gate = CaptionGate(FakeReader(texts), 0.5)
    rgb = np.zeros((8, 8, 3), dtype=np.uint8)
    sent = [i for i in range(len(texts)) if gate.offer(float(i), rgb) is not None]
    assert sent == [0, 2, 5]


def test_mask_blacks_the_masked_part_of_the_crop():
    region = Region()
    crop = np.full((10, 20, 3), 255, dtype=np.uint8)
    out = mask(crop, region, [Region(x0=0.5, y0=region.y0, x1=1.0, y1=region.y1)])
    assert (out[:, :10] == 255).all()
    assert (out[:, 10:] == 0).all()
    assert (crop == 255).all()  # a copy


def test_region_must_be_ordered():
    with pytest.raises(ValidationError):
        Region(x0=0.5, x1=0.4)
