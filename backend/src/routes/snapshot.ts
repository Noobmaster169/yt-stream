import type { Session, Snapshot } from "../contracts";
import type { Queryable } from "../db";
import type { Hub } from "../realtime/hub";
import * as segments from "../repositories/segments";

const SNAPSHOT_SEGMENTS = 200;

/** What a page needs to render before the first live event, stamped with the seq it is current to. */
export async function buildSnapshot(db: Queryable, hub: Hub, session: Session): Promise<Snapshot> {
  const seq = hub.lastSeq(session.id);
  const latestHealth = hub.latest(session.id, "health");
  return {
    session,
    segments: await segments.latest(db, session.id, SNAPSHOT_SEGMENTS),
    health: latestHealth?.type === "health" ? latestHealth.data : null,
    seq,
  };
}
