import type { MessageKey } from "@/i18n/messages";

type T = (key: MessageKey, vars?: Record<string, string | number>) => string;
export interface ContentValues { kind: string; slug: string; lang: string; title: string; summary: string; body: string; sources: string }
export const CONTENT_KINDS = ["help", "faq", "guide", "update"] as const;

/** The fields of a help article, FAQ, guide or product update (M17.4). */
export function ContentFields({ t, v, lockKey }: { t: T; v?: ContentValues; lockKey?: boolean }) {
  return (
    <>
      <label>{t("contentKind")}
        <select name="kind" defaultValue={v?.kind ?? "help"} disabled={lockKey}>
          {CONTENT_KINDS.map((k) => <option key={k} value={k}>{t(`contentKind_${k}` as MessageKey)}</option>)}
        </select>
      </label>
      {lockKey ? <input type="hidden" name="kind" value={v?.kind} /> : null}
      <label>{t("contentLang")}
        <select name="lang" defaultValue={v?.lang ?? "en"} disabled={lockKey}>
          <option value="en">English</option>
          <option value="ar">العربية</option>
        </select>
      </label>
      {lockKey ? <input type="hidden" name="lang" value={v?.lang} /> : null}
      <label>{t("contentSlug")}<input name="slug" required maxLength={80} pattern="[a-z0-9]+(-[a-z0-9]+)*" defaultValue={v?.slug} /></label>
      <label>{t("contentTitle")}<input name="title" required maxLength={200} defaultValue={v?.title} /></label>
      <label>{t("contentSummary")}<input name="summary" maxLength={400} defaultValue={v?.summary} /></label>
      <label>{t("contentBody")}<textarea name="body" rows={14} maxLength={50000} defaultValue={v?.body} /></label>
      <p className="help">{t("contentBodyHelp")}</p>
      <label>{t("contentSources")}<textarea name="sources" rows={3} maxLength={2000} defaultValue={v?.sources} /></label>
    </>
  );
}
