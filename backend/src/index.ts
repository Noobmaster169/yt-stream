import { createApp } from "./app";
import { config } from "./config";
import { closePool, getPool } from "./db";
import { createSessionRunner } from "./ingest/session-runner";
import { wsSpeechConnector } from "./ingest/speech-client";
import { childLogger } from "./lib/logger";
import { createHub } from "./realtime/hub";

const log = childLogger({ module: "api" });

const db = getPool();
const hub = createHub(config.SSE_RING_CAPACITY);
const runner = createSessionRunner({ db, hub, connect: wsSpeechConnector(config.SPEECH_URL) });
const app = createApp({ db, hub, runner });

const server = app.listen(config.PORT, () => log.info({ port: config.PORT, speech: config.SPEECH_URL }, "api listening"));

async function shutdown(): Promise<void> {
  try {
    server.close();
    await closePool();
  } catch (error) {
    log.error({ err: error instanceof Error ? error.message : String(error) }, "shutdown failed");
  }
}

process.once("SIGTERM", () => void shutdown().then(() => process.exit(0)));
process.once("SIGINT", () => void shutdown().then(() => process.exit(0)));
