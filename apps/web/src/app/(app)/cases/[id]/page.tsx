import { CASE_TRANSITIONS, type CaseStatus } from "@saqrih/types";
import { notFound } from "next/navigation";
import { Flash, Muted, PostForm, Row, Stack, ui } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface CaseDetail {
  id: string;
  refNo: string;
  title: string;
  serviceType: string;
  status: CaseStatus;
  clientOrgId: string;
  agencyOrgId: string | null;
  documentId: string | null;
  dueOn: string | null;
  version: number;
  closedAt: string | null;
  agencyAccessActive: boolean | null;
  checklist: { id: string; label: string; done: boolean }[];
  events: { id: string; kind: string; visibility: "internal" | "shared"; actorOrgId: string; payload: Record<string, unknown>; createdAt: string }[];
  quotes: { id: string; agencyFee: number; governmentFee: number; total: number; status: string; note: string | null }[];
}

function describe(e: CaseDetail["events"][number]): string {
  const p = e.payload;
  if (e.kind === "comment") return String(p.body ?? "");
  if (e.kind === "status") return `${String(p.from).replace(/_/g, " ")} → ${String(p.to).replace(/_/g, " ")}${p.note ? `: ${p.note}` : ""}${p.reason ? ` (${String(p.reason).replace(/_/g, " ")})` : ""}`;
  if (e.kind === "quote_sent") return `QAR ${p.agencyFee} + ${p.governmentFee}`;
  if (e.kind === "checklist") return `${p.label}: ${p.done ? "✓" : "○"}`;
  if (e.kind === "document_renewed") return `→ ${p.newExpiresOn}`;
  return "";
}

export default async function CasePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { ws, base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => api<CaseDetail>(`${base}/cases/${id}`));
  if (r.denied) return <p>{t("denied")}</p>;
  const c = r.data;
  const back = `/cases/${c.id}`;
  const isHandler = (c.agencyOrgId ?? c.clientOrgId) === ws.orgId;
  const isClient = c.clientOrgId === ws.orgId && c.agencyOrgId !== null;
  const openQuote = c.quotes.find((x) => x.status === "sent");
  // The client may only cancel an agency case once that agency's access has ended (API rule).
  const moves = isHandler ? CASE_TRANSITIONS[c.status] : isClient && !c.closedAt && c.agencyAccessActive === false ? (["cancelled"] as const) : [];

  return (
    <Stack>
      <p>
        <a href="/cases">← {t("cases")}</a>
      </p>
      <h1>
        {c.refNo} · {c.title}
      </h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <p>
        <strong>{c.status.replace(/_/g, " ")}</strong> · {c.serviceType.replace(/_/g, " ")}
        {c.dueOn ? ` · ${t("dueOn")} ${c.dueOn}` : ""}
        <br />
        <Muted>{t("internalStatusNote")}</Muted>
      </p>

      {moves.length > 0 ? (
        <PostForm action="/actions/cases/status" back={back}>
          <input type="hidden" name="caseId" value={c.id} />
          <input type="hidden" name="version" value={c.version} />
          <Row>
            <label>
              {t("moveTo")}
              <select name="status">
                {moves.map((m) => (
                  <option key={m} value={m}>
                    {m.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </label>
            {isHandler && c.documentId && c.status === "submitted" ? (
              <label>
                {t("newExpiry")}
                <input type="date" name="newExpiresOn" />
              </label>
            ) : null}
            <button>{t("moveTo")}</button>
          </Row>
        </PostForm>
      ) : null}

      <section>
        <h2>{t("checklist")}</h2>
        <ul>
          {c.checklist.map((i) => (
            <li key={i.id}>
              {isHandler && !c.closedAt ? (
                <PostForm action="/actions/cases/checklist" back={back}>
                  <input type="hidden" name="caseId" value={c.id} />
                  <input type="hidden" name="itemId" value={i.id} />
                  <input type="hidden" name="done" value={i.done ? "false" : "true"} />
                  <button className="secondary" aria-pressed={i.done}>
                    {i.done ? "✓" : "○"} {i.label}
                  </button>
                </PostForm>
              ) : (
                <span>
                  {i.done ? "✓" : "○"} {i.label}
                </span>
              )}
            </li>
          ))}
        </ul>
      </section>

      {c.agencyOrgId ? (
        <section>
          <h2>{t("quotes")}</h2>
          <ul>
            {c.quotes.map((x) => (
              <li key={x.id}>
                QAR {x.agencyFee.toFixed(2)} ({t("agencyFee")}) + {x.governmentFee.toFixed(2)} ({t("governmentFee")}) = <strong>{x.total.toFixed(2)}</strong> · {x.status}
              </li>
            ))}
          </ul>
          {isClient && openQuote && !c.closedAt ? (
            <PostForm action="/actions/cases/decision" back={back}>
              <input type="hidden" name="caseId" value={c.id} />
              <input type="hidden" name="quoteId" value={openQuote.id} />
              <Row>
                <button name="decision" value="approved">{t("approve")}</button>
                <button name="decision" value="rejected" className="danger">{t("reject")}</button>
              </Row>
            </PostForm>
          ) : null}
          {isHandler && !c.closedAt ? (
            <PostForm action="/actions/cases/quote" back={back}>
              <input type="hidden" name="caseId" value={c.id} />
              <Row>
                <label>
                  {t("agencyFee")}
                  <input type="number" name="agencyFee" min="0" step="0.01" required />
                </label>
                <label>
                  {t("governmentFee")}
                  <input type="number" name="governmentFee" min="0" step="0.01" required />
                </label>
                <button>{t("sendQuote")}</button>
              </Row>
            </PostForm>
          ) : null}
        </section>
      ) : null}

      <section>
        <h2>{t("timeline")}</h2>
        <ol className={ui.timeline}>
          {c.events.map((e) => (
            <li key={e.id} className={e.visibility === "internal" ? ui.internal : undefined}>
              <Muted>
                {new Date(e.createdAt).toISOString().replace("T", " ").slice(0, 16)} · {e.kind.replace(/_/g, " ")}
                {e.visibility === "internal" ? ` · ${t("internalNote")}` : ""}
              </Muted>
              <div>{describe(e)}</div>
            </li>
          ))}
        </ol>
        <PostForm action="/actions/cases/comment" back={back}>
          <input type="hidden" name="caseId" value={c.id} />
          <label>
            {t("comment")}
            <textarea name="body" required maxLength={4000} />
          </label>
          {isHandler ? (
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 400 }}>
              <input type="checkbox" name="internal" value="true" style={{ minHeight: 24 }} /> {t("internalNote")}
            </label>
          ) : null}
          <p>
            <button>{t("addComment")}</button>
          </p>
        </PostForm>
      </section>
    </Stack>
  );
}
