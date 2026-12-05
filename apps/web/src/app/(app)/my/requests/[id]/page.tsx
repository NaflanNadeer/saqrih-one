import { notFound } from "next/navigation";
import { RequestThread, type StaffRequestDetail } from "@/components/requests";
import { Denied, Flash, PostForm, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

export default async function MyRequest({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const x = await load(() => api<StaffRequestDetail>(`${base}/self/requests/${id}`));
  if (x.denied) return <Denied t={t} />;
  const back = `/my/requests/${id}`;
  return (
    <Stack>
      <p>
        <a href="/my/requests">← {t("myRequests")}</a>
      </p>
      <h1>{t(`request_${x.data.type}`)}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <RequestThread
        t={t}
        r={x.data}
        action="/actions/self/requestReply"
        back={back}
        extra={
          <PostForm action="/actions/self/requestWithdraw" back={back}>
            <input type="hidden" name="id" value={id} />
            <button className="secondary">{t("leaveWithdraw")}</button>
          </PostForm>
        }
      />
    </Stack>
  );
}
