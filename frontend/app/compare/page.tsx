import Link from "next/link";

import { CompareView } from "@/components/compare/compare-view";
import { Nav } from "@/components/nav";
import { getSnapshot } from "@/lib/api-client";
import { videoTitles } from "@/lib/video-title";

export const dynamic = "force-dynamic";

export default async function ComparePage({ searchParams }: PageProps<"/compare">) {
  const { a, b } = await searchParams;
  const [left, right] = typeof a === "string" && typeof b === "string" ? await Promise.all([getSnapshot(a), getSnapshot(b)]) : [null, null];
  if (!left || !right) {
    return (
      <>
        <Nav current="sessions" />
        <main className="mx-auto max-w-3xl p-6 text-ink-dim">
          Pick two sessions to compare. <Link href="/" className="text-accent">Sessions</Link>
        </main>
      </>
    );
  }
  const titles = await videoTitles([left.session.video_id, right.session.video_id]);
  const titleOf = (s: typeof left.session) => titles[s.video_id ?? ""]?.title ?? s.video_id ?? s.source_file ?? s.id;
  return (
    <>
      <Nav current="sessions" />
      <CompareView a={left} b={right} titles={{ a: titleOf(left.session), b: titleOf(right.session) }} />
    </>
  );
}
