"use client";

import type { Snapshot } from "@/lib/api/schemas";

import { StatusBar } from "./status-bar";
import { Transcript } from "./transcript";
import { useSessionStream } from "./use-session-stream";
import { VideoEmbed } from "./video-embed";

export function SessionView({ snapshot, error }: { snapshot: Snapshot; error?: string }) {
  const state = useSessionStream(snapshot);
  return (
    <main className="grid h-screen grid-rows-[auto_1fr_auto] gap-px bg-line">
      <section className="bg-bg p-3">
        <VideoEmbed videoId={state.session.video_id} />
      </section>
      <section className="min-h-0 bg-bg">
        <Transcript segments={state.segments} startedAt={state.session.started_at} />
      </section>
      <div>
        {error && <p className="truncate bg-panel px-4 py-1 text-bad">{error}</p>}
        <StatusBar state={state} />
      </div>
    </main>
  );
}
