import { useLoad, useSession } from "@/lib/session";
import type { SelfView } from "@/lib/types";
import { ExpiryText, LinkCard, Loaded, Muted, P, Screen, dateText } from "@/lib/ui";

export default function Documents() {
  const { t, lang } = useSession();
  const me = useLoad<SelfView>("/self");
  return (
    <Screen title={t("myDocuments")} onRefresh={me.reload}>
      <Muted>{t("m_documentsHelp")}</Muted>
      <Loaded from={me}>
        {(v) => (
          <>
            {v.documents.length === 0 ? <P>{t("noItems")}</P> : null}
            {v.documents.map((d) => (
              <LinkCard key={d.id} title={d.typeName} detail={dateText(d.expiresOn, lang)} href={`/document/${d.id}`}>
                <ExpiryText expiry={d.expiry} />
                {d.pendingSubmission ? <Muted>{t("waitingForHr", { date: d.pendingSubmission.newExpiresOn })}</Muted> : null}
              </LinkCard>
            ))}
          </>
        )}
      </Loaded>
    </Screen>
  );
}
