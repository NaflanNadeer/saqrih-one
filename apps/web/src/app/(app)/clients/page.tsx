import { Denied, Empty } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Client { id: string; clientOrgId: string; clientName: string | null; scopes: string[]; active: boolean }

export default async function Clients() {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const r = await load(() => api<{ items: Client[] }>(`${base}/clients`));
  if (r.denied) return <Denied t={t} />;
  return (
    <>
      <h1>{t("clients")}</h1>
      {r.data.items.length === 0 ? (
        <Empty t={t} />
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t("client")}</th>
              <th>{t("scopes")}</th>
              <th>{t("status")}</th>
            </tr>
          </thead>
          <tbody>
            {r.data.items.map((c) => (
              <tr key={c.id}>
                <td>{c.active ? <a href={`/clients/${c.clientOrgId}`}>{c.clientName}</a> : c.clientName}</td>
                <td>{c.scopes.join(", ")}</td>
                <td>{c.active ? `✓ ${t("active")}` : `– ${t("inactive")}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
