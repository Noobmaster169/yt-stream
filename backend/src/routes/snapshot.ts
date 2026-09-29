import type { Session, Snapshot } from "../contracts";
import type { Queryable } from "../db";
import type { Hub } from "../realtime/hub";
import * as calls from "../repositories/calls";
import * as claims from "../repositories/claims";
import * as segments from "../repositories/segments";
import * as speakers from "../repositories/speakers";

const SNAPSHOT_SEGMENTS = 200;
const SNAPSHOT_CLAIMS = 50;
// Enough for the feed's head to show the last outcome after a reload, not a history.
const SNAPSHOT_CALLS = 10;

/** What a page needs to render before the first live event, stamped with the seq it is current to. */
export async function buildSnapshot(db: Queryable, hub: Hub, session: Session): Promise<Snapshot> {
  const seq = hub.lastSeq(session.id);
  const latestHealth = hub.latest(session.id, "health");
  // The row was read before the caller subscribed; a session event since then is newer and would not be replayed.
  const latestSession = hub.latest(session.id, "session");
  const costUsd = await calls.totalCost(db, session.id);
  return {
    session: latestSession?.type === "session" ? latestSession.data : session,
    segments: await segments.latest(db, session.id, SNAPSHOT_SEGMENTS),
    health: latestHealth?.type === "health" ? latestHealth.data : null,
    speakers: await speakers.list(db, session.id),
    claims: await claims.latest(db, session.id, SNAPSHOT_CLAIMS),
    // Cost is read before the calls: a call landing between the two reads is then in `calls`, whose known-id check
    // stops its live event adding the cost again. The other order would count it twice.
    cost_usd: costUsd,
    calls: await calls.latest(db, session.id, SNAPSHOT_CALLS),
    seq,
  };
}
