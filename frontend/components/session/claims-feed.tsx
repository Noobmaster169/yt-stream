"use client";

import type { Claim } from "@/lib/api/schemas";
import { claimTime, lastCallLine, polarityGlyph, type Tone } from "@/lib/claims";
import { type SessionState, speakerResolver } from "@/lib/session-state";
import { speakerColor } from "@/lib/speaker-color";

export type AuditTarget = { callId: number; claimId: number | null };

const TONE_CLASS: Record<Tone, string> = { live: "text-live", bad: "text-bad", dim: "text-ink-dim", faint: "text-ink-faint" };

/** Unverified and duplicate claims stay listed for the audit, but fade so the verified ones lead. */
export const STATUS_ROW: Record<Claim["status"], string> = { ok: "", unverified: "opacity-60", duplicate: "opacity-50" };

const FOCUS = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent";

/** Time, speaker, polarity, status and text on one line; shared with the audit drawer so both read alike. */
export function ClaimLine({ claim, speaker }: { claim: Claim; speaker: string | null }) {
  const { glyph, label, tone } = polarityGlyph(claim.polarity);
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <span className="w-14 shrink-0 text-ink-faint tabular-nums">{claimTime(claim)}</span>
      <span className="w-8 shrink-0" style={{ color: speakerColor(speaker) }}>
        {speaker ?? "--"}
      </span>
      <span className={`shrink-0 ${TONE_CLASS[tone]}`} title={label} aria-label={label}>
        {glyph}
      </span>
      {claim.status === "unverified" && <span className="shrink-0 text-warn">unverified</span>}
      {claim.status === "duplicate" && <span className="shrink-0 text-ink-faint">dup</span>}
      <span className="min-w-0 text-ink">{claim.claim}</span>
    </span>
  );
}

/** Every claim extracted so far, newest first; a row opens the call that produced it. */
export function ClaimsFeed({ state, onOpen }: { state: SessionState; onOpen: (target: AuditTarget) => void }) {
  const resolve = speakerResolver(state.speakers);
  const lastCall = state.calls.at(-1);
  const last = lastCallLine(lastCall);
  const claims = [...state.claims].reverse();

  return (
    <section aria-label="Claims">
      <div className="sticky top-0 z-10 border-b border-line bg-bg">
        <h2 className="px-3 py-1 text-ink-faint">{state.claims.length === 0 ? "claims" : `claims ${state.claims.length}`}</h2>
        {lastCall && last && (
          <button
            type="button"
            title={last.text}
            onClick={() => onOpen({ callId: lastCall.id, claimId: null })}
            className={`block w-full truncate px-3 pb-1 text-left text-xs hover:bg-panel-raised ${FOCUS} ${last.failed ? "text-bad" : "text-ink-faint"}`}
          >
            {last.text}
          </button>
        )}
      </div>
      {claims.length === 0 ? (
        <p className="px-3 py-2 text-ink-dim">No claims yet. The first extraction runs 30 s after the first words.</p>
      ) : (
        <ul className="divide-y divide-line">
          {claims.map((claim) => (
            <li key={claim.id} className={STATUS_ROW[claim.status]}>
              <button
                type="button"
                onClick={() => onOpen({ callId: claim.call_id, claimId: claim.id })}
                className={`flex min-h-10 w-full flex-col justify-center gap-0.5 px-3 py-1 text-left hover:bg-panel-raised ${FOCUS}`}
              >
                <ClaimLine claim={claim} speaker={resolve(claim.speaker_id)} />
                {/* Indented past time, speaker and glyph so the topics and quote sit under the claim text. */}
                <span className="flex min-w-0 items-baseline gap-1 pl-[7.5rem] text-xs">
                  {claim.topics.map((topic) => (
                    <span key={topic} className="shrink-0 rounded border border-line px-1 text-ink-dim">
                      {topic}
                    </span>
                  ))}
                  <span className="min-w-0 truncate text-ink-faint">&quot;{claim.quote}&quot;</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
