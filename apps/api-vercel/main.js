/* global require */
// Vercel's API service (vercel.json, service "api", root apps/api-vercel). Vercel picks the entrypoint by file name
// and collects dependencies itself, which missed pnpm's linked packages; so the API is bundled into bundle.js
// during the build (apps/api/scripts/bundle.mjs) and this is the only file it can pick.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- CommonJS on purpose: the bundle is CommonJS
require("./bundle.js");
