import type { ReactNode } from "react";
import type { MessageKey } from "@/i18n/messages";
import s from "./ui.module.css";

type T = (key: MessageKey, vars?: Record<string, string | number>) => string;

const ICON: Record<string, string> = { expired: "⛔", due: "⚠", valid: "✓", none: "–" };

/**
 * Expiry status: icon + word + days, never colour alone (plan: "Expires in 12 days"). The icon is
 * decorative; the word carries the meaning for screen readers.
 */
export function ExpiryChip({ t, status, daysLeft }: { t: T; status: "expired" | "due" | "valid" | "none"; daysLeft: number | null }) {
  const word = status === "none" ? t("noExpiry") : t(status);
  const when =
    daysLeft === null ? "" : daysLeft === 0 ? t("today") : daysLeft < 0 ? t("daysAgo", { n: -daysLeft }) : t("daysLeft", { n: daysLeft });
  return (
    <span className={`${s.chip} ${s[status]}`} data-status={status}>
      <span aria-hidden="true">{ICON[status]}</span>
      {word}
      {when ? ` · ${when}` : ""}
    </span>
  );
}

/** ?flash= / ?error= after a form post. Error codes are the API's stable codes, never raw messages. */
export function Flash({ t, flash, error }: { t: T; flash?: string; error?: string }) {
  if (error) return <p role="alert" className={s.error}>{t("errorPrefix")} {error.replace(/[^a-z_]/g, "")}</p>;
  if (flash) return <p role="status" className={s.flash}>{t("saved")}</p>;
  return null;
}

export const Denied = ({ t }: { t: T }) => <p className={s.denied}>{t("denied")}</p>;
export const Empty = ({ t }: { t: T }) => <p className={s.empty}>{t("noItems")}</p>;

export function Card({ href, value, label }: { href: string; value: number | string; label: string }) {
  return (
    <a className={s.card} href={href}>
      <span className={s.cardValue}>{value}</span>
      <span className={s.cardLabel}>{label}</span>
    </a>
  );
}

export const Cards = ({ children }: { children: ReactNode }) => <div className={s.cards}>{children}</div>;
export const Row = ({ children }: { children: ReactNode }) => <div className={s.row}>{children}</div>;
export const Stack = ({ children }: { children: ReactNode }) => <div className={s.stack}>{children}</div>;
export const Muted = ({ children }: { children: ReactNode }) => <span className={s.muted}>{children}</span>;
export const ui = s;

/** A form that posts to a route handler and comes back to `back`. */
export function PostForm({ action, back, children, className }: { action: string; back: string; children: ReactNode; className?: string }) {
  return (
    <form method="post" action={action} className={className}>
      <input type="hidden" name="back" value={back} />
      {children}
    </form>
  );
}

/** Dates shown with the localised month name plus the ISO date (plan: expiries are where mistakes cost money). */
export function DateText({ iso, lang }: { iso: string | null; lang: string }) {
  if (!iso) return <>–</>;
  const d = new Date(`${iso}T00:00:00Z`);
  const label = new Intl.DateTimeFormat(lang === "ar" ? "ar-QA-u-nu-latn" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(d);
  return (
    <time dateTime={iso}>
      {label} <span className={s.muted}>({iso})</span>
    </time>
  );
}
