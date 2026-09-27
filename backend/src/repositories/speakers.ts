import { Speaker } from "../contracts";
import type { Queryable } from "../db";

interface Row {
  speaker_id: string;
  first_seen_t: number;
  last_seen_t: number;
  talk_s: number;
  merged_into: string | null;
}

const COLUMNS = "speaker_id, first_seen_t, last_seen_t, talk_s, merged_into";
const toSpeaker = (row: Row): Speaker => Speaker.parse(row);

export async function upsert(
  db: Queryable,
  sessionId: string,
  input: { speakerId: string; firstSeenT: number; lastSeenT: number; talkS?: number },
): Promise<Speaker> {
  const { rows } = await db.query<Row>(
    `insert into speakers (session_id, speaker_id, first_seen_t, last_seen_t, talk_s)
     values ($1, $2, $3, $4, coalesce($5::float8, 0))
     on conflict (session_id, speaker_id) do update set
       first_seen_t = least(speakers.first_seen_t, excluded.first_seen_t),
       last_seen_t = greatest(speakers.last_seen_t, excluded.last_seen_t),
       talk_s = coalesce($5::float8, speakers.talk_s)
     returning ${COLUMNS}`,
    [sessionId, input.speakerId, input.firstSeenT, input.lastSeenT, input.talkS ?? null],
  );
  return toSpeaker(rows[0]!);
}

export async function markMerged(db: Queryable, sessionId: string, speakerId: string, into: string): Promise<Speaker | null> {
  const { rows } = await db.query<Row>(
    `update speakers set merged_into = $3 where session_id = $1 and speaker_id = $2 returning ${COLUMNS}`,
    [sessionId, speakerId, into],
  );
  return rows[0] ? toSpeaker(rows[0]) : null;
}

export async function list(db: Queryable, sessionId: string): Promise<Speaker[]> {
  const { rows } = await db.query<Row>(`select ${COLUMNS} from speakers where session_id = $1 order by first_seen_t asc, speaker_id asc`, [sessionId]);
  return rows.map(toSpeaker);
}

export async function get(db: Queryable, sessionId: string, speakerId: string): Promise<Speaker | null> {
  const { rows } = await db.query<Row>(`select ${COLUMNS} from speakers where session_id = $1 and speaker_id = $2`, [sessionId, speakerId]);
  return rows[0] ? toSpeaker(rows[0]) : null;
}
