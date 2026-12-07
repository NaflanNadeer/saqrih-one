import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { config } from "@/lib/server";

// M17.4: published content on the public website. Text is rendered as text (React escapes it); the only
// structure understood is "## " headings, "- " list items and blank-line paragraphs.

export type Kind = "help" | "faq" | "guide" | "update";
interface Item { kind: Kind; slug: string; lang: string; title: string; summary: string; publishedAt: string | null }
interface Full extends Item { body: string; sources: string; updatedAt: string }

async function get<T>(path: string): Promise<T | null> {
  const r = await fetch(`${config.apiUrl}${path}`, { cache: "no-store" }).catch(() => null);
  return r?.ok ? ((await r.json()) as T) : null;
}
export const listContent = async (kind: Kind, lang: string) => (await get<{ items: Item[] }>(`/public/content?kind=${kind}&lang=${lang === "ar" ? "ar" : "en"}`))?.items ?? [];
export async function oneContent(kind: Kind, slug: string, lang: string): Promise<Full> {
  if (!/^[a-z0-9-]{1,80}$/.test(slug)) notFound();
  const r = await get<Full>(`/public/content/${kind}/${slug}?lang=${lang === "ar" ? "ar" : "en"}`);
  if (!r) notFound();
  return r;
}

export function Body({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let list: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(<p key={out.length}>{para.join(" ")}</p>);
    if (list.length) out.push(<ul key={out.length}>{list.map((l, i) => <li key={i}>{l}</li>)}</ul>);
    para = [];
    list = [];
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) flush();
    else if (line.startsWith("## ")) { flush(); out.push(<h2 key={out.length}>{line.slice(3)}</h2>); }
    else if (line.startsWith("- ")) { if (para.length) { const p = para; para = []; out.push(<p key={out.length}>{p.join(" ")}</p>); } list.push(line.slice(2)); }
    else para.push(line);
  }
  flush();
  return <>{out}</>;
}

export function ContentIndex({ title, items, base, sub = false }: { title: string; items: Item[]; base: string; sub?: boolean }) {
  return (
    <>
      {sub ? <h2>{title}</h2> : <h1>{title}</h1>}
      {items.length === 0 ? <p>—</p> : (
        <ul>
          {items.map((i) => (
            <li key={`${i.kind}-${i.slug}`}><a href={`${base}/${i.slug}`}><strong>{i.title}</strong></a>{i.summary ? ` — ${i.summary}` : ""}</li>
          ))}
        </ul>
      )}
    </>
  );
}

export function ContentArticle({ item, back, backLabel, sourcesLabel, updatedLabel }: { item: Full; back: string; backLabel: string; sourcesLabel: string; updatedLabel: string }) {
  return (
    <article lang={item.lang} dir={item.lang === "ar" ? "rtl" : "ltr"}>
      <p><a href={back}>← {backLabel}</a></p>
      <h1>{item.title}</h1>
      {item.summary ? <p><strong>{item.summary}</strong></p> : null}
      <Body text={item.body} />
      {item.sources.trim() ? (
        <section>
          <h2>{sourcesLabel}</h2>
          <ul>{item.sources.split(/\r?\n/).filter((l) => l.trim()).map((l, i) => <li key={i}>{l}</li>)}</ul>
        </section>
      ) : null}
      <p className="help">{updatedLabel}: {item.updatedAt.slice(0, 10)}</p>
    </article>
  );
}
