"use client";

import { useEffect, useRef, useState } from "react";

import { formatT, wallTime } from "@/lib/format";
import type { SessionState } from "@/lib/session-state";
import { speakerColor } from "@/lib/speaker-color";
import { toLines } from "@/lib/transcript-lines";

/** Follows the newest line until the person scrolls up; a button brings them back. */
export function Transcript({ state }: { state: SessionState }) {
  const box = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const { segments } = state;

  useEffect(() => {
    if (following && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [segments, following]);

  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
  };

  const lines = toLines(segments, state.speakers, state.revisions);
  return (
    <div className="relative h-full">
      <div ref={box} onScroll={onScroll} className="h-full overflow-y-auto px-4 py-2">
        {lines.length === 0 && <p className="text-ink-dim">Waiting for the first words...</p>}
        {lines.map((line) => (
          // The revision is in the key so a relabelled line remounts and its flash plays once; a snapshot resets it to 0.
          <p key={`${line.key}:${line.revision}`} className={`flex gap-3 py-0.5 leading-6 ${line.revision ? "relabel" : ""}`}>
            <span className="w-14 shrink-0 text-ink-faint tabular-nums">{formatT(line.t0)}</span>
            <span className="hidden w-20 shrink-0 text-ink-faint tabular-nums sm:inline">{wallTime(state.session.started_at, line.t0) ?? ""}</span>
            <span className="w-8 shrink-0" style={{ color: speakerColor(line.speakerId) }}>
              {line.speakerId ?? "--"}
            </span>
            <span className="min-w-0 text-ink">{line.text}</span>
          </p>
        ))}
      </div>
      {!following && (
        <button
          type="button"
          onClick={() => setFollowing(true)}
          className="absolute bottom-3 right-4 rounded bg-accent px-3 py-1 text-bg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
        >
          Jump to live
        </button>
      )}
    </div>
  );
}
