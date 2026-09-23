"use client";

import { useEffect, useRef, useState } from "react";

import type { Segment } from "@/lib/api/schemas";
import { formatT, wallTime } from "@/lib/format";

/** Follows the newest line until the person scrolls up; a button brings them back. */
export function Transcript({ segments, startedAt }: { segments: Segment[]; startedAt: string | null }) {
  const box = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);

  useEffect(() => {
    if (following && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [segments, following]);

  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
  };

  return (
    <div className="relative h-full">
      <div ref={box} onScroll={onScroll} className="h-full overflow-y-auto px-4 py-2">
        {segments.length === 0 && <p className="text-ink-dim">Waiting for the first words...</p>}
        {segments.map((s) => (
          <p key={s.id} className="flex gap-3 py-0.5 leading-6">
            <span className="w-14 shrink-0 text-ink-faint">{formatT(s.t0)}</span>
            <span className="w-20 shrink-0 text-ink-faint">{wallTime(startedAt, s.t0) ?? ""}</span>
            <span className="text-ink">{s.text}</span>
          </p>
        ))}
      </div>
      {!following && (
        <button
          type="button"
          onClick={() => setFollowing(true)}
          className="absolute bottom-3 right-4 rounded bg-accent px-3 py-1 text-bg"
        >
          Jump to live
        </button>
      )}
    </div>
  );
}
