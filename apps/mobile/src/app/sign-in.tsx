import { useEffect, useState } from "react";
import { type Person, demoPeople } from "@/lib/platform";
import { useAction, useSession } from "@/lib/session";
import { Button, Card, ErrorText, H2, LinkCard, P, Screen } from "@/lib/ui";

export default function SignIn() {
  const { t, lang, setLang, signIn } = useSession();
  const { busy, error, run } = useAction();
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => void demoPeople?.().then(setPeople), []);
  return (
    <Screen title="Saqrih One">
      <P>{t("m_welcome")}</P>
      <ErrorText error={error} />
      {demoPeople ? (
        <Card>
          <H2>{t("m_demo")}</H2>
          {people.map((p) => (
            <Button key={p.userId} label={p.name} busy={busy} onPress={() => run(() => signIn(p))} />
          ))}
        </Card>
      ) : (
        <Button label={t("signIn")} busy={busy} onPress={() => run(() => signIn())} />
      )}
      <Button secondary label={lang === "ar" ? "English" : "العربية"} onPress={() => setLang(lang === "ar" ? "en" : "ar")} />
      <LinkCard title={t("freeTools")} detail={t("m_toolsHelp")} href="/tools" />
    </Screen>
  );
}
