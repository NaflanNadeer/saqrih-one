import { Denied, Flash, PostForm, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Person {
  id: string; fullName: string; relationship: string; nationality: string | null; documents: number;
  nextExpiry: { type: string; expiresOn: string; documentId: string } | null;
}
const RELATIONSHIPS = ["self", "spouse", "child", "parent", "sibling", "other"] as const;

/** M16.1: a personal space's home. Each person links to their page, where their documents are added and kept. */
export default async function Family({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t, label } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ items: Person[] }>(`${base}/family`));
  if (r.denied) return <Denied t={t} />;
  const { items } = r.data;
  const back = "/family";
  return (
    <Stack>
      <h1>{t("family")}</h1>
      <p>{t("familyIntro")}</p>
      <Flash t={t} flash={q.flash} error={q.error} />
      {items.length === 0 ? (
        <p>{t("noPeople")}</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th scope="col">{t("personFullName")}</th>
              <th scope="col">{t("relationship")}</th>
              <th scope="col">{t("documentsCount")}</th>
              <th scope="col">{t("nextExpiry")}</th>
              <th scope="col">{t("removePerson")}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((p) => (
              <tr key={p.id}>
                <td><a href={`/employees/${p.id}`}>{p.fullName}</a></td>
                <td>{label("relationship", p.relationship)}</td>
                <td>{p.documents}</td>
                <td>{p.nextExpiry ? <a href={`/documents/${p.nextExpiry.documentId}`}>{p.nextExpiry.expiresOn}</a> : "—"}</td>
                <td>
                  <PostForm action="/actions/family/remove" back={back}>
                    <input type="hidden" name="id" value={p.id} />
                    <button className="secondary" aria-label={`${t("removePerson")}: ${p.fullName}`}>{t("removePerson")}</button>
                  </PostForm>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <section>
        <h2>{t("addPerson")}</h2>
        <PostForm action="/actions/family/add" back={back}>
          <Row>
            <label>
              {t("personFullName")}
              <input name="fullName" required maxLength={200} />
            </label>
            <label>
              {t("relationship")}
              <select name="relationship" defaultValue={items.some((p) => p.relationship === "self") ? "spouse" : "self"}>
                {RELATIONSHIPS.map((k) => (
                  <option key={k} value={k}>{label("relationship", k)}</option>
                ))}
              </select>
            </label>
            <label>
              {t("nationality")}
              <input name="nationality" maxLength={2} pattern="[A-Za-z]{2}" />
            </label>
            <button>{t("add")}</button>
          </Row>
        </PostForm>
      </section>
      <section>
        <h2>{t("yourData")}</h2>
        <p>{t("yourDataIntro")}</p>
        <p><a href="/files/personal-export" download>{t("downloadCopy")}</a></p>
        <h3>{t("deleteSpace")}</h3>
        <p>{t("deleteSpaceHint")}</p>
        <form method="post" action="/auth/personal/delete">
          <label>
            <input type="checkbox" name="confirm" value="yes" required /> {t("deleteSpaceConfirm")}
          </label>
          <button className="danger">{t("deleteSpace")}</button>
        </form>
      </section>
    </Stack>
  );
}
