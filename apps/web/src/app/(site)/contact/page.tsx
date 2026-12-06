import type { Metadata } from "next";
import { Flash } from "@/components/ui";
import { getT } from "@/i18n/server";
import { siteCopy } from "@/i18n/site";
import s from "../site.module.css";

export async function generateMetadata(): Promise<Metadata> {
  return { title: siteCopy((await getT()).lang).contact.title };
}

/** Contact and demo requests (M17.1). They reach Saqrih staff at /platform/leads. */
export default async function Contact({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { t, lang } = await getT();
  const c = siteCopy(lang).contact;
  const q = await searchParams;
  if (q.sent) return (<><h1>{c.title}</h1><p role="status">{c.sent}</p></>);
  return (
    <>
      <h1>{c.title}</h1>
      <p className={s.lead}>{c.lead}</p>
      <Flash t={t} error={q.error} />
      <form method="post" action="/contact/send" className={s.card}>
        <input type="hidden" name="lang" value={lang === "ar" ? "ar" : "en"} />
        <fieldset>
          <legend>{c.kind}</legend>
          {(["demo", "contact"] as const).map((k) => (
            <label key={k}><input type="radio" name="kind" value={k} defaultChecked={(q.kind === "contact" ? "contact" : "demo") === k} /> {c.kinds[k]}</label>
          ))}
        </fieldset>
        <label>{c.name}<input name="name" required maxLength={120} autoComplete="name" /></label>
        <label>{c.email}<input name="email" type="email" required maxLength={254} autoComplete="email" /></label>
        <label>{c.company}<input name="company" maxLength={200} autoComplete="organization" /></label>
        <label>{c.employees}<input name="employees" type="number" min={1} max={100000} inputMode="numeric" /></label>
        <label>{c.message}<textarea name="message" maxLength={2000} rows={4} /></label>
        <p>{c.privacy}</p>
        <button>{c.send}</button>
      </form>
    </>
  );
}
