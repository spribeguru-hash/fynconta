import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "FynConta | Extractos",
  description: "Panel privado de análisis de extractos bancarios",
  icons: {
    icon: [{ url: "/brand/fynconta-mark.png", type: "image/png" }],
    apple: [{ url: "/brand/fynconta-mark.png", type: "image/png" }],
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es">
      <body>{children}</body>
    </html>
  );
}
