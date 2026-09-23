import type { Health, LiveEvent, Segment, Session, Snapshot } from "./api/schemas";

export type Connection = "connecting" | "open" | "closed";

export interface SessionState {
  session: Session;
  segments: Segment[];
  health: Health | null;
  seq: number;
  connection: Connection;
}

export function initialState(snapshot: Snapshot): SessionState {
  return { session: snapshot.session, segments: snapshot.segments, health: snapshot.health, seq: snapshot.seq, connection: "connecting" };
}

function upsert(segments: Segment[], segment: Segment): Segment[] {
  const without = segments.filter((s) => s.id !== segment.id);
  const at = without.findIndex((s) => s.t0 > segment.t0);
  if (at === -1) return [...without, segment];
  return [...without.slice(0, at), segment, ...without.slice(at)];
}

export function applyEvent(state: SessionState, event: LiveEvent): SessionState {
  const seq = Math.max(state.seq, event.seq);
  switch (event.type) {
    case "snapshot":
      return { ...initialState(event.data), seq: Math.max(seq, event.data.seq), connection: state.connection };
    case "segment":
      return { ...state, seq, segments: upsert(state.segments, event.data) };
    case "health":
      return { ...state, seq, health: event.data };
    case "session":
      return { ...state, seq, session: event.data };
  }
}

export function setConnection(state: SessionState, connection: Connection): SessionState {
  return { ...state, connection };
}
