import { isMessageKey } from "@saqrih/i18n";
import type { Href } from "expo-router";
import { type T, useAction, useLoad, useSession } from "@/lib/session";
import type { Notes } from "@/lib/types";
import { Button, ErrorText, LinkCard, Loaded, P, Screen, dateText, qatarDay } from "@/lib/ui";

/** The notifications a worker can get, in the same words as the website. */
function read(n: Notes["items"][number], t: T): { label: string; href: Href } {
  const v = (k: string) => String(n.data[k] ?? "");
  const word = (key: string, or: string) => (isMessageKey(key) ? t(key) : or);
  if (n.kind === "renewal.reviewed") {
    return {
      label: n.data.status === "accepted" ? t("renewalAcceptedNote", { type: v("documentType"), date: v("newExpiresOn") }) : t("renewalRejectedNote", { type: v("documentType"), reason: v("reason") }),
      href: "/documents",
    };
  }
  if (n.kind === "leave.decided") {
    const key = n.data.status === "approved" ? "leaveApprovedNote" : n.data.status === "rejected" ? "leaveRejectedNote" : "leaveCancelledNote";
    return { label: t(key, { from: v("startsOn"), to: v("endsOn") }), href: "/leave" };
  }
  if (n.kind === "request.update") {
    return { label: `${t("requestNote", { what: word(`request_${v("type")}`, v("type")) })} (${word(`requestStatus_${v("status")}`, v("status"))})`, href: `/request/${v("requestId")}` };
  }
  return { label: `${v("typeName")} · ${v("expiresOn")}`, href: "/documents" };
}

export default function Notifications() {
  const { t, lang, call } = useSession();
  const list = useLoad<Notes>("/notifications?limit=100");
  const { busy, error, run } = useAction();
  const markRead = (id: string) =>
    run(async () => {
      await call(`/notifications/${id}/read`, undefined, "POST");
      await list.reload();
    });
  return (
    <Screen title={t("notifications")} back="/" onRefresh={list.reload}>
      <ErrorText error={error} />
      <Loaded from={list}>
        {(v) => (
          <>
            {v.items.length === 0 ? <P>{t("noItems")}</P> : null}
            {v.items.flatMap((n) => {
              const { label, href } = read(n, t);
              return [
                <LinkCard key={n.id} title={n.readAt ? label : `● ${label}`} detail={dateText(qatarDay(n.createdAt), lang)} href={href} />,
                n.readAt ? null : <Button key={`${n.id}r`} secondary label={t("markRead")} hint={label} busy={busy} onPress={() => markRead(n.id)} />,
              ];
            })}
          </>
        )}
      </Loaded>
    </Screen>
  );
}
