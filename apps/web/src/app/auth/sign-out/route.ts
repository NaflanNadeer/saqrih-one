import { sameOrigin, seeOther, sessionCookie } from "@/lib/actions";

export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return new Response("Forbidden", { status: 403 });
  return seeOther("/sign-in", [sessionCookie(null)]);
}
