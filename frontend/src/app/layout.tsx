import type { Metadata } from "next";
import { connection } from "next/server";
import "./globals.css";

export const instant = false;

export const metadata: Metadata = {
  title: "FynConta | Extractos",
  description: "Panel privado de análisis de extractos bancarios",
  icons: {
    icon: [{ url: "/brand/fynconta-mark.png", type: "image/png" }],
    apple: [{ url: "/brand/fynconta-mark.png", type: "image/png" }],
  },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Render every page per request so deployments never serve a cached HTML shell
  // that still points to an old JavaScript bundle.
  await connection();
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
