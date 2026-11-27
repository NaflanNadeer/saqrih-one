import { PostForm } from "@/components/ui";
import { getT } from "@/i18n/server";
import { config, devPersonas } from "@/lib/server";

export default async function SignIn({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { t } = await getT();
  const q = await searchParams;
  const personas = devPersonas();
  return (
    <main id="main" style={{ maxWidth: 720, margin: "48px auto", padding: 24 }}>
      <h1>{t("signIn")}</h1>
      {q.expired ? <p role="status">{t("sessionExpired")}</p> : null}
      {config.devAuth ? (
        <>
          <h2>{t("devSignInTitle")}</h2>
          <p>{t("devSignInHelp")}</p>
          <PostForm action="/auth/sign-in" back="/home">
            <label>
              {t("employee")}
              <select name="persona" required>
                {personas.map((p) => (
                  <option key={`${p.userId}:${p.orgId}`} value={`${p.userId}:${p.orgId}`}>
                    {p.orgName} · {p.role} · {p.name}
                  </option>
                ))}
              </select>
            </label>
            <p>
              <button>{t("signIn")}</button>
            </p>
          </PostForm>
        </>
      ) : (
        // Real sign-in (OIDC) arrives with the identity provider decision, ADR-004.
        <p>{t("devSignInHelp")}</p>
      )}
    </main>
  );
}
