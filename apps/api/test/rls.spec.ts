import { APP_URL, OWNER_URL, loadSeed, orgId, user, withDb, type Seed } from "./helpers";
// Note: the M2 cases below rely on the seed's employees, branches and departments.

// Acceptance: with the application-level filter removed, RLS alone still returns zero cross-tenant rows.
let s: Seed;
beforeAll(() => {
  s = loadSeed();
});

async function asApp<T>(org: string | null, userId: string, sql: string, params: unknown[] = []) {
  return withDb(APP_URL, async (c) => {
    await c.query("begin");
    await c.query("select set_config('app.org_id', $1, true), set_config('app.user_id', $2, true)", [org ?? "", userId]);
    try {
      return (await c.query(sql, params)).rows as T[];
    } finally {
      await c.query("rollback");
    }
  });
}

describe("row-level security (no WHERE clause in these queries)", () => {
  test("membership: org A context sees only A's rows and the caller's own", async () => {
    const u = user(s, "A", "hr_manager");
    const rows = await asApp<{ org_id: string; user_id: string }>(orgId(s, "A"), u.id, "select org_id, user_id from membership");
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.org_id === orgId(s, "A") || r.user_id === u.id).toBe(true);
  });

  test("organisation: only the current org plus the caller's own memberships", async () => {
    const rows = await asApp<{ id: string }>(orgId(s, "A"), user(s, "A", "hr_manager").id, "select id from organisation");
    expect(rows.map((r) => r.id)).toEqual([orgId(s, "A")]);
  });

  test("app_user: no visibility of users outside the org", async () => {
    const rows = await asApp<{ id: string }>(orgId(s, "A"), user(s, "A", "hr_manager").id, "select id from app_user");
    // Compare with the live membership table: other suites may add members to A.
    const aUsers = new Set(
      await withDb(OWNER_URL, async (c) =>
        (await c.query<{ user_id: string }>("select user_id from membership where org_id = $1 and user_id is not null", [orgId(s, "A")])).rows.map((r) => r.user_id),
      ),
    );
    expect(aUsers.size).toBeGreaterThanOrEqual(s.memberships.filter((m) => m.orgId === orgId(s, "A")).length);
    expect(rows.length).toBe(aUsers.size);
    for (const r of rows) expect(aUsers.has(r.id)).toBe(true);
  });

  test("delegation: B sees only its own delegation, not A's or C's", async () => {
    const rows = await asApp<{ client_org_id: string }>(orgId(s, "B"), user(s, "B", "company_admin").id, "select client_org_id from delegation");
    // Every visible row is B's own (B may have more than one, e.g. a revoked delegation from another agency).
    expect(rows.length).toBeGreaterThanOrEqual(1);
    for (const r of rows) expect(r.client_org_id).toBe(orgId(s, "B"));
  });

  test("no session context → nothing visible", async () => {
    for (const t of ["organisation", "membership", "app_user", "delegation", "audit_event"]) {
      const rows = await asApp(null, "", `select 1 from ${t}`);
      expect([t, rows.length]).toEqual([t, 0]);
    }
  });

  test("inserting a membership into another org is rejected by policy", async () => {
    await expect(
      asApp(orgId(s, "A"), user(s, "A", "company_admin").id,
        "insert into membership (id, org_id, invited_email, role_id, status) select '0a110000-0000-7000-8000-00000000ffff', $1, 'x@sample.test', id, 'invited' from role where key = 'hr_manager'",
        [orgId(s, "B")]),
    ).rejects.toThrow(/row-level security/);
  });

  test("M2 tables: an org context sees only its own branches, departments, employees and imports", async () => {
    const a = orgId(s, "A");
    for (const table of ["branch", "department", "employee", "import_batch", "import_row"]) {
      const rows = await asApp<{ org_id: string }>(a, user(s, "A", "hr_manager").id, `select org_id from ${table}`);
      for (const r of rows) expect([table, r.org_id]).toEqual([table, a]);
    }
    const emp = await asApp<{ id: string }>(a, user(s, "A", "hr_manager").id, "select id from employee");
    expect(emp.length).toBeGreaterThanOrEqual(15);
  });

  test("M2 tables: no session context → nothing visible", async () => {
    for (const t of ["branch", "department", "employee", "import_batch", "import_row"]) {
      expect([t, (await asApp(null, "", `select 1 from ${t}`)).length]).toEqual([t, 0]);
    }
  });

  test("M2 tables: writes into another org are rejected, and rows cannot be moved to another org", async () => {
    const a = orgId(s, "A");
    const b = orgId(s, "B");
    const u = user(s, "A", "company_admin").id;
    await expect(asApp(a, u, "insert into employee (id, org_id, staff_no, full_name) values ('0e3e0000-0000-7000-8000-00000000fff1', $1, 'X-1', 'x')", [b])).rejects.toThrow(
      /row-level security/,
    );
    await expect(asApp(a, u, "insert into branch (id, org_id, name) values ('0b4a0000-0000-7000-8000-00000000fff1', $1, 'x')", [b])).rejects.toThrow(/row-level security/);
    await expect(asApp(a, u, "update employee set org_id = $1", [b])).rejects.toThrow(/row-level security/);
    // Updating or deleting B's rows from A's context silently matches nothing.
    const bEmp = s.employees.find((e) => e.orgKey === "B")!.id;
    expect(await asApp(a, u, "update employee set full_name = 'x' where id = $1 returning id", [bEmp])).toEqual([]);
    expect(await asApp(a, u, "delete from employee where id = $1 returning id", [bEmp])).toEqual([]);
  });

  test("M2: the app role cannot delete branches, departments or import history", async () => {
    for (const t of ["branch", "department", "import_batch", "import_row"]) {
      await expect(asApp(orgId(s, "A"), user(s, "A", "company_admin").id, `delete from ${t}`)).rejects.toThrow(/permission denied/);
    }
  });

  test("M3 tables: org-scoped with no WHERE clause; nothing visible without a session", async () => {
    const a = orgId(s, "A");
    const u = user(s, "A", "hr_manager").id;
    for (const table of ["document", "attachment", "reminder", "email_message", "job"]) {
      for (const r of await asApp<{ org_id: string }>(a, u, `select org_id from ${table}`)) expect([table, r.org_id]).toEqual([table, a]);
      expect([table, (await asApp(null, "", `select 1 from ${table}`)).length]).toEqual([table, 0]);
    }
    const docs = await asApp(a, u, "select 1 from document");
    expect(docs.length).toBeGreaterThan(0);
    // Built-in document types are visible to everyone in an org context, other orgs' custom types are not.
    expect((await asApp(a, u, "select 1 from document_type where org_id is null")).length).toBe(14);
  });

  test("M3 notifications: a user sees only their own, even inside the same org", async () => {
    const a = orgId(s, "A");
    const owner = user(s, "A", "hr_manager");
    const other = user(s, "A", "pro_officer");
    await withDb(OWNER_URL, (c) =>
      c.query("insert into notification (org_id, user_id, kind, data) values ($1, $2, 'document.expiry', '{}')", [a, owner.id]),
    );
    expect((await asApp<{ user_id: string }>(a, owner.id, "select user_id from notification")).every((r) => r.user_id === owner.id)).toBe(true);
    expect((await asApp(a, owner.id, "select 1 from notification")).length).toBeGreaterThan(0);
    expect(await asApp(a, other.id, "select 1 from notification where user_id = $1", [owner.id])).toEqual([]);
    expect(await asApp(a, other.id, "update notification set read_at = now() where user_id = $1 returning 1", [owner.id])).toEqual([]);
  });

  test("M3: the app role can delete none of the new tables and cannot run the integrity check", async () => {
    for (const t of ["document", "attachment", "reminder", "notification", "email_message", "job", "document_type"]) {
      await expect(asApp(orgId(s, "A"), user(s, "A", "company_admin").id, `delete from ${t}`)).rejects.toThrow(/permission denied/);
    }
    await expect(asApp(orgId(s, "A"), user(s, "A", "company_admin").id, "select audit_verify_chain()")).rejects.toThrow(/permission denied/);
  });

  test("app role is not a superuser, has no BYPASSRLS and owns no tables", async () => {
    const rows = await withDb(APP_URL, async (c) =>
      (await c.query("select rolsuper, rolbypassrls from pg_roles where rolname = current_user")).rows,
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    const owned = await withDb(OWNER_URL, async (c) =>
      (await c.query("select count(*)::int as n from pg_tables where schemaname='public' and tableowner='saqrih_app'")).rows,
    );
    expect(owned[0].n).toBe(0);
  });
});
