import { captionFrame } from "@/lib/api/sessions";

/** One caption crop, streamed through so the bearer secret stays server-side. A crop never changes once written. */
export async function GET(_request: Request, ctx: RouteContext<"/api/sessions/[id]/caption-frames/[frameId]">) {
  const { id, frameId } = await ctx.params;
  if (!/^\d+$/.test(frameId)) return Response.json({ error: "Frame not found." }, { status: 404 });
  let upstream: Response;
  try {
    upstream = await captionFrame(id, Number(frameId));
  } catch {
    return Response.json({ error: "The caption frame is unavailable." }, { status: 502 });
  }
  if (upstream.status === 404) return Response.json({ error: "Frame not found." }, { status: 404 });
  if (!upstream.ok || !upstream.body) return Response.json({ error: `The caption frame answered ${upstream.status}.` }, { status: 502 });
  return new Response(upstream.body, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=86400" } });
}
