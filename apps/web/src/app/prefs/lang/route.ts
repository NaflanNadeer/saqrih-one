import { safeBack, sameOrigin, seeOther, str } from "@/lib/actions";
import { LANG_COOKIE } from "@/lib/server";

export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return new Response("Forbidden", { status: 403 });
  const form = await req.formData();
  const lang = str(form, "lang") === "ar" ? "ar" : "en";
  return seeOther(safeBack(form.get("back")), [`${LANG_COOKIE}=${lang}; Path=/; SameSite=Lax; Max-Age=31536000`]);
}
