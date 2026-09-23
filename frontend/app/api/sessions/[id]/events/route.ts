import { streamEvents } from "@/lib/api-client";

/** The backend's stream handed straight to the browser, body unread. Last-Event-ID from a reconnect is forwarded as ?after. */
export const maxDuration = 300;

export async function GET(request: Request, ctx: RouteContext<"/api/sessions/[id]/events">) {
  const { id } = await ctx.params;
  const afterRaw = request.headers.get("last-event-id") ?? new URL(request.url).searchParams.get("after");
  const after = afterRaw !== null && Number.isFinite(Number(afterRaw)) ? Number(afterRaw) : null;
  const upstream = await streamEvents(id, after, request.signal);
  if (!upstream.ok || !upstream.body) {
    return Response.json({ error: `The event stream answered ${upstream.status}.` }, { status: upstream.status === 404 ? 404 : 502 });
  }
  return new Response(upstream.body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
