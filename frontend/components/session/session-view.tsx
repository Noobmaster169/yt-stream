"use client";

import type { Snapshot } from "@/lib/api/schemas";

import { StatusBar } from "./status-bar";
import { Transcript } from "./transcript";
import { useSessionStream } from "./use-session-stream";
import { VideoEmbed } from "./video-embed";

export function SessionView({ snapshot }: { snapshot: Snapshot }) {
  const state = useSessionStream(snapshot);
  return (
    <main className="grid h-screen grid-rows-[auto_1fr_auto] gap-px bg-line">
      <section className="bg-bg p-3">
        <VideoEmbed videoId={state.session.video_id} />
      </section>
      <section className="min-h-0 bg-bg">
        <Transcript segments={state.segments} startedAt={state.session.started_at} />
      </section>
      <StatusBar state={state} />
    </main>
  );
}
