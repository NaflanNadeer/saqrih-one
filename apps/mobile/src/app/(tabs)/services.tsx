import { useSession } from "@/lib/session";
import { LinkCard, Screen } from "@/lib/ui";

export default function Services() {
  const { t } = useSession();
  return (
    <Screen title={t("m_services")}>
      <LinkCard title={t("myLeave")} href="/leave" />
      <LinkCard title={t("payslips")} href="/payslips" />
      <LinkCard title={t("freeTools")} detail={t("m_toolsHelp")} href="/tools" />
    </Screen>
  );
}
