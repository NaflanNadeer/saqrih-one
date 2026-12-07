import { ContentFields } from "@/components/content-form";
import { Denied, Empty, Flash, PostForm, Stack } from "@/components/ui";
import type { MessageKey } from "@/i18n/messages";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Item { id: string; kind: string; slug: string; lang: string; title: string; status: string; updatedAt: string }

/** M17.4: Saqrih staff's content: help, FAQs, guides and product updates. */
export default async function PlatformContent({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ items: Item[] }>(`${base}/platform/content`));
  if (r.denied) return <Denied t={t} />;
  return (
    <Stack>
      <h1>{t("content")}</h1>
      <p>{t("contentIntro")}</p>
      <Flash t={t} flash={q.flash} error={q.error} />
      {r.data.items.length === 0 ? <Empty t={t} /> : (
        <table>
          <thead><tr><th scope="col">{t("contentTitle")}</th><th scope="col">{t("contentKind")}</th><th scope="col">{t("contentStatus")}</th><th scope="col">{t("contentUpdated")}</th></tr></thead>
          <tbody>
            {r.data.items.map((i) => (
              <tr key={i.id}>
                <td><a href={`/platform/content/${i.id}`}>{i.title}</a> <span className="normal">({i.lang})</span></td>
                <td>{t(`contentKind_${i.kind}` as MessageKey)}</td>
                <td>{t(`contentStatus_${i.status}` as MessageKey)}</td>
                <td>{i.updatedAt.slice(0, 10)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <section>
        <h2>{t("contentNew")}</h2>
        <PostForm action="/actions/content/create" back="/platform/content">
          <ContentFields t={t} />
          <p><button>{t("contentSaveDraft")}</button></p>
        </PostForm>
      </section>
    </Stack>
  );
}
