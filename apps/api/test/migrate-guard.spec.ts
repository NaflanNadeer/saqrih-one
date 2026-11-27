import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { OWNER_URL, withDb } from "./helpers";

// Regression: sourcing .env (DATABASE_OWNER_URL → saqrih_dev) and then running the test suite
// (DB_NAME=saqrih_test) used to reset saqrih_test but migrate and seed saqrih_dev.
const MIGRATE = join(__dirname, "..", "..", "..", "scripts", "migrate.mjs");

const run = (env: NodeJS.ProcessEnv, args: string[]) =>
  spawnSync(process.execPath, [MIGRATE, ...args], { env: { ...process.env, ...env }, encoding: "utf8" });

describe("migrate.mjs target database guard", () => {
  test("refuses when DB_NAME and DATABASE_OWNER_URL disagree, before connecting", async () => {
    const before = await withDb(OWNER_URL, async (c) => (await c.query("select count(*)::int as n from organisation")).rows[0].n);
    const r = run(
      {
        DB_NAME: "saqrih_test",
        DATABASE_OWNER_URL: "postgres://saqrih_owner:dev-owner-pw@127.0.0.1:5432/saqrih_dev",
        // An unreachable admin URL proves the refusal happens before any connection.
        DATABASE_ADMIN_URL: "postgres://nobody@127.0.0.1:1/none",
      },
      ["--reset", "--seed"],
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/point at different databases/);
    const after = await withDb(OWNER_URL, async (c) => (await c.query("select count(*)::int as n from organisation")).rows[0].n);
    expect(after).toBe(before);
  });
});
