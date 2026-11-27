import { notFound } from "next/navigation";
import { type DocumentItem, DocumentTable } from "@/components/documents";
import { Denied, Empty } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

/** An agency's view of one client's documents, within the delegation's scopes (numbers masked). */
export default async function ClientDocuments({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { base } = await requireWorkspace();
  const { t, lang } = await getT();
  const r = await load(() => api<{ items: DocumentItem[] }>(`${base}/clients/${id}/documents?limit=200`));
  return (
    <>
      <p>
        <a href="/clients">← {t("clients")}</a>
      </p>
      <h1>{t("documents")}</h1>
      {r.denied ? <Denied t={t} /> : r.data.items.length === 0 ? <Empty t={t} /> : <DocumentTable items={r.data.items} t={t} lang={lang} />}
    </>
  );
}
