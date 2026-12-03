import type { Metadata, Viewport } from "next";
import { Frank_Ruhl_Libre, IBM_Plex_Sans_Hebrew, Plus_Jakarta_Sans } from "next/font/google";
import { cookies } from "next/headers";
import "./globals.css";
import { Providers } from "./providers";

// Body text: IBM Plex Sans Hebrew covers both Hebrew and Latin.
const plex = IBM_Plex_Sans_Hebrew({
  subsets: ["hebrew", "latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-sans",
  display: "swap",
});

// Page titles (h1) only, see globals.css.
const frankRuhl = Frank_Ruhl_Libre({
  subsets: ["hebrew", "latin"],
  weight: ["500", "700"],
  variable: "--font-display",
  display: "swap",
});

// Kept only for the "Studiq" wordmark in the logo.
const jakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["800"],
  variable: "--font-brand",
  display: "swap",
});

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

  return (
    <html
      lang={locale}
      dir={dir}
      className={`${plex.variable} ${frankRuhl.variable} ${jakarta.variable}`}
    >
      <body className="bg-gray-50 text-gray-900 antialiased font-sans">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
