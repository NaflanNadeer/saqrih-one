import { notFound } from "next/navigation";
import { ContentFields } from "@/components/content-form";
import { Denied, Flash, PostForm, Row, Stack } from "@/components/ui";
import type { MessageKey } from "@/i18n/messages";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Item { id: string; kind: string; slug: string; lang: string; title: string; summary: string; body: string; sources: string; status: string; version: number }
interface Version { version: number; status: string; title: string; changedAt: string }
const PUBLIC_PATH: Record<string, string> = { help: "/help", faq: "/help/faq", guide: "/guides", update: "/updates" };

/** M17.4: edit, send for review, publish (someone else), archive; and every saved version. */
export default async function ContentItem({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ items: Item[] }>(`${base}/platform/content`));
  if (r.denied) return <Denied t={t} />;
  const item = r.data.items.find((i) => i.id === id);
  if (!item) notFound();
  const versions = (await api<{ items: Version[] }>(`${base}/platform/content/${id}/versions`)).items;
  const back = `/platform/content/${id}`;
  const step = (action: string, label: MessageKey, secondary = false) => (
    <PostForm action="/actions/content/move" back={back}>
      <input type="hidden" name="id" value={id} />
      <button name="action" value={action} className={secondary ? "secondary" : undefined}>{t(label)}</button>
    </PostForm>
  );
  return (
    <Stack>
      <p><a href="/platform/content">← {t("content")}</a></p>
      <h1>{item.title}</h1>
      <p>{t("contentStatus")}: <strong>{t(`contentStatus_${item.status}` as MessageKey)}</strong>{item.status === "published" ? <> · <a href={`${PUBLIC_PATH[item.kind]}/${item.slug}`}>{t("contentView")}</a></> : null}</p>
      <Flash t={t} flash={q.flash} error={q.error} />
      <Row>
        {item.status === "draft" ? step("submit", "contentSubmit") : null}
        {item.status === "in_review" ? step("publish", "contentPublish") : null}
        {item.status !== "archived" ? step("archive", "contentArchive", true) : step("restore", "contentRestore", true)}
      </Row>
      <p className="help">{t("contentReviewHelp")}</p>
      <PostForm action="/actions/content/save" back={back}>
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="version" value={item.version} />
        <ContentFields t={t} v={item} lockKey />
        <p><button>{t("save")}</button></p>
      </PostForm>
      <section>
        <h2>{t("contentVersions")}</h2>
        <ul>{versions.map((v) => <li key={v.version}>{v.version} · {t(`contentStatus_${v.status}` as MessageKey)} · {v.title} · {v.changedAt.slice(0, 16).replace("T", " ")}</li>)}</ul>
      </section>
    </Stack>
  );
}
