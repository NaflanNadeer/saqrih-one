// The local browser preview (scripts/preview.mjs) with made-up people. It is the only use of the web build:
// the API's development sign-in answers on this computer only and does not exist in production.
import type { Session } from "./oidc";
import type { Person } from "./platform";

export type { Person } from "./platform";
export const API_URL = "/api";

/** Memory only: closing or reloading the page signs out. */
const memory = new Map<string, string>();
export const store = {
  get: async (key: string) => memory.get(key) ?? null,
  set: async (key: string, value: string) => void memory.set(key, value),
  remove: async (key: string) => void memory.delete(key),
};

export const demoPeople = async (): Promise<Person[]> => (await fetch("/people.json")).json() as Promise<Person[]>;

export async function signIn(person?: Person): Promise<Session | null> {
  if (!person) return null;
  const r = await fetch(`${API_URL}/dev/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId: person.userId, orgId: person.orgId, mfa: false }),
  });
  if (!r.ok) throw new Error("sign_in_failed");
  return { token: ((await r.json()) as { token: string }).token, expiresIn: 900 };
}

export function clearFiles(): void {}

export async function openFile(url: string, token: string, name: string): Promise<void> {
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error("not_available");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await r.blob());
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
