"use client";

import type { Snapshot } from "@/lib/api/schemas";

import { SpeakersPanel } from "./speakers-panel";
import { StatusBar } from "./status-bar";
import { Transcript } from "./transcript";
import { useSessionStream } from "./use-session-stream";
import { VideoEmbed } from "./video-embed";

export function SessionView({ snapshot, error }: { snapshot: Snapshot; error?: string }) {
  const state = useSessionStream(snapshot);
  return (
    <main className="grid h-screen grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] gap-px bg-line">
      <div className="grid grid-cols-1 gap-px lg:grid-cols-[minmax(0,3fr)_minmax(16rem,2fr)]">
        <section className="bg-bg p-3">
          <VideoEmbed videoId={state.session.video_id} />
        </section>
        {/* Capped to the video's 40vh plus its padding, so a long roster scrolls instead of pushing the transcript down. */}
        <div className="max-h-[25vh] overflow-y-auto bg-bg lg:max-h-[calc(40vh+1.5rem)]">
          <SpeakersPanel state={state} />
        </div>
      </div>
      <section className="min-h-0 bg-bg">
        <Transcript state={state} />
      </section>
      <div>
        {error && <p className="truncate bg-panel px-4 py-1 text-bad">{error}</p>}
        <StatusBar state={state} />
      </div>
    </main>
  );
}
