import { redirect } from "next/navigation";
import { sessionToken } from "@/lib/server";

export default async function Root() {
  redirect((await sessionToken()) ? "/home" : "/sign-in");
}
