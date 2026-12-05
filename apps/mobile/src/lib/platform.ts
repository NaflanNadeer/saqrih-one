// What differs between a phone and the local browser preview. This file is for phones; platform.web.ts is
// never included in an Android or iOS build.
import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import * as Sharing from "expo-sharing";
import * as WebBrowser from "expo-web-browser";
import { type Session, signInWithProvider } from "./oidc";

export interface Person {
  userId: string;
  orgId: string;
  name: string;
}

const setting = (name: string, value: string | undefined) => {
  const v = (value ?? "").replace(/\/$/, "");
  // Plain http only to the phone itself, where a USB cable leads to the test computer (scripts/phone-test.mjs).
  if (!__DEV__ && !/^(https:\/\/|http:\/\/127\.0\.0\.1:)/.test(v)) throw new Error(`${name} must be an https address`);
  return v;
};
export const API_URL = setting("EXPO_PUBLIC_API_URL", process.env.EXPO_PUBLIC_API_URL);
const ISSUER = setting("EXPO_PUBLIC_OIDC_ISSUER", process.env.EXPO_PUBLIC_OIDC_ISSUER);

/** The phone's keychain: encrypted, never backed up to another device. */
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
export const store = {
  get: (key: string) => SecureStore.getItemAsync(key, options),
  set: (key: string, value: string) => SecureStore.setItemAsync(key, value, options),
  remove: (key: string) => SecureStore.deleteItemAsync(key, options),
};

/** Only the browser preview offers people to choose from. */
export const demoPeople: (() => Promise<Person[]>) | null = null;

const url64 = (s: string) => s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const signIn: (person?: Person) => Promise<Session | null> = () =>
  signInWithProvider({
    issuer: ISSUER,
    clientId: "saqrih-mobile",
    redirectUri: "com.saqrih.one://signed-in",
    apiUrl: API_URL,
    random: () => url64(btoa(String.fromCharCode(...Crypto.getRandomBytes(32)))),
    sha256: async (text) => url64(await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, text, { encoding: Crypto.CryptoEncoding.BASE64 })),
    browser: async (url) => {
      const r = await WebBrowser.openAuthSessionAsync(url, "com.saqrih.one://signed-in", { preferEphemeralSession: true });
      return r.type === "success" ? r.url : null;
    },
  });

const folder = () => new Directory(Paths.cache, "saqrih");
/** Removes every file opened from the app. */
export function clearFiles(): void {
  const d = folder();
  if (d.exists) d.delete();
}

/** Downloads a file into the app's private folder and offers it to the phone's viewer. */
export async function openFile(url: string, token: string, name: string): Promise<void> {
  clearFiles();
  const d = folder();
  d.create();
  const file = await File.downloadFileAsync(url, new File(d, name.replace(/[^\p{L}\p{N}. _-]/gu, "_").slice(-100)), { headers: { Authorization: `Bearer ${token}` } });
  await Sharing.shareAsync(file.uri);
}
