import { spawnSync } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const root = join(__dirname, "..", "..", "..");
export const SEED_FILE = join(tmpdir(), "saqrih-test-seed.json");
export const LOG_FILE = join(tmpdir(), "saqrih-test-api.log");

/** Recreates the saqrih_test database from migrations + synthetic seed before the suite. */
export default async function globalSetup(): Promise<void> {
  // Never inherit connection URLs from a sourced .env: they point at saqrih_dev.
  const env: NodeJS.ProcessEnv = { ...process.env, DB_NAME: "saqrih_test", NODE_ENV: "test" };
  delete env.DATABASE_OWNER_URL;
  delete env.DATABASE_APP_URL;
  const mig = spawnSync(process.execPath, [join(root, "scripts", "migrate.mjs"), "--reset", "--seed"], { env, encoding: "utf8" });
  if (mig.status !== 0) throw new Error(`migrate failed: ${mig.stderr}`);
  const seed = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", "import('./scripts/seed-data.mjs').then(m => process.stdout.write(JSON.stringify(m.buildSeed())))"],
    { cwd: root, encoding: "utf8" },
  );
  if (seed.status !== 0) throw new Error(`seed export failed: ${seed.stderr}`);
  writeFileSync(SEED_FILE, seed.stdout);
  rmSync(LOG_FILE, { force: true });
  rmSync(join(tmpdir(), "saqrih-test-storage"), { recursive: true, force: true });
}
