import type { Metadata } from "next";
import { getT } from "@/i18n/server";
import { siteCopy } from "@/i18n/site";
import s from "../site.module.css";

export async function generateMetadata(): Promise<Metadata> {
  return { title: siteCopy((await getT()).lang).security.title };
}

export default async function Security() {
  const c = siteCopy((await getT()).lang);
  return (
    <>
      <h1>{c.security.title}</h1>
      <ul className={s.grid}>
        {c.security.items.map((i) => (
          <li key={i.h} className={s.card}><h2>{i.h}</h2><p>{i.p}</p></li>
        ))}
      </ul>
      <p><a href="/privacy">{c.legal.privacyTitle}</a></p>
    </>
  );
}
