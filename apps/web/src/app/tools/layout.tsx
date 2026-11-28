import type { ReactNode } from "react";
import { DemoBanner, PostForm } from "@/components/ui";
import { getT } from "@/i18n/server";
import { config } from "@/lib/server";
import s from "./tools.module.css";

/** The public shell for the free tools: no session, no API calls, nothing stored (M7). */
export default async function ToolsLayout({ children }: { children: ReactNode }) {
  const { t, lang } = await getT();
  return (
    <div className={s.shell}>
      <a className="skip-link" href="#main">
        {t("skipToContent")}
      </a>
      {config.demo ? <DemoBanner t={t} /> : null}
      <header className={s.header}>
        <a className={s.brand} href="/tools">
          {t("appName")} · {t("freeTools")}
        </a>
        <PostForm action="/prefs/lang" back="/tools">
          <input type="hidden" name="lang" value={lang === "ar" ? "en" : "ar"} />
          <button className="secondary" lang={lang === "ar" ? "en" : "ar"}>
            {lang === "ar" ? "English" : "العربية"}
          </button>
        </PostForm>
        <a className="button secondary" href="/sign-in">
          {t("signIn")}
        </a>
      </header>
      {lang === "ar" ? (
        <p className={s.note} role="note">
          {t("draftArabic")}
        </p>
      ) : null}
      <main id="main" className={s.main}>
        {children}
      </main>
      <footer className={s.footer}>
        <p>{t("estimateNotice")}</p>
        <p>{t("privacyNote")}</p>
      </footer>
    </div>
  );
}
