import type { Metadata } from "next";
import { ContentIndex, listContent } from "@/components/content";
import { getT } from "@/i18n/server";
import { siteCopy } from "@/i18n/site";

export async function generateMetadata(): Promise<Metadata> {
  return { title: siteCopy((await getT()).lang).content.help };
}

export default async function Index() {
  const { lang } = await getT();
  const c = siteCopy(lang).content;
  return (
    <>
      <ContentIndex title={c.help} items={await listContent("help", lang)} base="/help" />
      <ContentIndex title={c.faq} items={await listContent("faq", lang)} base="/help/faq" sub />
    </>
  );
}
