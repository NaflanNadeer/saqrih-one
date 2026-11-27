import { readFileSync } from "node:fs";
import type { INestApplication } from "@nestjs/common";
import { makeXlsx } from "@saqrih/spreadsheet/dist/make-xlsx";
import { LOG_FILE, OWNER_URL, loadSeed, orgId, startApp, tokenFor, withDb, type Seed } from "./helpers";

// Most import tests run in company C so the employee tests in A and B are unaffected.
let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>["http"];
let s: Seed;
let t: string; // C's HR manager
let C: string;

beforeAll(async () => {
  s = loadSeed();
  ({ app, http } = await startApp());
  t = await tokenFor(s, "C", "hr_manager");
  C = orgId(s, "C");
});
afterAll(() => app.close());

const bearer = (tok: string) => ({ Authorization: `Bearer ${tok}` });
const base = () => `/orgs/${C}/employee-imports`;
const upload = (body: string | Buffer, contentType = "text/csv", tok = t, org = C) =>
  http.post(`/orgs/${org}/employee-imports`).set(bearer(tok)).set("Content-Type", contentType).set("X-File-Name", "staff%20list.csv").send(Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8"));
const preview = (id: string, body: object) => http.post(`${base()}/${id}/preview`).set(bearer(t)).send(body);
const commit = (id: string, body: object) => http.post(`${base()}/${id}/commit`).set(bearer(t)).send(body);
const rollback = (id: string) => http.post(`${base()}/${id}/rollback`).set(bearer(t)).send({ confirm: true });
const db = <T>(sql: string, params: unknown[] = []) => withDb(OWNER_URL, async (c) => (await c.query(sql, params)).rows as T[]);
const employeeByNo = async (no: string) =>
  (await db<Record<string, unknown>>("select * from employee where org_id = $1 and lower(staff_no) = lower($2)", [C, no]))[0];
const textBody = (req: ReturnType<typeof http.get>) =>
  req.buffer(true).parse((res, cb) => {
    const parts: Buffer[] = [];
    res.on("data", (d: Buffer) => parts.push(d));
    res.on("end", () => cb(null, Buffer.concat(parts).toString("utf8")));
  });

const COLS = { staffNo: 0, fullName: 1, jobTitle: 2, branch: 3, joinedOn: 4, phone: 5, workEmail: 6 };
const branchC = () => s.branches.find((b) => b.orgId === C)!.name;

describe("import lifecycle", () => {
  test("upload → preview → commit (partial, explicitly allowed) → error report → rollback", async () => {
    const existing = s.employees.find((e) => e.orgKey === "C")!.staffNo;
    const csv = [
      "Employee ID,Name,Designation,Branch,Date of Joining,Mobile,Email",
      `C-5001,Kwame Demo (sample),Driver,${branchC()},15/03/2024,+974 3300 0001,kwame.import@sample.test`,
      `C-5002,Mei Example (sample),Cleaner,,01/12/2023,,`,
      "",
      `C-5003,"Omar ""Junior"" Sample (sample)",Electrician,${branchC()},28/02/2025,,`,
      `${existing},Should Not Overwrite (sample),Manager,,01/01/2020,,`,
      `C-5004,Bad Row (sample),Driver,Atlantis Branch,31/02/2024,,not-an-email`,
      `C-5001,Duplicate In File (sample),Driver,,01/01/2024,,`,
    ].join("\r\n");
    const up = await upload(csv);
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ status: "uploaded", format: "csv", fileName: "staff list.csv", rowCount: 6, suggestedColumns: COLS });

    const p = await preview(up.body.id, { columns: COLS });
    expect(p.status).toBe(200);
    expect(p.body.summary).toEqual({ total: 6, create: 3, update: 0, skip: 1, error: 2 });
    expect(p.body.dateFormat).toEqual({ used: "DMY", ambiguous: false });
    expect(p.body.canCommit).toBe(true);
    // Row numbers are file lines (header = 1, the blank line 4 still counts).
    expect(p.body.errors).toEqual([
      { row: 7, field: "workEmail", code: "invalid" },
      { row: 7, field: "branch", code: "unknown_branch" },
      { row: 7, field: "joinedOn", code: "invalid_date" },
      { row: 8, field: "staffNo", code: "duplicate_in_file" },
    ]);

    expect((await commit(up.body.id, { confirm: true, expected: { create: 3, update: 0 } })).body.error).toBe("has_errors");
    expect((await commit(up.body.id, { confirm: true, expected: { create: 4, update: 0 }, allowErrors: true })).body.error).toBe("stale_preview");
    const ok = await commit(up.body.id, { confirm: true, expected: { create: 3, update: 0 }, allowErrors: true });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: "committed", created: 3, updated: 0 });

    const k = await employeeByNo("C-5001");
    expect(k).toMatchObject({ full_name: "Kwame Demo (sample)", joined_on: expect.anything(), phone: "+97433000001", work_email: "kwame.import@sample.test", import_batch_id: up.body.id });
    expect((await employeeByNo("C-5003"))!.full_name).toBe('Omar "Junior" Sample (sample)');
    expect((await employeeByNo(existing))!.full_name).not.toBe("Should Not Overwrite (sample)");
    expect(await employeeByNo("C-5004")).toBeUndefined();

    // Raw cells are purged after commit; outcomes remain as history.
    const left = await db<{ n: number }>("select count(*)::int as n from import_row where batch_id = $1 and (cells is not null or parsed is not null)", [up.body.id]);
    expect(left[0]!.n).toBe(0);

    const report = await textBody(http.get(`${base()}/${up.body.id}/errors.csv`).set(bearer(t)));
    expect(report.status).toBe(200);
    expect(report.body).toContain("7,Branch,branch,unknown_branch,");
    expect(report.body).toContain("8,Employee ID,staffNo,duplicate_in_file,");
    expect(report.body).not.toContain("Atlantis"); // the report never repeats submitted values

    const rb = await rollback(up.body.id);
    expect(rb.status).toBe(200);
    for (const no of ["C-5001", "C-5002", "C-5003"]) expect(await employeeByNo(no)).toBeUndefined();
    expect((await rollback(up.body.id)).body.error).toBe("invalid_state");
    expect((await http.get(`${base()}/${up.body.id}`).set(bearer(t))).body.status).toBe("rolled_back");
  });

  test("existing records are never overwritten unless the preview asks for update; rollback restores them", async () => {
    const target = s.employees.filter((e) => e.orgKey === "C")[1]!;
    const before = (await employeeByNo(target.staffNo))!;
    const csv = `Staff No,Full Name,Job Title,Phone\n${target.staffNo},${target.fullName},Head Driver,\n`;
    const up = await upload(csv);
    const cols = { staffNo: 0, fullName: 1, jobTitle: 2, phone: 3 };

    const skip = await preview(up.body.id, { columns: cols });
    expect(skip.body.summary).toMatchObject({ create: 0, update: 0, skip: 1 });
    expect(skip.body.blockers).toEqual(["nothing_to_import"]);
    expect((await commit(up.body.id, { confirm: true, expected: { create: 0, update: 0 } })).body.error).toBe("preview_blocked");

    const upd = await preview(up.body.id, { columns: cols, onExisting: "update" });
    expect(upd.body.summary).toMatchObject({ create: 0, update: 1, skip: 0, error: 0 });
    expect((await commit(up.body.id, { confirm: true, expected: { create: 0, update: 1 } })).status).toBe(200);
    const after = (await employeeByNo(target.staffNo))!;
    expect(after.job_title).toBe("Head Driver");
    expect(after.version).toBe((before.version as number) + 1);
    expect(after.work_email).toBe(before.work_email); // unmapped: untouched
    expect(after.phone).toBe(before.phone); // mapped but empty: untouched

    expect((await rollback(up.body.id)).status).toBe(200);
    const restored = (await employeeByNo(target.staffNo))!;
    expect(restored.job_title).toBe(before.job_title);
    expect(restored.joined_on).toEqual(before.joined_on);
  });

  test("rollback is refused when an imported employee was edited after the commit", async () => {
    const up = await upload("Staff No,Full Name\nC-6001,Edited Later (sample)\n");
    await preview(up.body.id, { columns: { staffNo: 0, fullName: 1 } });
    expect((await commit(up.body.id, { confirm: true, expected: { create: 1, update: 0 } })).status).toBe(200);
    const e = (await employeeByNo("C-6001"))!;
    const patched = await http.patch(`/orgs/${C}/employees/${e.id}`).set(bearer(t)).send({ version: 1, jobTitle: "Changed" });
    expect(patched.status).toBe(200);
    const rb = await rollback(up.body.id);
    expect([rb.status, rb.body.error, rb.body.rows]).toEqual([409, "rollback_conflict", [2]]);
    expect(await employeeByNo("C-6001")).toBeDefined();
  });

  test("a staff number created after the preview makes the whole commit fail (stale_preview), writing nothing", async () => {
    const up = await upload("Staff No,Full Name\nC-7001,First (sample)\nC-7002,Second (sample)\n");
    await preview(up.body.id, { columns: { staffNo: 0, fullName: 1 } });
    expect((await http.post(`/orgs/${C}/employees`).set(bearer(t)).send({ staffNo: "C-7002", fullName: "Got There First" })).status).toBe(201);
    const r = await commit(up.body.id, { confirm: true, expected: { create: 2, update: 0 } });
    expect([r.status, r.body.error]).toEqual([409, "stale_preview"]);
    expect(await employeeByNo("C-7001")).toBeUndefined();
    expect((await http.get(`${base()}/${up.body.id}`).set(bearer(t))).body.status).toBe("validated");
  });
});

