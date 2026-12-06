import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getT } from "@/i18n/server";
import { siteCopy } from "@/i18n/site";
import { sessionToken } from "@/lib/server";
import s from "./site.module.css";

export async function generateMetadata(): Promise<Metadata> {
  const c = siteCopy((await getT()).lang);
  return { title: c.home.title, description: c.home.lead };
}

/** The public homepage. Someone signed in goes straight to their workspace. */
export default async function Home() {
  if (await sessionToken()) redirect("/home");
  const c = siteCopy((await getT()).lang);
  return (
    <>
      <section className={s.hero}>
        <h1>{c.home.title}</h1>
        <p className={s.lead}>{c.home.lead}</p>
        <div className={s.actions}>
          <a className="button" href="/signup">{c.home.ctaStart}</a>
          <a className="button secondary" href="/contact?kind=demo">{c.home.ctaDemo}</a>
        </div>
      </section>
      <ul className={s.grid}>
        {c.home.audiences.map((a) => (
          <li key={a.href} className={s.card}>
            <h2><a href={a.href}>{a.title}</a></h2>
            <p>{a.text}</p>
          </li>
        ))}
      </ul>
      <section>
        <h2>{c.home.proofTitle}</h2>
        <ul>{c.home.proof.map((p) => <li key={p}>{p}</li>)}</ul>
      </section>
    </>
  );
}
