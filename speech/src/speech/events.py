"""Every message that crosses the socket, in both directions. The backend mirrors these in zod."""

from typing import Annotated, Literal, Union

from pydantic import BaseModel, Field, TypeAdapter, model_validator


class SessionConfig(BaseModel):
    chunk_min_s: float = 5.0
    chunk_max_s: float = 15.0
    silence_s: float = 0.5
    model: str = "large-v3"
    language: str = "en"


class StartMessage(BaseModel):
    """The backend's first and only message: what to ingest and how."""

    # The id becomes a directory under the data root, so it must not be able to name a path.
    session_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    url: str | None = None
    file: str | None = None
    speed: float = 1.0
    config: SessionConfig = SessionConfig()

    @model_validator(mode="after")
    def exactly_one_source(self) -> "StartMessage":
        if (self.url is None) == (self.file is None):
            raise ValueError("exactly one of url or file")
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


class Health(BaseModel):
    type: Literal["health"] = "health"
    t: float
    lag_s: float
    gpu_ms_asr: float
    buffer_s: float


class SessionEnded(BaseModel):
    type: Literal["session.ended"] = "session.ended"
    reason: Literal["stopped", "source_ended", "error"]
    message: str = ""


Event = Annotated[Union[SessionStarted, AsrSegment, Health, SessionEnded], Field(discriminator="type")]

_event_adapter: TypeAdapter[Event] = TypeAdapter(Event)


def parse_event(text: str) -> Event:
    return _event_adapter.validate_json(text)
