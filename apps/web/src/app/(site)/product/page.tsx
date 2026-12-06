import type { Metadata } from "next";
import { getT } from "@/i18n/server";
import { siteCopy } from "@/i18n/site";
import s from "../site.module.css";

export async function generateMetadata(): Promise<Metadata> {
  const c = siteCopy((await getT()).lang);
  return { title: c.product.title };
}

export default async function Product() {
  const c = siteCopy((await getT()).lang);
  const parts = [["individuals", c.product.individuals], ["companies", c.product.companies], ["agencies", c.product.agencies]] as const;
  return (
    <>
      <h1>{c.product.title}</h1>
      <div className={s.grid}>
        {parts.map(([id, p]) => (
          <section key={id} id={id} className={s.card} aria-labelledby={`${id}-h`}>
            <h2 id={`${id}-h`}>{p.title}</h2>
            <ul>{p.items.map((i) => <li key={i}>{i}</li>)}</ul>
          </section>
        ))}
      </div>
      <div className={s.actions}>
        <a className="button" href="/signup">{c.home.ctaStart}</a>
        <a className="button secondary" href="/contact?kind=demo">{c.home.ctaDemo}</a>
      </div>
    </>
  );
}
