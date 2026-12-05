import { useAction, useSession } from "@/lib/session";
import { Button, Card, Choice, ErrorText, LinkCard, Muted, P, Screen } from "@/lib/ui";

export default function Profile() {
  const { t, lang, setLang, name, workspace, employers, switchTo, signOut } = useSession();
  const { busy, error, run } = useAction();
  return (
    <Screen title={t("m_profile")}>
      <Card>
        <P>{name}</P>
        <Muted>{workspace?.name}</Muted>
      </Card>
      <ErrorText error={error} />
      {workspace && employers.length > 1 ? (
        <Choice label={t("workspace")} value={workspace.orgId} onChange={(id) => void run(() => switchTo(id))} options={employers.map((w) => ({ value: w.orgId, label: w.name }))} />
      ) : null}
      <Choice label={t("language")} value={lang} onChange={setLang} options={[{ value: "en", label: "English" }, { value: "ar", label: "العربية" }]} />
      <LinkCard title={t("notifications")} href="/notifications" />
      <Button secondary label={t("signOut")} busy={busy} onPress={() => run(signOut)} />
    </Screen>
  );
}
