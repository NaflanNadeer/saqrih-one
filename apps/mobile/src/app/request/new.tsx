import { STAFF_REQUEST_TYPES } from "@saqrih/types";
import { router } from "expo-router";
import { useState } from "react";
import { type Picked, useAction, useSession } from "@/lib/session";
import type { RequestType } from "@/lib/types";
import { Button, Check, Choice, ErrorText, Field, FileField, Screen } from "@/lib/ui";

export default function NewRequest() {
  const { t, call, upload } = useSession();
  const { busy, error, run } = useAction();
  const [type, setType] = useState<RequestType>(STAFF_REQUEST_TYPES[0]);
  const [text, setText] = useState("");
  const [urgent, setUrgent] = useState(false);
  const [file, setFile] = useState<Picked | null>(null);
  const send = () =>
    run(async () => {
      const r = await call<{ id: string }>("/self/requests", { type, text: text.trim(), urgent });
      // The request stands even if the file fails; its own page says so and offers the file again.
      const failed = file ? await upload(`/self/requests/${r.id}/files`, file).then(() => "", (e: Error) => e.message) : "";
      router.replace(`/request/${r.id}${failed ? `?failed=${encodeURIComponent(failed)}` : ""}`);
    });
  return (
    <Screen title={t("requestNew")} back="/requests">
      <Choice label={t("requestWhat")} value={type} onChange={setType} options={STAFF_REQUEST_TYPES.map((x) => ({ value: x, label: t(`request_${x}`) }))} />
      <Field label={t("requestDetails")} value={text} onChange={setText} multiline max={2000} />
      <FileField value={file} onChange={setFile} />
      <Check label={t("requestUrgent")} value={urgent} onChange={setUrgent} />
      <ErrorText error={error} />
      <Button label={t("requestSend")} busy={busy} onPress={send} />
    </Screen>
  );
}
