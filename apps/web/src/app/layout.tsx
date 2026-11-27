import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getT } from "@/i18n/server";
import "./globals.css";

export const metadata: Metadata = { title: "Saqrih One", robots: { index: false, follow: false } };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const { lang, dir } = await getT();
  return (
    <html lang={lang} dir={dir}>
      <body>{children}</body>
    </html>
  );
}
