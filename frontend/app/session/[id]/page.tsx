import { notFound } from "next/navigation";

import { SessionView } from "@/components/session/session-view";
import { getSnapshot } from "@/lib/api-client";

export const dynamic = "force-dynamic";

export default async function SessionPage({ params, searchParams }: PageProps<"/session/[id]">) {
  const { id } = await params;
  const { error } = await searchParams;
  const snapshot = await getSnapshot(id);
  if (!snapshot) notFound();
  return <SessionView snapshot={snapshot} error={typeof error === "string" ? error : undefined} />;
}
