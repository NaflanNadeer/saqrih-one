import { Denied, Empty, Flash, PostForm, Row } from "@/components/ui";
import { getT } from "@/i18n/server";
import { can } from "@/lib/permissions";
import { api, load, requireWorkspace } from "@/lib/server";

interface Requirement { id: string; typeId: string; typeName: string; subject: string; active: boolean }
interface DocType { id: string; name: string; subject: string }

export default async function Requirements({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base, ws } = await requireWorkspace();
  const manage = can(ws.role, "compliance.manage");
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => Promise.all([api<{ items: Requirement[] }>(`${base}/document-requirements`), api<{ items: DocType[] }>(`${base}/document-types`)]));
  if (r.denied) return <Denied t={t} />;
  const [reqs, types] = r.data;
  const used = new Set(reqs.items.map((x) => x.typeId));
  return (
    <>
      <h1>{t("requirements")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      {reqs.items.length === 0 ? (
        <Empty t={t} />
      ) : (
        <ul>
          {reqs.items.map((x) => (
            <li key={x.id}>
              {manage ? (
              <PostForm action="/actions/requirements/toggle" back="/settings/requirements">
                <input type="hidden" name="id" value={x.id} />
                <input type="hidden" name="active" value={x.active ? "false" : "true"} />
                <Row>
                  <span>
                    {x.active ? "✓" : "–"} {x.typeName} ({x.subject})
                  </span>
                  <button className="secondary">{x.active ? t("inactive") : t("active")}</button>
                </Row>
              </PostForm>
              ) : (
                <span>
                  {x.active ? "✓" : "–"} {x.typeName} ({x.subject})
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {manage ? (
      <PostForm action="/actions/requirements/add" back="/settings/requirements">
        <Row>
          <label>
            {t("type")}
            <select name="typeId">
              {types.items
                .filter((x) => !used.has(x.id))
                .map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} ({x.subject})
                  </option>
                ))}
            </select>
          </label>
          <button>{t("add")}</button>
        </Row>
      </PostForm>
      ) : null}
    </>
  );
}
