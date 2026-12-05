#!/usr/bin/env node
// Builds the Android TEST version: apps/mobile/dist-android/saqrih-one-test.apk
//   ANDROID_HOME=<sdk> JAVA_HOME=<jdk 17> node scripts/build-android.mjs <work folder>
// It works in a copy, because Android's compiler fails on long Windows paths and on OneDrive folders.
// The work folder needs a short path, but not directly under the drive (Metro fails there): C:/s/q works.
// It is kept to make the next build faster.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
if (!process.argv[2] || !process.env.ANDROID_HOME || !process.env.JAVA_HOME) throw new Error("usage: ANDROID_HOME=… JAVA_HOME=… node scripts/build-android.mjs <work folder>");
const work = resolve(process.argv[2]);
const app = join(work, "apps", "mobile");
const win = process.platform === "win32";
const env = {
  ...process.env,
  SAQRIH_TEST_BUILD: "1",
  EXPO_PUBLIC_API_URL: "http://127.0.0.1:3000",
  EXPO_PUBLIC_OIDC_ISSUER: "http://127.0.0.1:3183/realms/saqrih",
  EXPO_NO_TELEMETRY: "1",
  CI: "1",
};
function run(command, cwd) {
  console.log(`> ${command}`);
  if (spawnSync(command, { cwd, env, stdio: "inherit", shell: true }).status !== 0) throw new Error(`failed: ${command}`);
}

// 1. A fresh copy of the app and the packages it uses. Installed libraries stay from last time.
const SKIP = new Set(["node_modules", "dist", "dist-android", "dist-native", ".expo", "android", "ios"]);
mkdirSync(work, { recursive: true });
for (const part of ["apps/mobile", "packages/types", "packages/i18n", "packages/calculations"]) {
  const to = join(work, part);
  for (const old of existsSync(to) ? readdirSync(to) : []) if (!SKIP.has(old)) rmSync(join(to, old), { recursive: true });
  cpSync(join(root, part), to, { recursive: true, filter: (from) => !SKIP.has(basename(from)) });
}
for (const f of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json"]) copyFileSync(join(root, f), join(work, f));

// 2. Libraries in one flat folder (short paths), then the shared packages, then the Android project.
// Installed afresh when the list of libraries changes: pnpm does not update a flat folder reliably.
const stamp = join(work, "installed.txt");
const wanted = createHash("sha256").update(readFileSync(join(work, "pnpm-lock.yaml"))).digest("hex");
if (!existsSync(stamp) || readFileSync(stamp, "utf8") !== wanted) {
  for (const d of [work, app]) rmSync(join(d, "node_modules"), { recursive: true, force: true });
  run('pnpm install --config.node-linker=hoisted --no-frozen-lockfile --filter "@saqrih/mobile..."', work);
  writeFileSync(stamp, wanted);
}
run('pnpm --filter "@saqrih/mobile^..." build', work);
run("pnpm exec expo prebuild --platform android --clean --no-install", app);

// Compiler output goes to a short path too: Windows refuses folders over 247 characters.
appendFileSync(join(app, "android", "app", "build.gradle"), `
android.externalNativeBuild.cmake.buildStagingDirectory = file("${join(work, "x").split(sep).join("/")}")
`);

// 3. The app itself, for 64-bit phones. Signed with the public Android debug key: fine for testing, refused by the Play Store.
run(`"${join(app, "android", win ? "gradlew.bat" : "gradlew")}" assembleRelease -PreactNativeArchitectures=arm64-v8a --console=plain`, join(app, "android"));
const out = join(root, "apps", "mobile", "dist-android");
mkdirSync(out, { recursive: true });
copyFileSync(join(app, "android", "app", "build", "outputs", "apk", "release", "app-release.apk"), join(out, "saqrih-one-test.apk"));
console.log(`Built ${join(out, "saqrih-one-test.apk")}`);
