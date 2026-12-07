"""Every message that crosses the socket, in both directions. The backend mirrors these in zod."""

from typing import Annotated, Literal, Union

from pydantic import BaseModel, Field, TypeAdapter, model_validator


class Region(BaseModel):
    """A rectangle in fractions of the whole frame; the default is the lower-third band where name captions sit."""

    x0: float = 0.0
    y0: float = 0.55
    x1: float = 1.0
    y1: float = 0.875

    @model_validator(mode="after")
    def ordered(self) -> "Region":
        if not (0 <= self.x0 < self.x1 <= 1 and 0 <= self.y0 < self.y1 <= 1):
            raise ValueError("need 0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1")
        return self


class SessionConfig(BaseModel):
    chunk_min_s: float = 5.0
    chunk_max_s: float = 15.0
    silence_s: float = 0.5
    model: str = "large-v3"
    language: str = "en"
    # Diarization. Thresholds live here so a replay can change them without a deploy.
    diarize: bool = True
    diar_window_s: float = 60.0
    diar_step_s: float = 10.0
    match_threshold: float = 0.6
    merge_threshold: float = 0.75
    merge_every_s: float = 120.0
    min_speech_s: float = 1.5
    # Captions: frames of the caption region whose text changed, for naming speakers.
    captions: bool = True
    caption_every_s: float = Field(default=1.0, gt=0)
    caption_region: Region = Region()
    caption_masks: list[Region] = []
    caption_change: float = Field(default=0.5, ge=0, le=1)


class StartMessage(BaseModel):
    """The backend's first and only message: what to ingest and how."""

    # The id becomes a directory under the data root, so it must not be able to name a path.
    session_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    url: str | None = None
    file: str | None = None
    # A stored session to run again; its id becomes a path under the data root too, hence the same pattern.
    replay_of: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,64}$")
    speed: float = 1.0
    config: SessionConfig = SessionConfig()

    @model_validator(mode="after")
    def exactly_one_source(self) -> "StartMessage":
        if sum(x is not None for x in (self.url, self.file, self.replay_of)) != 1:
            raise ValueError("exactly one of url, file or replay_of")
        if self.replay_of == self.session_id:  # it would read the recording it is appending to
            raise ValueError("replay_of cannot be the session's own id")
        return self


class Word(BaseModel):
    w: str
    t0: float
    t1: float
    p: float


class SessionStarted(BaseModel):
    type: Literal["session.started"] = "session.started"
    session_id: str
    started_at: str
    source: dict[str, str]
    models: dict[str, str]
    config: SessionConfig


class AsrSegment(BaseModel):
    type: Literal["asr.segment"] = "asr.segment"
    t0: float
    t1: float
    text: str
    words: list[Word]


class Turn(BaseModel):
    t0: float
    t1: float
    speaker_id: str


class Match(BaseModel):
    """One local speaker of a window and how it was matched; speaker_id is None when it was skipped."""

    local: str
    speech_s: float
    speaker_id: str | None
    scores: dict[str, float]
    new: bool = False


class DiarWindow(BaseModel):
    t0: float
    t1: float


class DiarTurns(BaseModel):
    type: Literal["diar.turns"] = "diar.turns"
    window: DiarWindow
    turns: list[Turn]
    matches: list[Match]
    gpu_ms: float


class SpeakerNew(BaseModel):
    type: Literal["speaker.new"] = "speaker.new"
    speaker_id: str
    first_seen_t: float


class SpeakerMerged(BaseModel):
    """speaker_id is folded into `into` and never emitted again."""

    type: Literal["speaker.merged"] = "speaker.merged"
    speaker_id: str
    into: str
    score: float


class Health(BaseModel):
    type: Literal["health"] = "health"
    t: float
    lag_s: float
    gpu_ms_asr: float
    gpu_ms_diar: float = 0.0
    buffer_s: float


class CaptionFrame(BaseModel):
    """A crop of the caption region whose text changed; jpeg_b64 is the crop as base64 JPEG."""

    type: Literal["caption.frame"] = "caption.frame"
    t: float
    ocr_text: str
    jpeg_b64: str


class SessionEnded(BaseModel):
    type: Literal["session.ended"] = "session.ended"
    reason: Literal["stopped", "source_ended", "error"]
    message: str = ""


Event = Annotated[
    Union[SessionStarted, AsrSegment, DiarTurns, SpeakerNew, SpeakerMerged, Health, CaptionFrame, SessionEnded],
    Field(discriminator="type"),
]

_event_adapter: TypeAdapter[Event] = TypeAdapter(Event)


def parse_event(text: str) -> Event:
    return _event_adapter.validate_json(text)
