import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AgencyBrandBanner, agencyBrand } from "@/components/agency-brand";
import { listContent } from "@/components/content";
import { DemoBanner, PostForm } from "@/components/ui";
import type { MessageKey } from "@/i18n/messages";
import { getT } from "@/i18n/server";
import { UPDATE_SEEN_COOKIE } from "@/lib/actions";
import { can } from "@/lib/permissions";
import { config, getMe, sessionToken } from "@/lib/server";
import s from "./shell.module.css";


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
          ["/platform/leads", "leads", can(ws.role, "platform.org.verify")],
          ["/platform/referrals", "referrals", can(ws.role, "platform.billing")],
          ["/platform/content", "content", can(ws.role, "content.manage")],
          ["/platform/support", "supportAccess", can(ws.role, "support.request")],
          ["/platform/billing", "billing", can(ws.role, "platform.billing")],
        ]
      : ws.kind === "personal"
        ? [
            // M16.1: a personal space: the family, their documents and the free tools. Nothing of a company's.
            ["/family", "family", true],
            ["/documents", "documents", true],
            ["/calendar", "calendar", true],
            ["/notifications", "notifications", true],
            ["/tools", "freeTools", true],
            ["/link", "linkEmployer", true],
            ["/history", "pastEmployers", true],
            ["/referrals", "referrals", can(ws.role, "referral.read")],
          ]
      : ws.role === "employee_self"
        ? [
            // A worker using self-service: their own documents only (M8).
            ["/my", "myDocuments", true],
            ["/my/requests", "myRequests", true],
            ["/my/leave", "myLeave", true],
            ["/my/attendance", "myAttendance", true],
            ["/my/payslips", "payslips", true],
            ["/announcements", "announcements", true],
            ["/notifications", "notifications", true],
            ["/tools", "freeTools", true],
            ["/link", "linkEmployer", true],
            ["/history", "pastEmployers", true],
          ]
        : ws.kind === "agency"
        ? [
            ["/home", "home", true],
            ["/clients", "clients", can(ws.role, "client.read")],
            ["/cases", "cases", can(ws.role, "case.read")],
            ["/notifications", "notifications", true],
            ["/referrals", "referrals", can(ws.role, "referral.read")],
            ["/settings/brand", "brandSettings", can(ws.role, "brand.manage")],
          ]
        : [
            ["/home", "home", true],
            ["/employees", "employees", can(ws.role, "employee.read")],
            ["/documents", "documents", can(ws.role, "document.read")],
            ["/renewals", "renewals", can(ws.role, "document.write")],
            ["/calendar", "calendar", can(ws.role, "document.read")],
            ["/imports", "imports", can(ws.role, "employee.import")],
            ["/cases", "cases", can(ws.role, "case.read")],
            ["/requests", "requests", can(ws.role, "request.manage")],
            ["/leave", "leave", can(ws.role, "leave.manage")],
            ["/attendance", "attendance", can(ws.role, "attendance.manage")],
            ["/payroll", "payroll", can(ws.role, "payroll.read")],
            ["/announcements", "announcements", true],
            ["/reports", "reports", ["report.read", "employee.read", "leave.manage", "attendance.manage", "request.manage"].some((p) => can(ws.role, p as Parameters<typeof can>[1]))],
            ["/notifications", "notifications", true],
            ["/settings/members", "members", can(ws.role, "member.read")],
            ["/settings/delegations", "delegations", can(ws.role, "delegation.manage")],
            ["/settings/requirements", "requirements", can(ws.role, "report.read")],
            ["/settings/support", "supportRequests", can(ws.role, "support.approve")],
            ["/settings/billing", "billing", can(ws.role, "billing.manage")],
            ["/referrals", "referrals", can(ws.role, "referral.read")],
          ];

  // Pages for features the plan does not include are left out of the menu (the API refuses them anyway).
  const FEATURE: Record<string, string> = {
    "/my": "self_service", "/my/requests": "requests", "/my/leave": "leave", "/my/attendance": "attendance", "/my/payslips": "payroll", "/announcements": "announcements",
    "/cases": "cases", "/requests": "requests", "/leave": "leave", "/attendance": "attendance", "/payroll": "payroll",
  };
  // M17.3: an agency works under its own brand.
  const brand = ws.kind === "agency" ? await agencyBrand(`/orgs/${ws.orgId}`, ws.orgId) : null;
  const included = (href: string) => !ws.features || !FEATURE[href] || ws.features.includes(FEATURE[href]);
  if (ws.kind === "platform") links.push(["/platform/features", "features", can(ws.role, "platform.billing")]);
  // M17.6: Saqrih's newest product update, until the person dismisses it.
  const latest = (await listContent("update", lang))[0];
  const update = latest && (await cookies()).get(UPDATE_SEEN_COOKIE)?.value !== latest.slug ? latest : null;

  return (
    <div className={s.shell}>
      <a className="skip-link" href="#main">{t("skipToContent")}</a>
      {config.demo ? <DemoBanner t={t} /> : null}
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
      <nav className={s.nav} aria-label={t("mainNav")}>
        {links
          .filter(([href, , ok]) => ok && included(href))
          .map(([href, key]) => (
            <a key={href} href={href}>
              {t(key)}
            </a>
          ))}
      </nav>
      {lang === "ar" ? <p className={s.draft} role="note">{t("draftArabic")}</p> : null}
      <main id="main" className={s.main}>
        {update ? (
          <aside className={s.update} aria-labelledby="whats-new">
            <strong id="whats-new">{t("whatsNew")}</strong> <a href={`/updates/${update.slug}`}>{update.title}</a>
            <PostForm action="/prefs/update-seen" back="/home">
              <input type="hidden" name="slug" value={update.slug} />
              <button className="secondary" aria-label={`${t("dismiss")}: ${update.title}`}>{t("dismiss")}</button>
            </PostForm>
          </aside>
        ) : null}
        {brand ? <AgencyBrandBanner brand={brand} agencyId={ws.orgId} t={t} heading="agencyWorkspace" /> : null}
        {children}
      </main>
    </div>
  );
}
