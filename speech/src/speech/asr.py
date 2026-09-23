"""One chunk of audio in, words with chunk-relative times out."""

from typing import Protocol

import numpy as np

from speech.events import AsrSegment, Word


class Transcriber(Protocol):
    name: str

    def transcribe(self, audio: np.ndarray) -> list[Word]: ...


class WhisperTranscriber:
    """faster-whisper on CUDA. Imported lazily so tests never load torch."""

    def __init__(self, model: str = "large-v3", language: str = "en", device: str = "cuda", compute_type: str = "float16") -> None:
        # ctranslate2 loads cuBLAS lazily at the first computation and cannot find the
        # pip-installed nvidia libraries on its own; importing torch first puts them in
        # the process. Without torch, set LD_LIBRARY_PATH to nvidia/cublas/lib instead.
        try:
            import torch  # noqa: F401
        except ImportError:
            pass
        from faster_whisper import WhisperModel

        self.name = model
        self.language = language
        self._model = WhisperModel(model, device=device, compute_type=compute_type)

    def transcribe(self, audio: np.ndarray) -> list[Word]:
        # Each chunk is decoded on its own: conditioning on earlier text is Whisper's main
        # way into repetition loops, and chunks already break at silence.
        segments, _ = self._model.transcribe(
            audio,
            language=self.language,
            beam_size=5,
            word_timestamps=True,
            condition_on_previous_text=False,
            vad_filter=True,
        )
        words: list[Word] = []
        for segment in segments:
            for word in segment.words or []:
                text = word.word.strip()
                if text:
                    words.append(Word(w=text, t0=float(word.start), t1=float(word.end), p=float(word.probability)))
        return words


class FakeTranscriber:
    name = "fake"

    def __init__(self, script: list[list[Word]]) -> None:
        self._script = list(script)

    def transcribe(self, audio: np.ndarray) -> list[Word]:
        return self._script.pop(0) if self._script else []


def to_segment(words: list[Word], offset: float) -> AsrSegment | None:
    if not words:
        return None
    shifted = [Word(w=w.w, t0=round(offset + w.t0, 3), t1=round(offset + w.t1, 3), p=w.p) for w in words]
    return AsrSegment(t0=shifted[0].t0, t1=shifted[-1].t1, text=" ".join(w.w for w in shifted), words=shifted)
