import { stopSessionAction } from "@/app/actions/sessions";
import { formatT } from "@/lib/format";
import type { SessionState } from "@/lib/session-state";

const STATUS_COLOR: Record<SessionState["session"]["status"], string> = {
  starting: "text-warn",
  live: "text-live",
  degraded: "text-bad",
  stopped: "text-ink-dim",
};

export function StatusBar({ state }: { state: SessionState }) {
  const { session, health, connection } = state;
  const last = state.segments.at(-1);
  return (
    <footer className={`flex items-center gap-6 bg-panel px-4 py-2 ${session.status === "degraded" ? "border-t border-bad" : ""}`}>
      <span className={STATUS_COLOR[session.status]}>● {session.status}</span>
      {session.error && <span className="text-bad truncate">{session.error}</span>}
      <span className="text-ink-dim">t {last ? formatT(last.t1) : "--:--"}</span>
      <span className="text-ink-dim">lag {health ? `${health.lag_s.toFixed(1)}s` : "--"}</span>
      <span className="text-ink-dim">asr {health ? `${Math.round(health.gpu_ms_asr)}ms` : "--"}</span>
      <span className="text-ink-dim">buffer {health ? `${health.buffer_s.toFixed(1)}s` : "--"}</span>
      <span className={connection === "open" ? "text-live" : "text-warn"}>sse {connection}</span>
      <span className="text-ink-faint">{session.models.asr ?? ""}</span>
      {session.status !== "stopped" && (
        <form action={stopSessionAction} className="ml-auto">
          <input type="hidden" name="id" value={session.id} />
          <button type="submit" className="rounded border border-line px-3 py-1 text-ink-dim hover:text-bad">
            Stop
          </button>
        </form>
      )}
    </footer>
  );
}
