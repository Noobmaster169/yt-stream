import { z } from "zod";

/**
 * Every shape that crosses a boundary: what speech sends, what the api answers,
 * what SSE carries. The frontend mirrors these by hand in lib/api/. snake_case
 * on the wire everywhere.
 */

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export const Word = z.object({
  w: z.string(),
  t0: z.number(),
  t1: z.number(),
  p: z.number(),
  speaker_id: z.string().nullable(),
});
export type Word = z.infer<typeof Word>;

export const SpeechWord = Word.omit({ speaker_id: true });
export type SpeechWord = z.infer<typeof SpeechWord>;
export const SessionConfig = z.record(z.string(), z.unknown());

export const Turn = z.object({ t0: z.number(), t1: z.number(), speaker_id: z.string() });
export type Turn = z.infer<typeof Turn>;

// One local pyannote speaker of a window and how it resolved against the registry.
export const Match = z.object({
  local: z.string(),
  speech_s: z.number(),
  speaker_id: z.string().nullable(),
  scores: z.record(z.string(), z.number()),
  new: z.boolean(),
});
export type Match = z.infer<typeof Match>;

export const DiarWindow = z.object({ t0: z.number(), t1: z.number() });
export type DiarWindow = z.infer<typeof DiarWindow>;

export const SpeechEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session.started"),
    session_id: z.string(),
    started_at: z.string(),
    source: z.record(z.string(), z.string()),
    models: z.record(z.string(), z.string()),
    config: SessionConfig,
  }),
  z.object({ type: z.literal("asr.segment"), t0: z.number(), t1: z.number(), text: z.string(), words: z.array(SpeechWord) }),
  z.object({
    type: z.literal("health"),
    t: z.number(),
    lag_s: z.number(),
    gpu_ms_asr: z.number(),
    // A speech image from before diarization omits it.
    gpu_ms_diar: z.number().default(0),
    buffer_s: z.number(),
  }),
  z.object({ type: z.literal("diar.turns"), window: DiarWindow, turns: z.array(Turn), matches: z.array(Match), gpu_ms: z.number() }),
  z.object({ type: z.literal("speaker.new"), speaker_id: z.string(), first_seen_t: z.number() }),
  z.object({ type: z.literal("speaker.merged"), speaker_id: z.string(), into: z.string(), score: z.number() }),
  z.object({ type: z.literal("session.ended"), reason: z.enum(["stopped", "source_ended", "error"]), message: z.string().default("") }),
]);
export type SpeechEvent = z.infer<typeof SpeechEvent>;
export type DiarTurnsEvent = Extract<SpeechEvent, { type: "diar.turns" }>;
export type SpeakerNewEvent = Extract<SpeechEvent, { type: "speaker.new" }>;
export type SpeakerMergedEvent = Extract<SpeechEvent, { type: "speaker.merged" }>;

export const StartMessage = z.object({
  session_id: z.string(),
  url: z.string().optional(),
  file: z.string().optional(),
  speed: z.number().optional(),
  config: SessionConfig,
});
export type StartMessage = z.infer<typeof StartMessage>;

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
  config: SessionConfig,
  models: z.record(z.string(), z.string()),
  error: z.string().nullable(),
  created_at: z.string(),
});
export type Session = z.infer<typeof Session>;

export const Segment = z.object({
  id: z.number(),
  session_id: z.string(),
  t0: z.number(),
  t1: z.number(),
  text: z.string(),
  words: z.array(Word),
});
export type Segment = z.infer<typeof Segment>;

export const Health = z.object({
  t: z.number(),
  lag_s: z.number(),
  gpu_ms_asr: z.number(),
  gpu_ms_diar: z.number(),
  buffer_s: z.number(),
  received_at: z.string(),
});
export type Health = z.infer<typeof Health>;

export const Speaker = z.object({
  speaker_id: z.string(),
  first_seen_t: z.number(),
  last_seen_t: z.number(),
  talk_s: z.number(),
  merged_into: z.string().nullable(),
});
export type Speaker = z.infer<typeof Speaker>;

export const WindowRecord = z.object({ id: z.number(), t0: z.number(), t1: z.number(), gpu_ms: z.number(), matches: z.array(Match) });
export type WindowRecord = z.infer<typeof WindowRecord>;

export const SpeakerDetail = z.object({ speaker: Speaker, windows: z.array(WindowRecord) });
export type SpeakerDetail = z.infer<typeof SpeakerDetail>;

export const TurnsUpdate = z.object({ window: DiarWindow, turns: z.array(Turn) });
export type TurnsUpdate = z.infer<typeof TurnsUpdate>;

export const CreateSessionBody = z
  .object({
    url: z.url().optional(),
    file: z.string().min(1).optional(),
    speed: z.number().nonnegative().optional(),
    config: SessionConfig.optional(),
  })
  .refine((body) => (body.url === undefined) !== (body.file === undefined), { message: "exactly one of url or file" });
export type CreateSessionBody = z.infer<typeof CreateSessionBody>;

export const Snapshot = z.object({
  session: Session,
  segments: z.array(Segment),
  health: Health.nullable(),
  speakers: z.array(Speaker),
  seq: z.number(),
});
export type Snapshot = z.infer<typeof Snapshot>;

export const LiveEvent = z.discriminatedUnion("type", [
  z.object({ seq: z.number(), type: z.literal("snapshot"), data: Snapshot }),
  z.object({ seq: z.number(), type: z.literal("segment"), data: Segment }),
  z.object({ seq: z.number(), type: z.literal("health"), data: Health }),
  z.object({ seq: z.number(), type: z.literal("session"), data: Session }),
  z.object({ seq: z.number(), type: z.literal("segment.updated"), data: Segment }),
  z.object({ seq: z.number(), type: z.literal("turns"), data: TurnsUpdate }),
  z.object({ seq: z.number(), type: z.literal("speaker"), data: Speaker }),
]);
export type LiveEvent = z.infer<typeof LiveEvent>;
