import type { Metadata } from "next";
import { getT } from "@/i18n/server";
import { fill, siteCopy } from "@/i18n/site";
import { config } from "@/lib/server";
import s from "../site.module.css";

interface Plan { plan: string; kind: "company" | "agency"; employees: number; monthly: number; annual: number }

export async function generateMetadata(): Promise<Metadata> {
  const c = siteCopy((await getT()).lang);
  return { title: c.pricing.title, description: c.pricing.lead };
}

/** Prices come from billing's own table (GET /public/plans), so the page never disagrees with an invoice. */
export default async function Pricing() {
  const { lang } = await getT();
  const c = siteCopy(lang);
  const plans = await fetch(`${config.apiUrl}/public/plans`, { cache: "no-store" })
    .then((r) => (r.ok ? (r.json() as Promise<{ items: Plan[] }>) : { items: [] }))
    .catch(() => ({ items: [] as Plan[] }));
  const money = (n: number) => (n / 100).toLocaleString(lang === "ar" ? "ar-QA" : "en-QA");
  const group = (kind: Plan["kind"], title: string, size: string) => (
    <section aria-labelledby={`${kind}-h`}>
      <h2 id={`${kind}-h`}>{title}</h2>
      <ul className={s.grid}>
        {plans.items.filter((p) => p.kind === kind).map((p) => (
          <li key={p.plan} className={s.card}>
            <h3>{c.pricing.names[p.plan] ?? p.plan}</h3>
            <p className={s.price}>{fill(c.pricing.perMonth, money(p.monthly))}</p>
            <p>{fill(c.pricing.perYear, money(p.annual))}</p>
            <p>{fill(size, p.employees)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
  return (
    <>
      <h1>{c.pricing.title}</h1>
      <p className={s.lead}>{c.pricing.lead}</p>
      <ul className={s.grid}>
        <li className={s.card}>
          <h2>{c.pricing.personal}</h2>
          <p className={s.price}>{c.pricing.free}</p>
          <p>{c.pricing.personalText}</p>
          <a className="button" href="/signup">{c.home.ctaStart}</a>
        </li>
      </ul>
      {group("company", c.pricing.companies, c.pricing.upToEmployees)}
      {group("agency", c.pricing.agencies, c.pricing.upToClients)}
      <p>{c.pricing.payNote}</p>
      <p><a className="button secondary" href="/contact?kind=demo">{c.home.ctaDemo}</a></p>
    </>
  );
}
