import { z } from "zod";

/** Mirrored by hand from backend/src/contracts.ts. Change both or neither. */
export const Word = z.object({ w: z.string(), t0: z.number(), t1: z.number(), p: z.number(), speaker_id: z.string().nullable() });
export type Word = z.infer<typeof Word>;

export const SessionStatus = z.enum(["starting", "live", "degraded", "stopped"]);
export type SessionStatus = z.infer<typeof SessionStatus>;

export const Session = z.object({
  id: z.string(),
  source_url: z.string().nullable(),
  source_file: z.string().nullable(),
  video_id: z.string().nullable(),
  status: SessionStatus,
  started_at: z.string().nullable(),
  stopped_at: z.string().nullable(),
  config: z.record(z.string(), z.unknown()),
  models: z.record(z.string(), z.string()),
  error: z.string().nullable(),
  created_at: z.string(),
});
export type Session = z.infer<typeof Session>;

export const Segment = z.object({ id: z.number(), session_id: z.string(), t0: z.number(), t1: z.number(), text: z.string(), words: z.array(Word) });
export type Segment = z.infer<typeof Segment>;

export const Health = z.object({ t: z.number(), lag_s: z.number(), gpu_ms_asr: z.number(), buffer_s: z.number(), received_at: z.string() });
export type Health = z.infer<typeof Health>;

export const Snapshot = z.object({ session: Session, segments: z.array(Segment), health: Health.nullable(), seq: z.number() });
export type Snapshot = z.infer<typeof Snapshot>;

export const LiveEvent = z.discriminatedUnion("type", [
  z.object({ seq: z.number(), type: z.literal("snapshot"), data: Snapshot }),
  z.object({ seq: z.number(), type: z.literal("segment"), data: Segment }),
  z.object({ seq: z.number(), type: z.literal("health"), data: Health }),
  z.object({ seq: z.number(), type: z.literal("session"), data: Session }),
]);
export type LiveEvent = z.infer<typeof LiveEvent>;
