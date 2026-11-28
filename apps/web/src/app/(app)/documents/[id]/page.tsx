import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { DateText, ExpiryChip, Flash, Muted, PostForm, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { can } from "@/lib/permissions";
import { api, load, requireWorkspace } from "@/lib/server";

interface Doc {
  id: string;
  typeCode: string;
  employeeId: string | null;
  employeeName: string | null;
  numberMasked: string | null;
  issuedOn: string | null;
  expiresOn: string | null;
  issuingAuthority: string | null;
  expiry: { status: "expired" | "due" | "valid" | "none"; daysLeft: number | null };
  archived: boolean;
  version: number;
}
interface Attachment { id: string; fileName: string | null; contentType: string; sizeBytes: number; scanStatus: string }
interface Reminder { id: string; offsetDays: number; dueOn: string; status: string }

export default async function DocumentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { ws, base } = await requireWorkspace();
  const { t, lang, label } = await getT();
  const q = await searchParams;
  const r = await load(() => api<Doc>(`${base}/documents/${id}`));
  if (r.denied) return <p>{t("denied")}</p>;
  const d = r.data;
  const write = can(ws.role, "document.write") && !d.archived;
  const canReveal = can(ws.role, "document.number.read") && d.numberMasked !== null;
  const canFiles = can(ws.role, "document.file.read");
  // The full number is fetched (and audited) only on an explicit, same-site request: a link from another
  // site cannot make a member reveal it.
  const site = (await headers()).get("sec-fetch-site");
  const revealAllowed = q.reveal === "1" && canReveal && (site === null || site === "same-origin" || site === "none");
  const number = revealAllowed ? (await api<{ number: string | null }>(`${base}/documents/${id}/number`)).number : null;
  const [atts, rems] = await Promise.all([
    api<{ items: Attachment[] }>(`${base}/documents/${id}/attachments`),
    api<{ items: Reminder[] }>(`${base}/documents/${id}/reminders`),
  ]);
  const back = `/documents/${id}`;

  return (
    <Stack>
      <p>
        <a href={d.employeeId ? `/employees/${d.employeeId}` : "/documents"}>← {d.employeeName ?? t("documents")}</a>
      </p>
      <h1>
        {d.typeCode}
        {d.employeeName ? ` · ${d.employeeName}` : ""}
      </h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <p>
        <ExpiryChip t={t} status={d.expiry.status} daysLeft={d.expiry.daysLeft} /> <DateText iso={d.expiresOn} lang={lang} />
      </p>
      <p>
        {t("number")}: <strong>{number ?? d.numberMasked ?? "–"}</strong>{" "}
        {canReveal && !number ? (
          <>
            <a href={`${back}?reveal=1`} rel="nofollow">
              {t("revealNumber")}
            </a>{" "}
            <Muted>{t("revealNote")}</Muted>
          </>
        ) : null}
      </p>

      {write ? (
        <section>
          <h2>{t("edit")}</h2>
          <PostForm action="/actions/documents/update" back={back}>
            <input type="hidden" name="id" value={d.id} />
            <input type="hidden" name="version" value={d.version} />
            <Row>
              <label>
                {t("issuedOn")}
                <input type="date" name="issuedOn" defaultValue={d.issuedOn ?? ""} />
              </label>
              <label>
                {t("expires")}
                <input type="date" name="expiresOn" defaultValue={d.expiresOn ?? ""} />
              </label>
              <label>
                {t("issuingAuthority")}
                <input name="issuingAuthority" maxLength={120} defaultValue={d.issuingAuthority ?? ""} />
              </label>
              <button>{t("save")}</button>
            </Row>
          </PostForm>
          <PostForm action="/actions/documents/archive" back={back}>
            <input type="hidden" name="id" value={d.id} />
            <input type="hidden" name="version" value={d.version} />
            <p>
              <button className="danger">{t("archive")}</button>
            </p>
          </PostForm>
        </section>
      ) : null}

      <section>
        <h2>{t("attachments")}</h2>
        <ul>
          {atts.items.map((a) => (
            <li key={a.id}>
              {a.fileName ?? a.contentType} · {Math.ceil(a.sizeBytes / 1024)} KB ·{" "}
              {a.scanStatus === "clean" && canFiles ? (
                <a href={`/files/${d.id}/${a.id}`}>{t("download")}</a>
              ) : a.scanStatus === "pending" ? (
                <Muted>{t("scanPending")}</Muted>
              ) : (
                <Muted>{a.scanStatus}</Muted>
              )}
            </li>
          ))}
        </ul>
        {write ? (
          <form method="post" action="/actions/documents/attach" encType="multipart/form-data">
            <input type="hidden" name="back" value={back} />
            <input type="hidden" name="id" value={d.id} />
            <Row>
              <label>
                {t("upload")} <Muted>{t("fileTypes")}</Muted>
                <input type="file" name="file" required accept="application/pdf,image/jpeg,image/png" />
              </label>
              <button>{t("upload")}</button>
            </Row>
          </form>
        ) : null}
      </section>

      <section>
        <h2>{t("reminders")}</h2>
        <ul>
          {rems.items.map((x) => (
            <li key={x.id}>
              {x.dueOn} · {x.offsetDays} · {label("reminderStatus", x.status)}
            </li>
          ))}
        </ul>
      </section>
    </Stack>
  );
}
