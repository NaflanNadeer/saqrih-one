import { getT } from "@/i18n/server";

export default async function NotFound() {
  const { t } = await getT();
  return (
    <main id="main" style={{ maxWidth: 720, margin: "48px auto", padding: 24 }}>
      <h1>{t("notFound")}</h1>
      <p>
        <a href="/home">{t("back")}</a>
      </p>
    </main>
  );
}
