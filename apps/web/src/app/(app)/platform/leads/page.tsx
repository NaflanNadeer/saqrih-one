import { Denied, Empty, Flash, PostForm, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Lead { id: string; kind: "demo" | "contact"; name: string; email: string; company: string | null; employees: number | null; message: string | null; lang: string; createdAt: string; handledAt: string | null; refCode: string | null }

/** M17.1: Saqrih staff follow up the website's contact and demo requests. */
export default async function PlatformLeads({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const all = q.all === "true";
  const r = await load(() => api<{ items: Lead[] }>(`${base}/platform/leads${all ? "?all=true" : ""}`));
  if (r.denied) return <Denied t={t} />;
  const back = `/platform/leads${all ? "?all=true" : ""}`;
  return (
    <Stack>
      <h1>{t("leads")}</h1>
      <p>{t("leadsIntro")} <a href={all ? "/platform/leads" : "/platform/leads?all=true"}>{t(all ? "leadsOpenOnly" : "leadsAll")}</a></p>
      <Flash t={t} flash={q.flash} error={q.error} />
      {r.data.items.length === 0 ? <Empty t={t} /> : (
        <table>
          <thead><tr><th scope="col">{t("leadWhen")}</th><th scope="col">{t("leadFrom")}</th><th scope="col">{t("leadMessage")}</th><th scope="col">{t("leadHandled")}</th></tr></thead>
          <tbody>
            {r.data.items.map((l) => (
              <tr key={l.id}>
                <td>{l.createdAt.slice(0, 16).replace("T", " ")}<br />{t(l.kind === "demo" ? "leadDemo" : "leadContact")} · {l.lang.toUpperCase()}{l.refCode ? <><br />{t("referralCode")}: {l.refCode}</> : null}</td>
                <td>{l.name}<br /><a href={`mailto:${l.email}`}>{l.email}</a>{l.company ? <><br />{l.company}{l.employees ? ` (${l.employees})` : ""}</> : null}</td>
                <td>{l.message ?? "—"}</td>
                <td>
                  {l.handledAt ? l.handledAt.slice(0, 10) : (
                    <PostForm action="/actions/platform/leadHandled" back={back}>
                      <input type="hidden" name="id" value={l.id} />
                      <button className="secondary" aria-label={`${t("leadMarkHandled")}: ${l.name}`}>{t("leadMarkHandled")}</button>
                    </PostForm>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Stack>
  );
}
