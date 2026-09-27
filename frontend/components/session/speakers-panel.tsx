"use client";

import { useState } from "react";

import { formatT } from "@/lib/format";
import { activeSpeakers, type SessionState, speakersHeading } from "@/lib/session-state";
import { speakerColor } from "@/lib/speaker-color";

import { SpeakerDetailView } from "./speaker-detail";

/** Everyone the registry knows, in the order they first spoke. One row opens at a time to show its match scores. */
export function SpeakersPanel({ state }: { state: SessionState }) {
  const [open, setOpen] = useState<string | null>(null);
  const active = activeSpeakers(state);

  return (
    <section aria-label="Speakers">
      <h2 className="sticky top-0 z-10 border-b border-line bg-bg px-3 py-1 text-ink-faint">{speakersHeading(state.speakers)}</h2>
      {state.speakers.length === 0 ? (
        <p className="px-3 py-2 text-ink-dim">No speakers yet. The first window closes 10 s in.</p>
      ) : (
        <ul className="divide-y divide-line">
          {state.speakers.map((speaker) => {
            const id = speaker.speaker_id;
            const expanded = open === id;
            const isActive = active.has(id);
            return (
              <li key={id} className={speaker.merged_into ? "opacity-50" : undefined}>
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setOpen(expanded ? null : id)}
                  className={`flex min-h-10 w-full items-center gap-3 px-3 text-left tabular-nums hover:bg-panel-raised focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${expanded ? "bg-panel-raised" : ""}`}
                >
                  <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: speakerColor(id) }} />
                  <span className="w-8 shrink-0" style={{ color: speakerColor(id) }}>
                    {id}
                  </span>
                  <span className={isActive ? "text-live" : "text-ink-faint"} title={isActive ? "speaking in the last 10 s" : "quiet"}>
                    ●<span className="sr-only">{isActive ? " active" : " quiet"}</span>
                  </span>
                  {speaker.merged_into ? (
                    <span className="text-ink-dim">merged into {speaker.merged_into}</span>
                  ) : (
                    <span className="text-ink">{formatT(speaker.talk_s)}</span>
                  )}
                  <span className="ml-auto text-ink-faint">since {formatT(speaker.first_seen_t)}</span>
                  <span aria-hidden className="w-3 text-ink-faint">
                    {expanded ? "-" : "+"}
                  </span>
                </button>
                {expanded && (
                  <div className="bg-panel pb-1">
                    <SpeakerDetailView sessionId={state.session.id} speakerId={id} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
