import type { Metadata } from "next";
import { getT } from "@/i18n/server";
import { siteCopy } from "@/i18n/site";
import s from "../site.module.css";

export async function generateMetadata(): Promise<Metadata> {
  return { title: siteCopy((await getT()).lang).legal.privacyTitle };
}

export default async function Legal() {
  const c = siteCopy((await getT()).lang).legal;
  return (
    <>
      <h1>{c.privacyTitle}</h1>
      <p className={s.draft} role="note">{c.draft}</p>
      {c.privacy.map((i) => (
        <section key={i.h}><h2>{i.h}</h2><p>{i.p}</p></section>
      ))}
    </>
  );
}
