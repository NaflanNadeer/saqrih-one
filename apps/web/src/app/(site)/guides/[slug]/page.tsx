import type { Metadata } from "next";
import { ContentArticle, oneContent } from "@/components/content";
import { getT } from "@/i18n/server";
import { siteCopy } from "@/i18n/site";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const item = await oneContent("guide", (await params).slug, (await getT()).lang);
  return { title: item.title, description: item.summary };
}

export default async function Article({ params }: Props) {
  const { lang } = await getT();
  const c = siteCopy(lang).content;
  const item = await oneContent("guide", (await params).slug, lang);
  return <ContentArticle item={item} back="/guides" backLabel={c.guides} sourcesLabel={c.sources} updatedLabel={c.updated} />;
}