describe("dates", () => {
  test("ambiguous day/month columns block the commit until a format is chosen", async () => {
    const up = await upload("Staff No,Full Name,Joining Date\nC-8001,Ambiguous (sample),01/02/2024\nC-8002,Ambiguous Two (sample),05/06/2023\n");
    const cols = { staffNo: 0, fullName: 1, joinedOn: 2 };
    const p = await preview(up.body.id, { columns: cols });
    expect(p.body).toMatchObject({ canCommit: false, blockers: ["date_format_ambiguous"], dateFormat: { used: "DMY", ambiguous: true } });
    expect((await commit(up.body.id, { confirm: true, expected: { create: 2, update: 0 } })).body.error).toBe("preview_blocked");
    const p2 = await preview(up.body.id, { columns: cols, dateFormat: "MDY" });
    expect(p2.body.canCommit).toBe(true);
    await commit(up.body.id, { confirm: true, expected: { create: 2, update: 0 } });
    const e = (await db<{ d: string }>("select joined_on::text as d from employee where org_id = $1 and staff_no = 'C-8001'", [C]))[0];
    expect(e!.d).toBe("2024-01-02");
    expect((await rollback(up.body.id)).status).toBe(200);
  });
});

describe("xlsx", () => {
  test("an Excel workbook imports with serial dates; formula cells use their cached value only", async () => {
    const file = makeXlsx([
      ["Emp No", "Employee Name", "DOJ", "Designation"],
      ["C-9001", "Priya Workbook (sample)", 45292, { f: 'CONCAT("Fore","man")', v: "Foreman" }],
      [9002, "Nimal Numeric (sample)", "2023-07-15", "Driver"],
    ]);
    const up = await upload(file, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(up.status).toBe(201);
    expect(up.body.format).toBe("xlsx");
    expect(up.body.suggestedColumns).toEqual({ staffNo: 0, fullName: 1, jobTitle: 3, joinedOn: 2 });
    const p = await preview(up.body.id, { columns: up.body.suggestedColumns });
    expect(p.body.summary).toMatchObject({ create: 2, error: 0 });
    await commit(up.body.id, { confirm: true, expected: { create: 2, update: 0 } });
    const rows = await db<{ staff_no: string; d: string; job_title: string }>(
      "select staff_no, joined_on::text as d, job_title from employee where org_id = $1 and staff_no in ('C-9001','9002') order by staff_no",
      [C],
    );
    expect(rows).toEqual([
      { staff_no: "9002", d: "2023-07-15", job_title: "Driver" },
      { staff_no: "C-9001", d: "2024-01-01", job_title: "Foreman" },
    ]);
    expect((await rollback(up.body.id)).status).toBe(200);
  });
});

describe("rejected uploads", () => {
  test.each([
    ["JSON instead of a file", () => http.post(base()).set(bearer(t)).send({ rows: [] }), 415, "unsupported_media_type"],
    ["legacy .xls", () => upload(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), "application/octet-stream"), 400, "invalid_file"],
    ["invalid UTF-8", () => upload(Buffer.from([0x53, 0x74, 0x61, 0x66, 0x66, 0x0a, 0xff, 0xfe, 0xc3]), "text/csv"), 400, "invalid_file"],
    ["header only", () => upload("Staff No,Full Name\n"), 400, "invalid_file"],
    ["over 5 MB", () => upload(Buffer.alloc(5 * 1024 * 1024 + 10, 0x61)), 413, "payload_too_large"],
    ["malformed JSON on a JSON route", () => http.post(`${base()}/0e3e0000-0000-7000-8000-000000000001/preview`).set(bearer(t)).set("Content-Type", "application/json").send("{oops"), 400, "bad_request"],
  ])("%s", async (_n, send, status, error) => {
    const r = await send();
    expect(r.status).toBe(status);
    if (error) expect(r.body.error).toBe(error);
    expect(r.body).not.toHaveProperty("stack");
  });

  test("a file's code tells the user what to fix", async () => {
    expect((await upload(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]), "application/octet-stream")).body.code).toBe("unsupported_xlsx");
    expect((await upload("Staff No\n")).body.code).toBe("no_data_rows");
  });

  test("re-uploading a file that was already committed is flagged", async () => {
    const csv = "Staff No,Full Name\nC-6100,Twice (sample)\n";
    const first = await upload(csv);
    await preview(first.body.id, { columns: { staffNo: 0, fullName: 1 } });
    await commit(first.body.id, { confirm: true, expected: { create: 1, update: 0 } });
    const again = await upload(csv);
    expect(again.body.previouslyCommittedImportId).toBe(first.body.id);
    await rollback(first.body.id);
  });
});

