import { Denied, Empty, Flash, Muted, PostForm, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { can } from "@/lib/permissions";
import { api, load, requireWorkspace } from "@/lib/server";

interface Announcement {
  id: string; title: string; body: string; needsAck: boolean; mine: boolean; createdAt: string; readAt: string | null;
  withdrawn?: boolean; confirmed?: number; members?: number;
}

/** What the company tells everyone. HR writes here and sees who has confirmed (?readers=<id>). */
export default async function Announcements({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base, ws } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const hr = can(ws.role, "announcement.manage");
  const back = "/announcements";
  const open = hr && /^[0-9a-f-]{36}$/.test(q.readers ?? "") ? q.readers : undefined;
  const r = await load(() =>
    Promise.all([
      api<{ items: Announcement[] }>(`${base}/announcements`),
      open ? api<{ items: { name: string; readAt: string | null }[] }>(`${base}/announcements/${open}/readers`) : { items: [] },
    ]),
  );
  if (r.denied) return <Denied t={t} />;
  const [{ items }, readers] = r.data;
  return (
    <Stack>
      <h1>{t("announcements")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      {hr ? (
        <section>
          <h2>{t("announcementNew")}</h2>
          <PostForm action="/actions/announcements/publish" back={back}>
            <Row>
              <label>
                {t("announcementTitle")}
                <input name="title" required maxLength={150} />
              </label>
              <label>
                {t("announcementText")}
                <textarea name="body" required maxLength={5000} rows={4} />
              </label>
              <label className="check">
                <input type="checkbox" name="needsAck" value="true" /> {t("announcementAsk")}
              </label>
              <button>{t("announcementPublish")}</button>
            </Row>
          </PostForm>
        </section>
      ) : null}
      {items.length === 0 ? <Empty t={t} /> : null}
      {items.map((a) => (
        <section key={a.id}>
          <h2 dir="auto">{a.title}</h2>
          <Muted>
            {new Date(Date.parse(a.createdAt) + 3 * 3_600_000).toISOString().slice(0, 10)}
            {a.withdrawn ? ` · ${t("announcementWithdrawn")}` : ""}
          </Muted>
          <p className="pre-line" dir="auto">
            {a.body}
          </p>
          {a.needsAck && !a.mine && !a.withdrawn ? (
            a.readAt ? (
              <p>{t("announcementConfirmed")}</p>
            ) : (
              <PostForm action="/actions/announcements/read" back={back}>
                <input type="hidden" name="id" value={a.id} />
                <button>{t("announcementConfirm")}</button>
              </PostForm>
            )
          ) : null}
          {hr && a.needsAck ? (
            <p>
              <a href={`${back}?readers=${a.id}`}>{t("announcementCount", { n: a.confirmed ?? 0, of: a.members ?? 0 })}</a>
            </p>
          ) : null}
          {open === a.id ? (
            <ul>
              {readers.items.map((p, i) => (
                <li key={i}>
                  {p.name}: {p.readAt ? t("announcementConfirmed") : t("announcementWaiting")}
                </li>
              ))}
            </ul>
          ) : null}
          {hr && !a.withdrawn ? (
            <PostForm action="/actions/announcements/withdraw" back={back}>
              <input type="hidden" name="id" value={a.id} />
              <button className="secondary" aria-label={`${t("announcementWithdraw")}: ${a.title}`}>
                {t("announcementWithdraw")}
              </button>
            </PostForm>
          ) : null}
        </section>
      ))}
    </Stack>
  );
}
