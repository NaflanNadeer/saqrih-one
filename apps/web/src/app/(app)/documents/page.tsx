import { type DocumentItem, DocumentTable } from "@/components/documents";
import { Denied, Empty, Row } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

const FILTERS = ["", "expired", "due", "valid"] as const;

export default async function Documents({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t, lang } = await getT();
  const q = await searchParams;
  const expiry = FILTERS.includes((q.expiry ?? "") as (typeof FILTERS)[number]) ? (q.expiry ?? "") : "";
  const params = new URLSearchParams({ limit: "100" });
  if (expiry) params.set("expiry", expiry);
  if (q.employeeId && /^[0-9a-f-]{36}$/.test(q.employeeId)) params.set("employeeId", q.employeeId);
  const r = await load(() => api<{ items: DocumentItem[] }>(`${base}/documents?${params}`));
  return (
    <>
      <h1>{t("documents")}</h1>
      <Row>
        {FILTERS.map((f) => (
          <a key={f || "all"} className={`button ${f === expiry ? "" : "secondary"}`} aria-current={f === expiry ? "true" : undefined} href={`/documents${f ? `?expiry=${f}` : ""}`}>
            {f ? t(f) : t("all")}
          </a>
        ))}
      </Row>
      <p />
      {r.denied ? <Denied t={t} /> : r.data.items.length === 0 ? <Empty t={t} /> : <DocumentTable items={r.data.items} t={t} lang={lang} linkBase="/documents" />}
    </>
  );
}
