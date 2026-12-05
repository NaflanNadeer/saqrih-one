import "reflect-metadata";
import { type AppConfig, loadConfig } from "@saqrih/config";
import { DbService } from "../db/db.service";
import { createLogger } from "../logging/logger";
import { FieldCrypto } from "../platform/crypto";
import { KeycloakAccounts } from "../platform/accounts";
import { blobStoreFrom, emailFrom, scannerFrom } from "../platform/services";
import { type WorkerDeps, runOnce } from "./runner";

export function workerDeps(config: AppConfig, log = createLogger(config.LOG_LEVEL, process.stdout, "saqrih-worker")): WorkerDeps {
  // The API role cannot execute the cross-tenant claim functions (migration 0005); the worker must
  // connect as saqrih_worker.
  if (!config.DATABASE_WORKER_URL) throw new Error("DATABASE_WORKER_URL is required for the worker");
  return {
    db: new DbService(config.DATABASE_WORKER_URL),
    crypto: new FieldCrypto(config.DOCUMENT_MASTER_KEY),
    store: blobStoreFrom(config),
    scanner: scannerFrom(config),
    email: emailFrom(config),
    ...(config.OIDC_ISSUER && config.OIDC_CLIENT_ID && config.KEYCLOAK_INVITE_SECRET
      ? { accounts: new KeycloakAccounts(config.OIDC_ISSUER, config.OIDC_CLIENT_ID, config.KEYCLOAK_INVITE_SECRET) }
      : {}),
    ...(config.WEB_PUBLIC_URL ? { webUrl: config.WEB_PUBLIC_URL.replace(/\/$/, "") } : {}),
    log,
  };
}

/** The worker process: one pass every WORKER_POLL_MS. Stops cleanly on SIGINT/SIGTERM. */
export async function startWorker(): Promise<void> {
  const config = loadConfig();
  const deps = workerDeps(config);
  await deps.store.verifyPrivate();
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  deps.log.info({ pollMs: config.WORKER_POLL_MS, scanner: deps.scanner.name, email: deps.email.name, storage: deps.store.name }, "saqrih worker started");
  while (!stopping) {
    try {
      const r = await runOnce(deps);
      if (r.reminders.sent || r.jobs.done || r.jobs.retry || r.jobs.dead || r.purgedImportRows) deps.log.info(r, "worker pass");
    } catch (e) {
      deps.log.error({ err: { name: (e as Error).name } }, "worker pass failed");
    }
    await new Promise((res) => setTimeout(res, config.WORKER_POLL_MS));
  }
  await deps.db.onModuleDestroy();
  deps.log.info("saqrih worker stopped");
}

if (require.main === module) {
  startWorker().catch((err: unknown) => {
    process.stderr.write(`fatal: ${err instanceof Error ? err.message : "unknown error"}\n`);
    process.exit(1);
  });
}
