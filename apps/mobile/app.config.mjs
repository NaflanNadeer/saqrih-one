import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * app.json, plus a test version (SAQRIH_TEST_BUILD=1) that installs beside the real app and may use plain http,
 * because it talks to this computer over the USB cable (scripts/phone-test.mjs). Never publish that version.
 */
export default ({ config }) => {
  if (process.env.SAQRIH_TEST_BUILD !== "1") return config;
  // Loaded through Expo, which carries it.
  const fromHere = createRequire(join(dirname(fileURLToPath(import.meta.url)), "package.json"));
  const { withAndroidManifest } = fromHere("expo/config-plugins");
  return withAndroidManifest({ ...config, name: "Saqrih One Test", android: { ...config.android, package: "com.saqrih.one.test" } }, (c) => {
    c.modResults.manifest.application[0].$["android:usesCleartextTraffic"] = "true";
    return c;
  });
};
