import { LEAVE_TYPES } from "@saqrih/types";
import { useState } from "react";
import { useAction, useLoad, useSession } from "@/lib/session";
import type { LeaveType, LeaveView } from "@/lib/types";
import { Button, Card, Choice, DateField, ErrorText, Field, H2, Loaded, Muted, P, Screen, dateText } from "@/lib/ui";

export default function Leave() {
  const { t, lang, call } = useSession();
  const leave = useLoad<LeaveView>("/self/leave");
  const { busy, error, run } = useAction();
  const [type, setType] = useState<LeaveType>("annual");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const ask = () =>
    run(async () => {
      await call("/self/leave", { type, startsOn: from, endsOn: to, ...(note.trim() ? { note: note.trim() } : {}) });
      setFrom("");
      setTo("");
      setNote("");
      await leave.reload();
    });
  const withdraw = (id: string) =>
    run(async () => {
      await call(`/self/leave/${id}/cancel`, undefined, "POST");
      await leave.reload();
    });
  return (
    <Screen title={t("myLeave")} back="/services" onRefresh={leave.reload}>
      <Loaded from={leave}>
        {(v) => (
          <>
            <P>{v.balance === null ? t("leaveNoBalance") : t("leaveBalance", { n: v.balance })}</P>
            <Card>
              <H2>{t("leaveAsk")}</H2>
              <Muted>{t("leavePrivacy")}</Muted>
              <Choice label={t("leaveType")} value={type} onChange={setType} options={LEAVE_TYPES.map((x) => ({ value: x, label: t(`leave_${x}`) }))} />
              <DateField label={t("leaveFrom")} value={from} onChange={setFrom} />
              <DateField label={t("leaveTo")} value={to} onChange={setTo} min={from || undefined} />
              <Field label={t("leaveNote")} value={note} onChange={setNote} max={500} />
              <ErrorText error={error} />
              <Button label={t("requestSend")} busy={busy} onPress={ask} />
            </Card>
            <H2>{t("leaveHistory")}</H2>
            {v.items.length === 0 ? <P>{t("noItems")}</P> : null}
            {v.items.map((l) => (
              <Card key={l.id}>
                <P>{`${t(`leave_${l.type}`)} · ${t(`leaveStatus_${l.status}`)}`}</P>
                <Muted>{`${dateText(l.startsOn, lang)} – ${dateText(l.endsOn, lang)} · ${t("leaveDays")}: ${l.days}`}</Muted>
                {l.reason ? <P>{l.reason}</P> : null}
                {l.status === "pending" ? <Button secondary label={t("leaveWithdraw")} hint={dateText(l.startsOn, lang)} busy={busy} onPress={() => withdraw(l.id)} /> : null}
              </Card>
            ))}
          </>
        )}
      </Loaded>
    </Screen>
  );
}
