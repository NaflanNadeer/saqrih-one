import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { type Picked, useAction, useLoad, useSession } from "@/lib/session";
import type { SelfView } from "@/lib/types";
import { Button, Card, DateField, ErrorText, ExpiryText, Field, FileField, H2, Loaded, P, Screen, dateText, today } from "@/lib/ui";

/** One document: when it expires, and reporting a renewal for HR to check. */
export default function Document() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t, lang, call, upload } = useSession();
  const me = useLoad<SelfView>("/self");
  const { busy, error, run } = useAction();
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<Picked | null>(null);
  const d = me.data?.documents.find((x) => x.id === id);
  // A report stands even if its file then fails: the screen offers the file again.
  const sendFile = async (submission: string) => {
    try {
      if (file) await upload(`/self/renewals/${submission}/file`, file);
      setFile(null);
    } finally {
      await me.reload();
    }
  };
  const report = () =>
    run(async () => sendFile((await call<{ id: string }>(`/self/documents/${id}/renewals`, { newExpiresOn: date, ...(note.trim() ? { note: note.trim() } : {}) })).id));
  return (
    <Screen title={d?.typeName ?? t("documents")} back="/documents" onRefresh={me.reload}>
      <Loaded from={me}>
        {(v) => {
          if (!d) return <P>{t("noItems")}</P>;
          const waiting = d.pendingSubmission;
          const sent = waiting && v.submissions.find((x) => x.id === waiting.id)?.file;
          const last = v.submissions.find((x) => x.documentId === id);
          return (
            <>
              <Card>
                <P>{dateText(d.expiresOn, lang)}</P>
                <ExpiryText expiry={d.expiry} />
              </Card>
              <ErrorText error={error} />
              {waiting ? (
                <Card>
                  <P live>{t("waitingForHr", { date: waiting.newExpiresOn })}</P>
                  {sent ? (
                    <P>{sent.scanStatus === "pending" ? t("fileScanning") : sent.scanStatus === "clean" ? t("fileReady") : t("fileBlocked")}</P>
                  ) : (
                    <>
                      <FileField value={file} onChange={setFile} />
                      {file ? <Button label={t("addFile")} busy={busy} onPress={() => run(() => sendFile(waiting.id))} /> : null}
                    </>
                  )}
                </Card>
              ) : (
                <Card>
                  <H2>{t("reportRenewal")}</H2>
                  {last?.status === "rejected" ? <P>{t("renewalRejectedNote", { type: d.typeName, reason: last.reason ?? "–" })}</P> : null}
                  <DateField label={t("selfNewExpiry")} value={date} onChange={setDate} min={d.expiresOn && d.expiresOn > today() ? d.expiresOn : today()} />
                  <Field label={t("noteOptional")} value={note} onChange={setNote} max={500} />
                  <FileField value={file} onChange={setFile} />
                  <Button label={t("requestSend")} busy={busy} onPress={report} />
                </Card>
              )}
            </>
          );
        }}
      </Loaded>
    </Screen>
  );
}