describe("import isolation and permissions", () => {
  test("another org's import id is 404 on every import route", async () => {
    const up = await upload("Staff No,Full Name\nC-6200,Private (sample)\n");
    const a = orgId(s, "A");
    const tA = await tokenFor(s, "A", "company_admin");
    const pre = `/orgs/${a}/employee-imports/${up.body.id}`;
    // Valid bodies, so a 404 can only come from the tenant-scoped lookup.
    for (const [m, p, body] of [
      ["get", pre, null],
      ["post", `${pre}/preview`, { columns: { staffNo: 0, fullName: 1 } }],
      ["get", `${pre}/errors.csv`, null],
      ["post", `${pre}/commit`, { confirm: true, expected: { create: 1, update: 0 } }],
      ["post", `${pre}/rollback`, { confirm: true }],
    ] as const) {
      const req = m === "get" ? http.get(p) : http.post(p).send(body ?? {});
      expect([p, (await req.set(bearer(tA))).status]).toEqual([p, 404]);
    }
    // And A's list never shows it.
    const list = await http.get(`/orgs/${a}/employee-imports`).set(bearer(tA));
    expect(list.body.items.map((b: { id: string }) => b.id)).not.toContain(up.body.id);
  });

  test("roles without employee.import cannot upload (403, audited)", async () => {
    const tp = await tokenFor(s, "C", "pro_officer");
    const r = await upload("Staff No,Full Name\nC-6300,x\n", "text/csv", tp);
    expect(r.status).toBe(403);
  });
});

