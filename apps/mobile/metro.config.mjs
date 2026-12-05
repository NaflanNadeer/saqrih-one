import fs from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

// In a OneDrive folder, Windows lists synced files as links. Metro then tries to follow them and stops.
// Asking about the file itself gives the truth; real links (pnpm's) stay links.
if (process.platform === "win32") {
  const readdir = fs.readdir;
  fs.readdir = (dir, options, done) =>
    readdir(dir, options, (err, entries) => {
      for (const e of options?.withFileTypes ? (entries ?? []) : []) {
        const s = e.isSymbolicLink() && fs.lstatSync(join(dir, e.name), { throwIfNoEntry: false });
        if (s && !s.isSymbolicLink()) Object.assign(e, { isSymbolicLink: () => false, isFile: () => s.isFile(), isDirectory: () => s.isDirectory() });
      }
      done(err, entries);
    });
}

export default createRequire(import.meta.url)("expo/metro-config").getDefaultConfig(import.meta.dirname);
