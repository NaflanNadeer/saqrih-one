import type { ReactNode } from "react";
import { DemoBanner, PostForm } from "@/components/ui";
import { getT } from "@/i18n/server";
import { siteCopy } from "@/i18n/site";
import { config } from "@/lib/server";
import s from "./site.module.css";

/** M17.1: the public website's shell. No session needed; nothing is stored but the language choice. */
export default async function SiteLayout({ children }: { children: ReactNode }) {
  const { t, lang } = await getT();
  const c = siteCopy(lang);
  return (
    <div className={s.shell}>
      <a className="skip-link" href="#main">{t("skipToContent")}</a>
      {config.demo ? <DemoBanner t={t} /> : null}
      <header className={s.header}>
        <a className={s.brand} href="/">{t("appName")}</a>
        <nav className={s.nav} aria-label={t("appName")}>
          <a href="/product">{c.nav.product}</a>
          <a href="/pricing">{c.nav.pricing}</a>
          <a href="/tools">{c.nav.tools}</a>
          <a href="/security">{c.nav.security}</a>
          <a href="/help">{c.nav.help}</a>
          <a href="/contact">{c.nav.contact}</a>
          <a href="/sign-in">{c.nav.signIn}</a>
        </nav>
        <PostForm action="/prefs/lang" back="/">
          <input type="hidden" name="lang" value={lang === "ar" ? "en" : "ar"} />
          <button className="secondary" lang={lang === "ar" ? "en" : "ar"}>{lang === "ar" ? "English" : "العربية"}</button>
        </PostForm>
        <a className="button" href="/signup">{c.nav.start}</a>
      </header>
      <main id="main" className={s.main}>{children}</main>
      <footer className={s.footer}>
        <p>© {new Date().getFullYear()} {c.footer.rights}</p>
        <a href="/guides">{c.footer.guides}</a>
        <a href="/updates">{c.footer.updates}</a>
        <a href="/terms">{c.footer.terms}</a>
        <a href="/privacy">{c.footer.privacy}</a>
        <a href="/security">{c.footer.security}</a>
        <a href="/contact">{c.footer.contact}</a>
      </footer>
    </div>
  );
}
