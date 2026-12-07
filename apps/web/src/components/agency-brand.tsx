import { headers } from "next/headers";
import type { MessageKey } from "@/i18n/messages";
import { ApiError, api } from "@/lib/server";
import s from "./agency-brand.module.css";

type T = (key: MessageKey, vars?: Record<string, string | number>) => string;
interface Brand { displayName: string; color: string; hasLogo: boolean }

/** An agency's brand, or null when it has none (or the viewer may not see it). */
export async function agencyBrand(base: string, agencyId: string): Promise<Brand | null> {
  try {
    return await api<Brand>(`${base}/agencies/${agencyId}/brand`);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return null;
    throw e;
  }
}

/**
 * M17.3: "Handled by <agency>", in the agency's colour and with its logo. Always says that Saqrih One is the
 * technology provider and that neither is a government service (§34). The colour arrives validated (#rrggbb)
 * and goes into a nonce'd style element, as the CSP allows no inline style attributes.
 */
export async function AgencyBrandBanner({ brand, agencyId, t, heading }: { brand: Brand; agencyId: string; t: T; heading: "handledBy" | "agencyWorkspace" }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const color = /^#[0-9a-f]{6}$/.test(brand.color) ? brand.color : "#0b5d3b";
  return (
    <aside className={`${s.banner} agency-brand`} aria-label={t(heading, { name: brand.displayName })}>
      <style nonce={nonce}>{`.agency-brand{--agency:${color}}`}</style>
      {brand.hasLogo ? <img className={s.logo} src={`/files/agency-logo/${agencyId}`} alt="" width={48} height={48} /> : null}
      <div>
        <strong>{t(heading, { name: brand.displayName })}</strong>
        <p className={s.note}>{t("poweredBySaqrih")}</p>
      </div>
    </aside>
  );
}
