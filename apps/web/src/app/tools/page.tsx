import { TOOLS, isReleased } from "@saqrih/calculations";
import { getT } from "@/i18n/server";
import { config } from "@/lib/server";
import s from "./tools.module.css";

export const metadata = { title: "Free tools · Saqrih One" };

export default async function ToolsIndex() {
  const { t } = await getT();
  return (
    <>
      <h1>{t("freeTools")}</h1>
      <p className="help">{t("toolsIntro")}</p>
      <ul className={s.grid}>
        {TOOLS.map((tool) => {
          const released = isReleased(tool.rule);
          const open = released || config.draftToolsPreview;
          return (
            <li key={tool.id} className={s.tile}>
              <h2>{open ? <a href={`/tools/${tool.id}`}>{tool.rule.title}</a> : tool.rule.title}</h2>
              <span className={`${s.badge} ${released ? s.ready : s.draft}`}>
                {!released ? t("draftTool") : tool.rule.status === "general" ? t("generalTool") : t("checkedTool")}
              </span>
              <p lang="en" dir="ltr">
                {tool.summary}
              </p>
              {open ? null : <p className="help">{t("awaitingReview")}</p>}
            </li>
          );
        })}
      </ul>
      <h2>
        <a href="/tools/wps-check">{t("wpsChecker")}</a>
      </h2>
      <p className="help">{t("wpsIntro")}</p>
    </>
  );
}
