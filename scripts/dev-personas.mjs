#!/usr/bin/env node
// Writes the synthetic seed users as sign-in personas for the web app's DEVELOPMENT sign-in page.
//   node scripts/dev-personas.mjs .data/dev-personas.json
// The web app reads the file only when WEB_DEV_AUTH=true and NODE_ENV is not production.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { buildSeed } from "./seed-data.mjs";

const out = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? ".data/dev-personas.json";
const s = buildSeed({ demo: process.argv.includes("--demo") });
const personas = s.memberships
  .filter((m) => m.status === "active")
  .map((m) => {
    const u = s.users.find((x) => x.id === m.userId);
    const o = s.orgs.find((x) => x.id === m.orgId);
    return { userId: u.id, orgId: o.id, orgName: o.name, orgKind: o.kind, role: m.roleKey, name: u.name };
  })
  .sort((a, b) => a.orgName.localeCompare(b.orgName) || a.role.localeCompare(b.role));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(personas, null, 2));
console.log(`dev personas: ${personas.length} written to ${out}`);