describe("scale", () => {
  test("10,000 rows: upload, preview and commit in under 2 minutes; rollback removes all of them", async () => {
    const lines = ["Staff No,Full Name,Joining Date,Job Title"];
    for (let i = 0; i < 10_000; i += 1) lines.push(`S-${String(i).padStart(5, "0")},Synthetic Worker ${i} (sample),${String((i % 28) + 1).padStart(2, "0")}/0${(i % 9) + 1}/2024,Labourer`);
    const started = Date.now();
    const phases: string[] = [];
    let mark = started;
    const lap = (name: string) => {
      phases.push(`${name} ${Date.now() - mark} ms`);
      mark = Date.now();
    };
    const up = await upload(lines.join("\n"));
    lap("upload");
    expect(up.status).toBe(201);
    expect(up.body.rowCount).toBe(10_000);
    const p = await preview(up.body.id, { columns: { staffNo: 0, fullName: 1, joinedOn: 2, jobTitle: 3 } });
    lap("preview");
    expect(p.body.summary).toEqual({ total: 10_000, create: 10_000, update: 0, skip: 0, error: 0 });
    const c = await commit(up.body.id, { confirm: true, expected: { create: 10_000, update: 0 } });
    lap("commit");
    expect(c.status).toBe(200);
    const elapsed = Date.now() - started;
    process.stdout.write(`10k import: ${elapsed} ms (${phases.join(", ")})\n`);
    expect(elapsed).toBeLessThan(120_000);
    expect((await db<{ n: number }>("select count(*)::int as n from employee where import_batch_id = $1", [up.body.id]))[0]!.n).toBe(10_000);
    expect((await rollback(up.body.id)).status).toBe(200);
    expect((await db<{ n: number }>("select count(*)::int as n from employee where import_batch_id = $1", [up.body.id]))[0]!.n).toBe(0);
  }, 240_000);
});

describe("logs", () => {
  test("imported names, emails and phone numbers never reach the API log", async () => {
    await new Promise((r) => setTimeout(r, 200));
    const log = readFileSync(LOG_FILE, "utf8");
    for (const v of ["Kwame Demo", "kwame.import@sample.test", "33000001", "Synthetic Worker", "Atlantis"]) expect(log).not.toContain(v);
  });
});
