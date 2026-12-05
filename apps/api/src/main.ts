import { loadConfig } from "@saqrih/config";
import { createApp } from "./app";
import { BlobStore } from "./platform/providers";
import { createLogger } from "./logging/logger";

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL);
  const app = await createApp(config, log);
  await app.get(BlobStore).verifyPrivate();
  await app.listen(config.PORT, config.HOST);
  log.info({ port: config.PORT, devAuth: config.DEV_AUTH_ENABLED }, "saqrih api listening");
}

main().catch((err: unknown) => {
  process.stderr.write(`fatal: ${err instanceof Error ? err.message : "unknown error"}\n`);
  process.exit(1);
});
