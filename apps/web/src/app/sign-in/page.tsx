import { headers } from "next/headers";
import { DemoBanner, Flash, PostForm } from "@/components/ui";
import { getT } from "@/i18n/server";
import { mfaSetupEnabled, oidcEnabled } from "@/lib/oidc";
import { config, devPersonas, devSignInAllowed, type Persona } from "@/lib/server";

export default async function SignIn({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { t, label } = await getT();
  const q = await searchParams;
  const allowed = devSignInAllowed((await headers()).get("host"));
  const personas = allowed ? devPersonas() : [];
  // Grouped by organisation, so the persona list reads like the demo tour.
  const byOrg = new Map<string, Persona[]>();
  for (const p of personas) byOrg.set(p.orgName, [...(byOrg.get(p.orgName) ?? []), p]);
  return (
    <>
      {config.demo ? <DemoBanner t={t} /> : null}
      <main id="main" className="narrow">
        <h1>{t("signIn")}</h1>
        {q.expired ? <p role="status">{t("sessionExpired")}</p> : null}
        {q.workspace ? <p role="status">{t("noWorkspace")}</p> : null}
        {q.again ? <p role="status">{t("signInAgain")}</p> : null}
        {q.deleted ? <p role="status">{t("spaceDeleted")}</p> : null}
        <Flash t={t} error={q.error} />
        {oidcEnabled && mfaSetupEnabled && q.error === "mfa_required" ? (
          <p>
            <a href="/auth/oidc/start?setup=mfa">{t("setUpMfa")}</a>
          </p>
        ) : null}
        {oidcEnabled ? (
          <>
            <p>
              <a href="/auth/oidc/start">{t("signInProvider")}</a>
            </p>
            <p>
              <a href="/signup">{t("signUpLink")}</a>
            </p>
          </>
        ) : allowed ? (
          <>
            <h2>{config.demo ? t("demoTourTitle") : t("devSignInTitle")}</h2>
            {config.demo ? (
              <ol className="spaced">
                <li>{t("demoTour1")}</li>
                <li>{t("demoTour2")}</li>
                <li>{t("demoTour3")}</li>
                <li>{t("demoTour5")}</li>
                <li>{t("demoTour4")}</li>
              </ol>
            ) : null}
            <p className="help">{t("devSignInHelp")}</p>
            <PostForm action="/auth/sign-in" back="/home">
              <label>
                {t("persona")}
                <select name="persona" required>
                  {[...byOrg].map(([org, list]) => (
                    <optgroup key={org} label={org}>
                      {list.map((p) => (
                        <option key={`${p.userId}:${p.orgId}`} value={`${p.userId}:${p.orgId}`}>
                          {label("role", p.role)} · {p.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <p>
                <button>{t("signIn")}</button>
              </p>
            </PostForm>
          </>
        ) : (
          <p>{t("signInNotConfigured")}</p>
        )}
        <p>
          <a href="/tools">{t("freeTools")}</a>
        </p>
      </main>
    </>
  );
}
