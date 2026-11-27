import "reflect-metadata";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ALL_CONTROLLERS, API_VERSION } from "../routes";
import { buildOpenApi } from "./generate";

/** Writes docs/api/openapi.json. A test fails if the committed file differs from the code. */
export const OPENAPI_FILE = join(__dirname, "..", "..", "..", "..", "docs", "api", "openapi.json");

export function renderOpenApi(): string {
  return JSON.stringify(buildOpenApi(ALL_CONTROLLERS, API_VERSION), null, 2) + "\n";
}

if (require.main === module) {
  mkdirSync(join(OPENAPI_FILE, ".."), { recursive: true });
  writeFileSync(OPENAPI_FILE, renderOpenApi());
  process.stdout.write(`wrote ${OPENAPI_FILE}\n`);
}
