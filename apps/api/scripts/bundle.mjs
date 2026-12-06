// One self-contained file for hosts that do not carry node_modules along reliably (Vercel with a pnpm workspace):
// dist/main.js (tsc output, decorator metadata included) plus every dependency → vercel/bundle.js, which vercel/main.js (committed: Vercel checks the entrypoint exists before building) loads.
import { build } from "esbuild";

await build({
  entryPoints: ["dist/main.js"],
  outfile: "vercel/bundle.js",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  keepNames: true, // Nest and the OpenAPI document use class names
  legalComments: "none",
  logLevel: "warning",
  // Optional packages Nest, pg and others load only if installed; none of them are used here.
  external: [
    "@nestjs/microservices", "@nestjs/microservices/*", "@nestjs/websockets", "@nestjs/websockets/*",
    "class-transformer", "class-transformer/*", "class-validator", "@fastify/static", "@nestjs/platform-socket.io",
    "pg-native", "pino-pretty",
  ],
});
console.log("bundle: vercel/bundle.js");
