/* global require */
// Vercel's entrypoint for the API service (vercel.json). The build writes bundle.js next to it
// (apps/api/scripts/bundle.mjs): the API and all its dependencies in one file.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- CommonJS on purpose: the bundle is CommonJS
require("./bundle.js");
