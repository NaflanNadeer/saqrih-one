import { Denied, Flash, Row, ui } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Batch { id: string; status: string; fileName: string | null; rowCount: number; createdAt: string }

export default async function Imports({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t, label } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ items: Batch[] }>(`${base}/employee-imports`));
  if (r.denied) return <Denied t={t} />;
  return (
    <>
      <h1>{t("imports")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <p className="help">{t("importHelp")}</p>
      <p>
        <a href="/imports/template.csv" download>
          {t("downloadTemplate")}
        </a>
      </p>
      <form method="post" action="/actions/imports/upload" encType="multipart/form-data">
        <input type="hidden" name="back" value="/imports" />
        <Row>
          <label>
            {t("uploadFile")}
            <input type="file" name="file" required accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" />
          </label>
          <button>{t("upload")}</button>
        </Row>
      </form>
      <h2>{t("imports")}</h2>
      {r.data.items.length === 0 ? (
        <p className={ui.empty}>{t("noImports")}</p>
      ) : (
        <ul>
          {r.data.items.map((b) => (
            <li key={b.id}>
              <a href={`/imports/${b.id}`}>{b.fileName ?? b.id}</a> · {b.rowCount} · {label("importStatus", b.status)} · {b.createdAt.slice(0, 10)}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
