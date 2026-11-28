import type { MessageKey } from "@/i18n/messages";
import { can } from "@/lib/permissions";
import { ApiError, api } from "@/lib/server";
import s from "./ui.module.css";

type T = (key: MessageKey, vars?: Record<string, string | number>) => string;
interface Step { key: MessageKey; href: string; done: boolean; optional?: boolean }

/** How many items the list has; null when this role may not read it (the step is not offered). */
async function count(path: string): Promise<number | null> {
  try {
    return (await api<{ items: unknown[] }>(path)).items.length;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return null;
    throw e;
  }
}

/**
 * "Getting started" for a company workspace: the first steps of a new signup, each linked to the page
 * that does it and ticked from real data. Only steps this role can take are listed, and the card
 * disappears once the required steps are done, so established companies never see it.
 */
export async function GettingStarted({ t, role, base }: { t: T; role: string; base: string }) {
  const [employees, documents, members, delegations] = await Promise.all([
    can(role, "employee.write") ? count(`${base}/employees?limit=1`).then((n) => (n === null ? null : n > 0)) : null,
    can(role, "document.write") ? count(`${base}/documents?limit=1`).then((n) => (n === null ? null : n > 0)) : null,
    // The admin who signed up is the first member; a second (even invited) means a colleague was asked.
    can(role, "member.invite") ? count(`${base}/members`).then((n) => (n === null ? null : n > 1)) : null,
    can(role, "delegation.manage") ? count(`${base}/delegations`).then((n) => (n === null ? null : n > 0)) : null,
  ]);
  const steps: Step[] = [];
  if (employees !== null) steps.push({ key: "gsEmployees", href: employees ? "/employees" : "/imports", done: employees });
  if (documents !== null) steps.push({ key: "gsDocuments", href: "/employees", done: documents }); // added from each employee's page
  if (members !== null) steps.push({ key: "gsInvite", href: "/settings/members", done: members });
  if (delegations !== null) steps.push({ key: "gsAgency", href: "/settings/delegations", done: delegations, optional: true });
  const required = steps.filter((x) => !x.optional);
  if (required.length === 0 || required.every((x) => x.done)) return null;
  const done = steps.filter((x) => x.done).length;
  return (
    <section className={s.onboarding} aria-labelledby="getting-started">
      <h2 id="getting-started">{t("gettingStarted")}</h2>
      <p className={s.muted}>{t("gsProgress", { done, total: steps.length })}</p>
      <ol className={s.steps}>
        {steps.map((x) => (
          <li key={x.key} data-done={x.done ? "true" : "false"}>
            <span aria-hidden="true" className={s.stepIcon}>
              {x.done ? "✓" : "○"}
            </span>
            {x.done ? (
              <span>{t(x.key)}</span>
            ) : (
              <a href={x.href}>{t(x.key)}</a>
            )}{" "}
            <span className={s.muted}>· {x.done ? t("done") : t("todo")}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
