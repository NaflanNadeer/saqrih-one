import { useLoad, useSession } from "@/lib/session";
import type { LeaveView, Notes, SelfView, StaffRequest } from "@/lib/types";
import { ExpiryText, H2, LinkCard, Loaded, P, Screen } from "@/lib/ui";

export default function Home() {
  const { t, workspace } = useSession();
  const me = useLoad<SelfView>("/self");
  const requests = useLoad<{ items: StaffRequest[] }>("/self/requests");
  const leave = useLoad<LeaveView>("/self/leave");
  const notes = useLoad<Notes>("/notifications?limit=1");
  const open = requests.data?.items.filter((r) => r.status === "open" || r.status === "in_progress").length;
  return (
    <Screen title={t("m_home")} onRefresh={() => Promise.all([me.reload(), requests.reload(), leave.reload(), notes.reload()])}>
      <Loaded from={me}>
        {(v) => {
          const attention = v.documents.filter((d) => d.expiry.status === "expired" || d.expiry.status === "due");
          return (
            <>
              <P>{`${v.employee.fullName} · ${workspace?.name}`}</P>
              <H2>{t("m_attention")}</H2>
              {attention.length === 0 ? <P>{t("m_allGood")}</P> : null}
              {attention.map((d) => (
                <LinkCard key={d.id} title={d.typeName} href={`/document/${d.id}`}>
                  <ExpiryText expiry={d.expiry} />
                </LinkCard>
              ))}
            </>
          );
        }}
      </Loaded>
      <H2>{t("m_now")}</H2>
      <LinkCard title={t("notifications")} detail={notes.data ? t("m_unread", { n: notes.data.unread }) : undefined} href="/notifications" />
      <LinkCard title={t("myRequests")} detail={open === undefined ? undefined : t("m_openRequests", { n: open })} href="/requests" />
      <LinkCard title={t("myLeave")} detail={leave.data ? (leave.data.balance === null ? t("leaveNoBalance") : t("leaveBalance", { n: leave.data.balance })) : undefined} href="/leave" />
    </Screen>
  );
}
