import { redirect } from "next/navigation";
import { Card, Cards, Flash } from "@/components/ui";
import { GettingStarted } from "@/components/onboarding";
import { getT } from "@/i18n/server";
import { ApiError, api, requireWorkspace } from "@/lib/server";

type Sp = Promise<Record<string, string | undefined>>;
interface Board { columns: { status: string; count: number }[] }
interface Dashboard {
  people?: { active: number; joinedThisMonth: number };
  requests?: { open: number; urgent: number };
  leave?: { pending: number; awayToday: number };
  attendance?: { clockedIn: number; unapprovedLastMonth: number };
  payroll?: { month: string; state: "none" | "draft" | "approved" | "published" };
}

/** A number for a dashboard card, or "–" when the role may not see it. */
async function count(fn: () => Promise<number>): Promise<number | string> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return "–";
    throw e;
  }
}

export default async function Home({ searchParams }: { searchParams: Sp }) {
  const { ws, base } = await requireWorkspace();
  if (ws.kind === "platform") redirect("/platform/orgs");
  if (ws.kind === "personal") redirect("/family");
  if (ws.role === "employee_self") redirect("/my");
  const { t } = await getT();
  const q = await searchParams;
  const openCases = () => api<Board>(`${base}/cases/board`).then((b) => b.columns.filter((c) => !["completed", "cancelled"].includes(c.status)).reduce((n, c) => n + c.count, 0));
  const unread = () => api<{ unread: number }>(`${base}/notifications?unread=true&limit=1`).then((r) => r.unread);

  const cards =
    ws.kind === "agency"
      ? await Promise.all([
          count(() => api<{ items: { active: boolean }[] }>(`${base}/clients`).then((r) => r.items.filter((c) => c.active).length)).then((v) => ["/clients", v, t("clients")] as const),
          count(openCases).then((v) => ["/cases", v, t("openCases")] as const),
          count(unread).then((v) => ["/notifications", v, t("unread")] as const),
        ])
      : await Promise.all([
          count(() => api<{ count: number }>(`${base}/reports/overdue`).then((r) => r.count)).then((v) => ["/reports/overdue", v, t("overdue")] as const),
          count(() => api<{ count: number }>(`${base}/reports/expiring?withinDays=30`).then((r) => r.count)).then((v) => ["/reports/expiring", v, t("expiring")] as const),
          count(() => api<{ count: number }>(`${base}/reports/missing`).then((r) => r.count)).then((v) => ["/reports/missing", v, t("missing")] as const),
          count(openCases).then((v) => ["/cases", v, t("openCases")] as const),
          count(unread).then((v) => ["/notifications", v, t("unread")] as const),
        ]);

  // Today's work, for the parts this role may see (M14.1).
  const d = ws.kind === "company" ? await api<Dashboard>(`${base}/dashboard`) : {};
  const work: [string, number | string, string][] = [
    ...(d.requests ? [["/requests", d.requests.open, t("dashRequests", { urgent: d.requests.urgent })] as [string, number, string]] : []),
    ...(d.leave ? [["/leave", d.leave.pending, t("dashLeave", { away: d.leave.awayToday })] as [string, number, string]] : []),
    ...(d.attendance ? [["/attendance", d.attendance.unapprovedLastMonth, t("dashAttendance", { n: d.attendance.clockedIn })] as [string, number, string]] : []),
    ...(d.payroll ? [["/payroll", t(`dashPayroll_${d.payroll.state}`), t("dashPayrollMonth", { month: d.payroll.month })] as [string, string, string]] : []),
    ...(d.people ? [["/employees", d.people.active, t("dashPeople", { n: d.people.joinedThisMonth })] as [string, number, string]] : []),
  ];

  return (
    <>
      <h1>{ws.name}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      {ws.kind === "company" ? <GettingStarted t={t} role={ws.role} base={base} /> : null}
      {/* M16.1: anyone signed in can keep their own and their family's documents apart from their employer. */}
      <form method="post" action="/auth/personal">
        <button className="secondary">{t("openPersonalSpace")}</button> <span className="help">{t("personalSpaceHint")}</span>
      </form>
      <Cards>
        {cards.map(([href, value, label]) => (
          <Card key={href} href={href} value={value} label={label} />
        ))}
      </Cards>
      {work.length ? (
        <>
          <h2>{t("dashWork")}</h2>
          <Cards>
            {work.map(([href, value, label]) => (
              <Card key={href} href={href} value={value} label={label} />
            ))}
          </Cards>
        </>
      ) : null}
    </>
  );
}
