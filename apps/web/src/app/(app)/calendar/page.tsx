import { DateText, Denied, Empty, Muted, Row } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Item { date: string; kind: "document_expiry" | "case_due"; documentId: string | null; caseId: string | null; title: string; employeeName: string | null }

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Compliance calendar: a 30-day window of document expiries and case due dates, grouped by day. */
export default async function Calendar({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t, lang } = await getT();
  const q = await searchParams;
  const today = iso(Date.now() + 3 * 3_600_000); // Qatar day
  const from = q.from && /^\d{4}-\d{2}-\d{2}$/.test(q.from) && !Number.isNaN(Date.parse(q.from)) ? q.from : today;
  const start = Date.parse(`${from}T00:00:00Z`);
  const to = iso(start + 29 * DAY);
  const r = await load(() => api<{ items: Item[] }>(`${base}/calendar?from=${from}&to=${to}`));
  if (r.denied) return <Denied t={t} />;
  const days = new Map<string, Item[]>();
  for (const i of r.data.items) days.set(i.date, [...(days.get(i.date) ?? []), i]);
  return (
    <>
      <h1>{t("calendar")}</h1>
      <Row>
        <a className="button secondary" href={`/calendar?from=${iso(start - 30 * DAY)}`}>
          ← {t("previous")}
        </a>
        <Muted>
          {from} – {to}
        </Muted>
        <a className="button secondary" href={`/calendar?from=${iso(start + 30 * DAY)}`}>
          {t("next")} →
        </a>
      </Row>
      {days.size === 0 ? (
        <Empty t={t} />
      ) : (
        [...days.entries()].map(([date, items]) => (
          <section key={date}>
            <h2>
              <DateText iso={date} lang={lang} />
            </h2>
            <ul>
              {items.map((i, n) => (
                <li key={n}>
                  {i.kind === "case_due" ? <a href={`/cases/${i.caseId}`}>{i.title}</a> : <a href={`/documents/${i.documentId}`}>{i.title}</a>}
                  {i.employeeName ? ` · ${i.employeeName}` : ""}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </>
  );
}
