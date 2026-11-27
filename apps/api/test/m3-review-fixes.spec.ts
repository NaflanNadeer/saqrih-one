import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { BUILT_IN_ROLES } from "@saqrih/types";
import { APP_URL, OWNER_URL, WORKER_URL, withDb } from "./helpers";

// Regression tests for the issues carried over from the M3 report (see docs/milestones/M4.md).
const MIGRATE = join(__dirname, "..", "..", "..", "scripts", "migrate.mjs");

async function rolesInDb() {
  return withDb(OWNER_URL, async (c) =>
    Object.fromEntries(
      (
        await c.query<{ key: string; perms: string[] }>(
          `select r.key, coalesce(array_agg(rp.permission order by rp.permission) filter (where rp.permission is not null), '{}') as perms
             from role r left join role_permission rp on rp.role_id = r.id
            where r.org_id is null group by r.key`,
        )
      ).rows.map((r) => [r.key, r.perms]),
    ),
  );
}
const expected = () => Object.fromEntries(Object.entries(BUILT_IN_ROLES).map(([k, p]) => [k, [...p].sort()]));

describe("built-in roles are installed by migrations, not the seed", () => {
  test("the database's built-in roles and permissions equal packages/types exactly", async () => {
    expect(await rolesInDb()).toEqual(expected());
  });

  test("a plain migrate run (no reset, no seed) repairs drift in either direction", async () => {
    await withDb(OWNER_URL, async (c) => {
      const id = (await c.query("select id from role where key = 'finance' and org_id is null")).rows[0].id;
      await c.query("delete from role_permission where role_id = $1 and permission = 'employee.read'", [id]);
      await c.query("insert into role_permission values ($1, 'member.invite')", [id]);
    });
    expect((await rolesInDb()).finance).not.toEqual(expected().finance);
    const env: NodeJS.ProcessEnv = { ...process.env, DB_NAME: "saqrih_test", NODE_ENV: "test" };
    delete env.DATABASE_OWNER_URL;
    const r = spawnSync(process.execPath, [MIGRATE], { env, encoding: "utf8" });
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.stdout).toMatch(/built-in roles in sync/);
    expect(await rolesInDb()).toEqual(expected());
  });
});

describe("only the worker role may claim work across tenants", () => {
  test.each(["select * from app_claim_jobs(now(), 1)", "select * from app_claim_due_reminders(now(), 1)", "select app_purge_stale_import_cells(now())"])(
    "the API role is refused: %s",
    async (sql) => {
      await withDb(APP_URL, async (c) => expect(c.query(sql)).rejects.toThrow(/permission denied/));
    },
  );

  test("the worker role can claim, does not bypass RLS, and has no more table rights than the app role", async () => {
    await withDb(WORKER_URL, async (c) => {
      await c.query("begin");
      await expect(c.query("select * from app_claim_jobs(now(), 0)")).resolves.toBeDefined();
      expect((await c.query("select rolsuper, rolbypassrls from pg_roles where rolname = current_user")).rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
      // Without a tenant context, RLS still hides everything.
      expect((await c.query("select count(*)::int as n from employee")).rows[0].n).toBe(0);
      await c.query("rollback");
      await expect(c.query("delete from audit_event")).rejects.toThrow(/permission denied/);
      await expect(c.query("delete from employee")).resolves.toBeDefined(); // inherited grant, but RLS: no rows
    });
  });
});
