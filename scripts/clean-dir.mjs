#!/usr/bin/env node
// Removes a build output folder, retrying while files are briefly locked.
//   node scripts/clean-dir.mjs <dir>
// Why: on Windows, a project inside a synced folder (OneDrive) has files locked for a moment while they
// sync, and `next build` fails with EPERM/EBUSY when it replaces its previous output. Removing the old
// output first, with retries, avoids that. Only accepts a build-output folder name, as a safety net.
import { rmSync } from "node:fs";
import { basename, resolve } from "node:path";

const dir = process.argv[2];
if (!dir || ![".next", "dist"].includes(basename(dir))) {
  console.error("clean-dir: expected a .next or dist folder");
  process.exit(2);
}
rmSync(resolve(dir), { recursive: true, force: true, maxRetries: 40, retryDelay: 500 });
