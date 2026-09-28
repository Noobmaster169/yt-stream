"use client";

import { useState } from "react";

import type { Snapshot } from "@/lib/api/schemas";

import { AuditDrawer } from "./audit-drawer";
import { ClaimsFeed } from "./claims-feed";
import { SpeakersPanel } from "./speakers-panel";
import { StatusBar } from "./status-bar";
import { Transcript } from "./transcript";
import { useSessionStream } from "./use-session-stream";
import { VideoEmbed } from "./video-embed";

export function SessionView({ snapshot, error }: { snapshot: Snapshot; error?: string }) {
  const state = useSessionStream(snapshot);
  const [target, setTarget] = useState<{ callId: number; claimId: number | null } | null>(null);
  return (
    <main className="grid h-screen grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] gap-px bg-line">
      {/* The top band is the video's height: speakers scroll under it on the left, claims scroll beside it on the right. */}
      <div className="grid grid-cols-1 gap-px lg:h-[calc(40vh+1.5rem+14rem)] lg:grid-cols-[minmax(0,3fr)_minmax(20rem,2fr)]">
        <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] gap-px">
          <section className="bg-bg p-3">
            <VideoEmbed videoId={state.session.video_id} />
          </section>
          <div className="max-h-[25vh] min-h-0 overflow-y-auto bg-bg lg:max-h-none">
            <SpeakersPanel state={state} />
          </div>
        </div>
        <div className="max-h-[35vh] min-h-0 overflow-y-auto bg-bg lg:max-h-none">
          <ClaimsFeed state={state} onOpen={setTarget} />
        </div>
      </div>
      <section className="min-h-0 bg-bg">
        <Transcript state={state} />
      </section>
      <div>
        {error && <p className="truncate bg-panel px-4 py-1 text-bad">{error}</p>}
        <StatusBar state={state} />
      </div>
      <AuditDrawer target={target} speakers={state.speakers} onClose={() => setTarget(null)} />
    </main>
  );
}
