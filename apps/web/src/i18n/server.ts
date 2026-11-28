import { cookies } from "next/headers";
import { LANG_COOKIE } from "@/lib/server";
import { labeller } from "./labels";
import { type Lang, translator } from "./messages";

export async function getLang(): Promise<Lang> {
  return (await cookies()).get(LANG_COOKIE)?.value === "ar" ? "ar" : "en";
}

export async function getT() {
  const lang = await getLang();
  return { lang, t: translator(lang), label: labeller(lang), dir: lang === "ar" ? ("rtl" as const) : ("ltr" as const) };
}
