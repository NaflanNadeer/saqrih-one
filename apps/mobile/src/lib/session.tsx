import { type Lang, type MessageKey, isMessageKey, translator } from "@saqrih/i18n";
import { useFocusEffect } from "expo-router";
import { type ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { API_URL, type Person, clearFiles, openFile, signIn as platformSignIn, store } from "./platform";

/** A failed call. `code` is the API's stable error code, or "offline". */
export class ApiError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export interface Picked {
  uri: string;
  name: string;
  type: string;
}
interface Workspace { orgId: string; name: string; role: string }
interface Me { user: { displayName: string } | null; activeOrgId: string | null; workspaces: Workspace[] }
export type T = (key: MessageKey, vars?: Record<string, string | number>) => string;

interface Session {
  ready: boolean;
  lang: Lang;
  setLang(l: Lang): void;
  t: T;
  errorText(e: unknown): string;
  signedIn: boolean;
  /** The worker's employer; null while loading, or when this account is not an employee's. */
  workspace: Workspace | null;
  employers: Workspace[];
  name: string;
  problem: unknown;
  retry(): void;
  signIn(person?: Person): Promise<void>;
  signOut(): Promise<void>;
  switchTo(orgId: string): Promise<void>;
  /** Calls the API under the worker's own employer, e.g. "/self/leave". */
  call<R>(path: string, body?: unknown, method?: string): Promise<R>;
  upload(path: string, file: Picked): Promise<void>;
  open(path: string, name: string): Promise<void>;
}

const Context = createContext<Session | null>(null);
export const useSession = () => useContext(Context)!;

async function request(token: string, path: string, init: { method: string; headers?: Record<string, string>; body?: string | Blob }): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
  } catch {
    throw new ApiError(0, "offline");
  }
  if (res.ok) return res;
  const b = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  throw new ApiError(res.status, b.code ?? b.error ?? "error");
}
const json = (body: unknown, method?: string) => ({
  method: method ?? (body === undefined ? "GET" : "POST"),
  ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
});

export function SessionProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [lang, setLangState] = useState<Lang>("en");
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const t = useMemo(() => translator(lang), [lang]);

  const forget = useCallback(async () => {
    setToken(null);
    setMe(null);
    setProblem(null);
    clearFiles();
    await store.remove("session");
  }, []);
  /** Every call goes through here, so an ended session always leads back to the sign-in screen. */
  const run = useCallback(
    async (path: string, init: Parameters<typeof request>[2], as = token) => {
      try {
        return await request(as ?? "", path, init);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) await forget();
        throw e;
      }
    },
    [token, forget],
  );

  useEffect(() => {
    void (async () => {
      try {
        const saved = await store.get("lang");
        if (saved === "ar" || saved === "en") setLangState(saved);
        else if (Intl.DateTimeFormat().resolvedOptions().locale.startsWith("ar")) setLangState("ar");
        const s = JSON.parse((await store.get("session")) ?? "null") as { token: string; until: number } | null;
        if (s && s.until > Date.now()) setToken(s.token);
        else clearFiles();
      } finally {
        setReady(true); // an unreadable keychain only means signing in again
      }
    })();
  }, []);

  useEffect(() => {
    if (!token) return;
    let current = true;
    void (async () => {
      setProblem(null);
      try {
        let m = (await (await run("/me", json(undefined))).json()) as Me;
        const mine = m.workspaces.filter((w) => w.role === "employee_self");
        // Someone who also works in an office role may have signed in there: this app is for their own record.
        if (mine[0] && !mine.some((w) => w.orgId === m.activeOrgId)) {
          await run("/auth/session", json({ orgId: mine[0].orgId }, "PUT"));
          m = { ...m, activeOrgId: mine[0].orgId };
        }
        if (current) setMe(m);
      } catch (e) {
        if (current) setProblem(e);
      }
    })();
    return () => {
      current = false;
    };
  }, [token, attempt, run]);

  const employers = me?.workspaces.filter((w) => w.role === "employee_self") ?? [];
  const workspace = employers.find((w) => w.orgId === me?.activeOrgId) ?? null;
  const orgId = workspace?.orgId;

  const call = useCallback(
    async <R,>(path: string, body?: unknown, method?: string): Promise<R> => {
      const res = await run(`/orgs/${orgId}${path}`, json(body, method));
      return (res.status === 204 ? undefined : await res.json()) as R;
    },
    [run, orgId],
  );

  const value: Session = {
    ready, lang, t, workspace, employers, problem, call,
    signedIn: token !== null,
    name: me?.user?.displayName ?? "",
    setLang: (l) => {
      setLangState(l);
      void store.set("lang", l);
    },
    errorText: (e) => {
      const code = e instanceof Error ? e.message : "error";
      const key = `e_${code}`;
      return isMessageKey(key) ? t(key) : t("e_unknown");
    },
    retry: () => setAttempt((n) => n + 1),
    signIn: async (person) => {
      const s = await platformSignIn(person);
      if (!s) return;
      await store.set("session", JSON.stringify({ token: s.token, until: Date.now() + s.expiresIn * 1000 }));
      setToken(s.token);
    },
    signOut: async () => {
      // Ends it on the server too. Without a connection it still leaves this phone.
      if (token) await request(token, "/auth/session", { method: "DELETE" }).catch(() => undefined);
      await forget();
    },
    switchTo: async (to) => {
      await run("/auth/session", json({ orgId: to }, "PUT"));
      setMe((m) => m && { ...m, activeOrgId: to });
    },
    upload: async (path, file) => {
      const body = await (await fetch(file.uri)).blob();
      await run(`/orgs/${orgId}${path}`, { method: "POST", headers: { "Content-Type": file.type, "X-File-Name": encodeURIComponent(file.name).slice(0, 600) }, body });
    },
    open: (path, name) => openFile(`${API_URL}/orgs/${orgId}${path}`, token ?? "", name),
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Loads a path each time the screen is shown, and again on pull-to-refresh. */
export function useLoad<R>(path: string) {
  const { call, workspace } = useSession();
  const [state, setState] = useState<{ data?: R; error?: unknown; loading: boolean }>({ loading: true });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (!workspace) return;
    const n = ++latest.current;
    setState((s) => ({ ...s, loading: true }));
    try {
      const data = await call<R>(path);
      if (n === latest.current) setState({ data, loading: false });
    } catch (error) {
      if (n === latest.current) setState((s) => ({ data: s.data, error, loading: false }));
    }
  }, [call, path, workspace]);
  useFocusEffect(useCallback(() => void reload(), [reload]));
  return { ...state, reload };
}

/** Runs an action once at a time and keeps its error for the screen to show. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const running = useRef(false);
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, run };
}
