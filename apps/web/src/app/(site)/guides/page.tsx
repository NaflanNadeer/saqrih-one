import type { Metadata } from "next";
import { ContentIndex, listContent } from "@/components/content";
import { getT } from "@/i18n/server";
import { siteCopy } from "@/i18n/site";

export async function generateMetadata(): Promise<Metadata> {
  return { title: siteCopy((await getT()).lang).content.guides };
}

export default async function Index() {
  const { lang } = await getT();
  const c = siteCopy(lang).content;
  return (
    <>
      <ContentIndex title={c.guides} items={await listContent("guide", lang)} base="/guides" />
    </>
  );
}
