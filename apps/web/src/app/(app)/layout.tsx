import { BUILT_IN_ROLES, type Permission } from "@saqrih/types";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { PostForm } from "@/components/ui";
import type { MessageKey } from "@/i18n/messages";
import { getT } from "@/i18n/server";
import { getMe, sessionToken } from "@/lib/server";
import s from "./shell.module.css";

/** What the role can do, for showing or hiding links only. The API enforces every permission. */
function can(role: string, p: Permission): boolean {
  return ((BUILT_IN_ROLES as Record<string, readonly string[]>)[role] ?? []).includes(p);
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  if (!(await sessionToken())) redirect("/sign-in");
  const me = await getMe();
  const ws = me.active;
  if (!ws) redirect("/sign-in?workspace=1");
  const { t, lang } = await getT();

  const links: [string, MessageKey, boolean][] =
    ws.kind === "platform"
      ? [
          ["/platform/orgs", "organisations", can(ws.role, "platform.org.verify")],
          ["/platform/support", "supportAccess", can(ws.role, "support.request")],
        ]
      : ws.kind === "agency"
        ? [
            ["/home", "home", true],
            ["/clients", "clients", can(ws.role, "client.read")],
            ["/cases", "cases", can(ws.role, "case.read")],
            ["/notifications", "notifications", true],
          ]
        : [
            ["/home", "home", true],
            ["/employees", "employees", can(ws.role, "employee.read")],
            ["/documents", "documents", can(ws.role, "document.read")],
            ["/cases", "cases", can(ws.role, "case.read")],
            ["/reports/overdue", "reports", can(ws.role, "report.read")],
            ["/notifications", "notifications", true],
            ["/settings/delegations", "delegations", can(ws.role, "delegation.manage")],
            ["/settings/requirements", "requirements", can(ws.role, "report.read")],
            ["/settings/support", "supportRequests", can(ws.role, "support.approve")],
          ];

  return (
    <div className={s.shell}>
      <a className="visually-hidden" href="#main">Skip to content</a>
      <header className={s.header}>
        <span className={s.brand}>{t("appName")}</span>
        {/* The active tenant is always visible (plan: workspace switcher shows the org name). */}
        <PostForm action="/auth/switch" back="/home" className={s.switcher}>
          <label>
            <span className="visually-hidden">{t("workspace")}</span>
            <select name="orgId" defaultValue={ws.orgId} aria-label={t("workspace")}>
              {me.workspaces.map((w) => (
                <option key={w.orgId} value={w.orgId}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
          {me.workspaces.length > 1 ? <button className="secondary">{t("switch")}</button> : null}
        </PostForm>
        <span className={s.user}>{me.user?.displayName}</span>
        <PostForm action="/prefs/lang" back="/home">
          <input type="hidden" name="lang" value={lang === "ar" ? "en" : "ar"} />
          <button className="secondary" lang={lang === "ar" ? "en" : "ar"}>{lang === "ar" ? "English" : "العربية"}</button>
        </PostForm>
        <PostForm action="/auth/sign-out" back="/sign-in">
          <button className="secondary">{t("signOut")}</button>
        </PostForm>
      </header>
      <nav className={s.nav} aria-label="Main">
        {links
          .filter(([, , ok]) => ok)
          .map(([href, key]) => (
            <a key={href} href={href}>
              {t(key)}
            </a>
          ))}
      </nav>
      {lang === "ar" ? <p className={s.draft} role="note">{t("draftArabic")}</p> : null}
      <main id="main" className={s.main}>
        {children}
      </main>
    </div>
  );
}
