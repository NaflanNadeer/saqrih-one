import { Flash, PostForm } from "@/components/ui";
import { getT } from "@/i18n/server";

/** M16.1: anyone opens a free personal space. Only a name and an email address: no ID numbers, no scans. */
export default async function SignUp({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { t } = await getT();
  const q = await searchParams;
  return (
    <main id="main" className="narrow">
      <h1>{t("signUpTitle")}</h1>
      <p>{t("signUpIntro")}</p>
      {q.flash ? <p role="status">{t("signUpDone")}</p> : null}
      <Flash t={t} error={q.error} />
      <PostForm action="/signup/personal" back="/signup">
        <label>
          {t("signUpName")}
          <input name="name" required maxLength={120} autoComplete="name" />
        </label>
        <label>
          {t("signUpEmail")}
          <input name="email" type="email" required maxLength={254} autoComplete="email" />
        </label>
        <button>{t("signUpButton")}</button>
      </PostForm>
      <p>
        <a href="/sign-in">{t("signIn")}</a> · <a href="/tools">{t("freeTools")}</a>
      </p>
    </main>
  );
}
