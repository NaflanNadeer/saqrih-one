import { AgencyBrandBanner } from "@/components/agency-brand";
import { Denied, Flash, PostForm, Row, Stack } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

interface Brand { displayName: string; color: string; hasLogo: boolean }

/** M17.3: an agency's name, colour and logo, as its clients see them. */
export default async function BrandSettings({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ws, base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ brand: Brand | null }>(`${base}/brand`));
  if (r.denied) return <Denied t={t} />;
  const b = r.data.brand;
  const back = "/settings/brand";
  return (
    <Stack>
      <h1>{t("brandSettings")}</h1>
      <p>{t("brandIntro")}</p>
      <Flash t={t} flash={q.flash} error={q.error} />
      {b ? <AgencyBrandBanner brand={b} agencyId={ws.orgId} t={t} heading="handledBy" /> : null}
      <PostForm action="/actions/brand/save" back={back}>
        <Row>
          <label>{t("brandName")}<input name="displayName" required maxLength={120} defaultValue={b?.displayName ?? ws.name} /></label>
          <label>{t("brandColor")}<input type="color" name="color" required defaultValue={b?.color ?? "#0b5d3b"} /></label>
          <button>{t("save")}</button>
        </Row>
        <p className="help">{t("brandColorHelp")}</p>
      </PostForm>
      {b ? (
        <section>
          <h2>{t("brandLogo")}</h2>
          <form method="post" action="/actions/brand/logo" encType="multipart/form-data">
            <input type="hidden" name="back" value={back} />
            <Row>
              <label>{t("brandLogoHelp")}<input type="file" name="file" accept="image/png,image/jpeg" required /></label>
              <button className="secondary">{t("upload")}</button>
            </Row>
          </form>
          {b.hasLogo ? (
            <PostForm action="/actions/brand/removeLogo" back={back}>
              <button className="secondary">{t("removeLogo")}</button>
            </PostForm>
          ) : null}
        </section>
      ) : null}
    </Stack>
  );
}
