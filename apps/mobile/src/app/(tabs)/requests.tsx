import { router } from "expo-router";
import { useLoad, useSession } from "@/lib/session";
import type { StaffRequest } from "@/lib/types";
import { Button, LinkCard, Loaded, P, Screen, dateText, qatarDay } from "@/lib/ui";

export default function Requests() {
  const { t, lang } = useSession();
  const list = useLoad<{ items: StaffRequest[] }>("/self/requests");
  return (
    <Screen title={t("myRequests")} onRefresh={list.reload}>
      <Button label={t("requestNew")} onPress={() => router.push("/request/new")} />
      <Loaded from={list}>
        {(v) => (
          <>
            {v.items.length === 0 ? <P>{t("noItems")}</P> : null}
            {v.items.map((r) => (
              <LinkCard key={r.id} title={`${t(`request_${r.type}`)}${r.urgent ? ` · ${t("requestUrgent")}` : ""}`} detail={dateText(qatarDay(r.createdAt), lang)} href={`/request/${r.id}`}>
                <P>{t(`requestStatus_${r.status}`)}</P>
              </LinkCard>
            ))}
          </>
        )}
      </Loaded>
    </Screen>
  );
}
