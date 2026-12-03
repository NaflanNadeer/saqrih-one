// Deterministic SYNTHETIC seed. Every name, email and organisation is invented.
// IDs are fixed so tests can refer to them; they use the UUID version-7 layout.

let n = 0;
const id = (prefix) => {
  n += 1;
  return `${prefix}-0000-7000-8000-${String(n).padStart(12, "0")}`;
};

export const SEED_IDS = {};

/** `demo: true` (local demo only) appends one empty "new signup" company, after everything else, so
 *  every other seeded id is unchanged and the test suites see the same data. */
export function buildSeed({ demo = false } = {}) {
  n = 0;
  const orgs = [
    { key: "A", id: id("0a000000"), kind: "company", name: "Al Nakheel Trading W.L.L. (sample)", cr: "S-10001" },
    { key: "B", id: id("0b000000"), kind: "company", name: "Gulf Pearl Facilities W.L.L. (sample)", cr: "S-10002" },
    { key: "C", id: id("0c000000"), kind: "company", name: "Doha Crest Hospitality W.L.L. (sample)", cr: "S-10003" },
    { key: "D", id: id("0d000000"), kind: "agency", name: "Sidra PRO Services (sample)", cr: "S-20001" },
    { key: "P", id: id("0f000000"), kind: "platform", name: "Saqrih platform", cr: null },
  ];
  // Built-in roles are installed by migrate.mjs (syncBuiltInRoles), not by the seed. Up to M3 the seed
  // created the 7 roles here; skipping the same 7 counter values keeps every other seeded id unchanged.
  n += 7;

  const first = ["Aisha", "Rajesh", "Maria", "Ahmed", "Bishnu", "Imran", "Kwame", "Priya", "Nimal", "Joseph",
    "Fatima", "Arjun", "Grace", "Omar", "Suresh", "Leila", "Ramon", "Anil", "Mei", "Samuel"];
  const last = ["Sample", "Example", "Testcase", "Demo"];
  const users = [];
  const memberships = [];
  const plan = {
    A: ["company_admin", "hr_manager", "pro_officer", "finance", "auditor", "hr_manager", "pro_officer", "finance", "hr_manager", "pro_officer", "auditor", "hr_manager"],
    B: ["company_admin", "hr_manager", "pro_officer", "finance", "auditor", "hr_manager", "pro_officer", "finance", "hr_manager", "pro_officer", "auditor", "hr_manager"],
    C: ["company_admin", "hr_manager", "pro_officer", "finance", "auditor", "hr_manager", "pro_officer", "finance", "hr_manager", "pro_officer", "auditor", "hr_manager"],
    D: ["agency_owner", "agency_officer", "agency_officer", "agency_officer"],
  };
  for (const [orgKey, roleKeys] of Object.entries(plan)) {
    const org = orgs.find((o) => o.key === orgKey);
    roleKeys.forEach((rk, i) => {
      const u = users.length;
      const name = `${first[u % first.length]} ${last[u % last.length]}`;
      const user = { id: id("0e000000"), email: `user${u + 1}.${orgKey.toLowerCase()}@sample.test`, name, orgKey, roleKey: rk, index: i };
      users.push(user);
      memberships.push({
        id: id("0a110000"),
        orgId: org.id,
        userId: user.id,
        roleKey: rk,
        status: "active",
        mfa: rk === "company_admin" || rk === "agency_owner",
      });
    });
  }
  // One multi-workspace user: agency officer #1 in D also audits company A.
  const multi = users.find((u) => u.orgKey === "D" && u.roleKey === "agency_officer");
  memberships.push({ id: id("0a110000"), orgId: orgs[0].id, userId: multi.id, roleKey: "auditor", status: "active", mfa: false });
  // One suspended membership in B.
  memberships.find((m) => m.userId === users.find((u) => u.orgKey === "B" && u.index === 11).id).status = "suspended";

  const agencyOwner = users.find((u) => u.roleKey === "agency_owner");
  const delegations = [
    { id: id("0de10000"), agencyId: orgs[3].id, clientId: orgs[0].id, scopes: ["renewals", "documents"], grantedBy: users[0].id, revokedAt: null },
    { id: id("0de10000"), agencyId: orgs[3].id, clientId: orgs[1].id, scopes: ["renewals"], grantedBy: users[12].id, revokedAt: null },
    { id: id("0de10000"), agencyId: orgs[3].id, clientId: orgs[2].id, scopes: ["renewals"], grantedBy: users[24].id, revokedAt: new Date("2026-10-01T00:00:00Z") },
  ];
  // M2: org structure and employee records for the three companies (all invented).
  const branches = [];
  const departments = [];
  const employees = [];
  const nat = ["IN", "PH", "NP", "BD", "LK", "PK", "EG", "KE", "QA", "GH"];
  const titles = ["Site Supervisor", "Driver", "Accountant", "Cleaner", "Electrician", "Receptionist", "Storekeeper"];
  for (const org of orgs.filter((o) => o.kind === "company")) {
    const orgBranches = ["Doha HQ", "Industrial Area"].map((name) => ({ id: id("0b4a0000"), orgId: org.id, name }));
    const orgDepts = ["Operations", "Finance", "Administration"].map((name) => ({ id: id("0de90000"), orgId: org.id, name }));
    branches.push(...orgBranches);
    departments.push(...orgDepts);
    for (let i = 0; i < 15; i += 1) {
      const k = employees.length;
      employees.push({
        id: id("0e3e0000"),
        orgId: org.id,
        orgKey: org.key,
        staffNo: `${org.key}-${1001 + i}`,
        fullName: `${first[(k + 7) % first.length]} ${last[(k + 1) % last.length]} (sample)`,
        nationality: nat[k % nat.length],
        jobTitle: titles[k % titles.length],
        branchId: orgBranches[i % 2].id,
        departmentId: orgDepts[i % 3].id,
        joinedOn: `20${String(15 + (k % 10)).padStart(2, "0")}-${String(1 + (k % 12)).padStart(2, "0")}-${String(1 + (k % 27)).padStart(2, "0")}`,
        status: i === 14 ? "left" : "active",
        leftOn: i === 14 ? "2026-06-30" : null,
        workEmail: `emp${k + 1}.${org.key.toLowerCase()}@sample.test`,
      });
    }
  }
  // M3: documents (no numbers: the seed has no encryption key). Expiry dates are RELATIVE to the seed day
  // so a fresh dev database always shows expired, due and valid documents. Type ids are the built-in
  // rows installed by migration 0004.
  const TYPE = { QID: "0d0c0000-0000-7000-8000-000000000001", PASSPORT: "0d0c0000-0000-7000-8000-000000000002", CR: "0d0c0000-0000-7000-8000-000000000009" };
  const documents = [];
  employees.forEach((e, k) => {
    documents.push({ id: id("0d0e0000"), orgId: e.orgId, typeId: TYPE.QID, employeeId: e.id, expiresInDays: ((k * 37) % 400) - 30 });
    if (k % 3 === 0) documents.push({ id: id("0d0e0000"), orgId: e.orgId, typeId: TYPE.PASSPORT, employeeId: e.id, expiresInDays: ((k * 53) % 900) + 20 });
  });
  for (const org of orgs.filter((o) => o.kind === "company")) {
    documents.push({ id: id("0d0e0000"), orgId: org.id, typeId: TYPE.CR, employeeId: null, expiresInDays: org.key === "A" ? 12 : 200 });
  }
  // M5: Saqrih platform staff (appended last so every earlier seeded id is unchanged).
  const platform = orgs.find((o) => o.kind === "platform");
  for (const [rk, i] of [["platform_admin", 0], ["platform_support", 1]]) {
    const user = { id: id("0e000000"), email: `staff${i + 1}.p@sample.test`, name: `Saqrih Staff ${i + 1} (sample)`, orgKey: "P", roleKey: rk, index: i };
    users.push(user);
    memberships.push({ id: id("0a110000"), orgId: platform.id, userId: user.id, roleKey: rk, status: "active", mfa: rk === "platform_admin" });
  }
  /** M8, demo only: employee id → the user who sees it through self-service. */
  const selfLinks = [];
  if (demo) {
    // A company that has just signed up: one admin, no employees or documents. Shows onboarding.
    const org = { key: "E", id: id("0e100000"), kind: "company", name: "Qatar Bay Logistics W.L.L. (sample, new signup)", cr: "S-10004" };
    orgs.push(org);
    const user = { id: id("0e000000"), email: "admin.e@sample.test", name: "Hessa Demo (sample)", orgKey: "E", roleKey: "company_admin", index: 0 };
    users.push(user);
    memberships.push({ id: id("0a110000"), orgId: org.id, userId: user.id, roleKey: "company_admin", status: "active", mfa: true });
    // M8: two employees of company A use self-service; each user is linked to their own employee record.
    for (const e of employees.filter((x) => x.orgId === orgs[0].id).slice(0, 2)) {
      const self = { id: id("0e000000"), email: `self.${e.staffNo.toLowerCase()}@sample.test`, name: e.fullName, orgKey: "A", roleKey: "employee_self", index: selfLinks.length };
      users.push(self);
      memberships.push({ id: id("0a110000"), orgId: orgs[0].id, userId: self.id, roleKey: "employee_self", status: "active", mfa: false });
      selfLinks.push({ employeeId: e.id, userId: self.id });
    }
  }
  return { orgs, users, memberships, delegations, agencyOwner, multi, branches, departments, employees, documents, selfLinks };
}
