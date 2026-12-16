import type { Metadata, Viewport } from "next";
import { preload } from "react-dom";
import { cookies } from "next/headers";
// Self-hosted fonts (IBM Plex Sans Hebrew, Frank Ruhl Libre, Plus Jakarta
// Sans) and the --font-sans / --font-display / --font-brand variables. The
// build no longer downloads them from Google; see the header of fonts.css.
import "./fonts.css";
import "./globals.css";
import { Providers } from "./providers";

// The same font files next/font used to preload: the Hebrew and Latin
// subsets that every page starts with, so text shows in the right font sooner.
const PRELOADED_FONTS = [
  "/fonts/1f689b8906d216fc-s.p.woff2",
  "/fonts/2473478e5175c137-s.p.woff2",
  "/fonts/2ded79ed800ab358-s.p.woff2",
  "/fonts/3b91a0ab9b540401-s.p.woff2",
  "/fonts/6411f79d077ec532-s.p.woff2",
  "/fonts/9d8e0f3bfa0f37ce-s.p.woff2",
  "/fonts/a86b0fbb2883c65f-s.p.woff2",
  "/fonts/ae4091e751c37a8f-s.p.woff2",
  "/fonts/af1b7dc4c9d83343-s.p.woff2",
  "/fonts/b89dea8e2cf27438-s.p.woff2",
  "/fonts/cad6b5c1997ab8ff-s.p.woff2",
];

export const metadata: Metadata = {
  metadataBase: new URL("https://studiq-three.vercel.app"),
  title: "Studiq",
  description: "AI-powered personalized tutoring",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    title: "Studiq",
    description: "AI-powered personalized tutoring",
    type: "website",
    locale: "he_IL",
    siteName: "Studiq",
  },
  twitter: {
    card: "summary",
    title: "Studiq",
    description: "AI-powered personalized tutoring",
  },
  icons: {
    icon: "/logo-mark.svg",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  viewportFit: "cover",
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const cookieStore = await cookies();
  const locale = (cookieStore.get("studiq-locale")?.value as "he" | "en") ?? "he";
  const dir = locale === "he" ? "rtl" : "ltr";

  for (const href of PRELOADED_FONTS) {
    preload(href, { as: "font", type: "font/woff2", crossOrigin: "" });
  }

  return (
    <html lang={locale} dir={dir}>
      <body className="bg-canvas font-sans text-ink antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
