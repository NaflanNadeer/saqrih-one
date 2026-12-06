#!/usr/bin/env node
// The mobile app in a browser, for the local demo and tests. Serves the web build, the made-up employees to
// choose from, and passes /api on to the API. This computer only.
//   API_URL=http://127.0.0.1:3000 DEV_PERSONAS_FILE=.data/demo-personas.json node scripts/preview.mjs [port]
import { createReadStream, readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { readdirSync } from "node:fs";
import { dirname, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const api = new URL(process.env.API_URL ?? "http://127.0.0.1:3000");
const port = Number(process.argv[2] ?? 3002);
const people = JSON.parse(readFileSync(process.env.DEV_PERSONAS_FILE, "utf8")).filter((p) => p.role === "employee_self");
const files = new Set(readdirSync(dist, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() || f.isSymbolicLink()) /* OneDrive turns synced files into reparse points */.map((f) => `${join(f.parentPath, f.name).slice(dist.length).split(sep).join("/")}`));
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".ttf": "font/ttf", ".ico": "image/x-icon", ".png": "image/png", ".json": "application/json" };

createServer((req, res) => {
  // Loopback names only: another site cannot re-point its own name here (DNS rebinding).
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? "")) return res.writeHead(404).end();
  const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  if (path.startsWith("/api/")) {
    const to = request({ host: api.hostname, port: api.port, path: req.url.slice(4), method: req.method, headers: { ...req.headers, host: api.host } }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    to.on("error", () => res.writeHead(502).end());
    return req.pipe(to);
  }
  if (path === "/people.json") return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(people.map(({ userId, orgId, name }) => ({ userId, orgId, name }))));
  const file = files.has(path) ? path : "/index.html"; // screens are addresses inside the app
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "X-Frame-Options": "DENY", "Cache-Control": "no-store" });
  createReadStream(join(dist, file)).pipe(res);
}).listen(port, "127.0.0.1");
