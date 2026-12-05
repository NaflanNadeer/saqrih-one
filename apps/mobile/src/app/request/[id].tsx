import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ApiError, type Picked, useAction, useLoad, useSession } from "@/lib/session";
import type { StaffRequestDetail } from "@/lib/types";
import { Button, Card, ErrorText, Field, FileField, H2, Loaded, Muted, P, Screen, dateText, qatarDay } from "@/lib/ui";

export default function Request() {
  const { id, failed } = useLocalSearchParams<{ id: string; failed?: string }>();
  const { t, lang, call, upload, open } = useSession();
  const path = `/self/requests/${id}`;
  const r = useLoad<StaffRequestDetail>(path);
  const { busy, error, run } = useAction();
  const [text, setText] = useState("");
  const [file, setFile] = useState<Picked | null>(null);
  const reply = () =>
    run(async () => {
      if (!file && !text.trim()) throw new ApiError(400, "invalid_body");
      if (file) await upload(`${path}/files`, file);
      setFile(null);
      if (text.trim()) await call(`${path}/comments`, { text: text.trim() });
      setText("");
      await r.reload();
    });
  const withdraw = () =>
    run(async () => {
      await call(`${path}/withdraw`, undefined, "POST");
      await r.reload();
    });
  return (
    <Screen title={r.data ? t(`request_${r.data.type}`) : t("request")} back="/requests" onRefresh={r.reload}>
      <ErrorText error={error ?? (failed ? new Error(failed) : null)} />
      <Loaded from={r}>
        {(v) => (
          <>
            <P live>{`${t(`requestStatus_${v.status}`)}${v.urgent ? ` · ${t("requestUrgent")}` : ""}${v.dueOn ? ` · ${t("requestDue", { date: v.dueOn })}` : ""}`}</P>
            {v.events.map((e, i) => (
              <Card key={i}>
                <Muted>{`${e.fromWorker ? t("m_you") : t("requestHr")} · ${dateText(qatarDay(e.createdAt), lang)}${e.status ? ` · ${t(`requestStatus_${e.status}`)}` : ""}`}</Muted>
                {e.text ? <P>{e.text}</P> : null}
              </Card>
            ))}
            {v.files.length ? <H2>{t("requestFiles")}</H2> : null}
            {v.files.map((f) =>
              f.scanStatus === "clean" ? (
                <Button key={f.id} secondary label={f.fileName ?? t("viewFile")} onPress={() => run(() => open(`${path}/files/${f.id}`, f.fileName ?? "file"))} />
              ) : (
                <P key={f.id}>{`${f.fileName ?? t("viewFile")} · ${f.scanStatus === "pending" ? t("fileScanning") : t("fileBlocked")}`}</P>
              ),
            )}
            {v.status === "open" || v.status === "in_progress" ? (
              <Card>
                <H2>{t("requestReply")}</H2>
                <Field label={t("comment")} value={text} onChange={setText} multiline max={2000} />
                <FileField value={file} onChange={setFile} />
                <Button label={t("requestSend")} busy={busy} onPress={reply} />
                <Button secondary label={t("leaveWithdraw")} busy={busy} onPress={withdraw} />
              </Card>
            ) : null}
          </>
        )}
      </Loaded>
    </Screen>
  );
}
