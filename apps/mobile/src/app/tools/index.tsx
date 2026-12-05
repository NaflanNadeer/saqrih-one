import { TOOLS, isReleased } from "@saqrih/calculations";
import { useSession } from "@/lib/session";
import { LinkCard, Muted, Screen } from "@/lib/ui";

/** The calculators run on the phone: no sign-in, no connection, nothing sent anywhere. */
export default function Tools() {
  const { t, lang } = useSession();
  return (
    <Screen title={t("freeTools")} back="/">
      <Muted>{t("m_toolsHelp")}</Muted>
      {lang === "ar" ? <Muted>{t("englishOnlyNote")}</Muted> : null}
      {TOOLS.filter((x) => isReleased(x.rule)).map((x) => (
        <LinkCard key={x.id} title={x.rule.title} detail={x.summary} href={`/tools/${x.id}`} />
      ))}
    </Screen>
  );
}
