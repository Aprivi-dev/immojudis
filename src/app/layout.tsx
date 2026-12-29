import type { Metadata } from "next";
import { connection } from "next/server";
import localFont from "next/font/local";
import "./../styles.css";
import { AppProviders } from "./providers";
import { AudienceMeasurement } from "@/components/AudienceMeasurement";
import { DeferredGoogleAnalytics } from "@/components/DeferredGoogleAnalytics";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteFooterFrieze } from "@/components/SiteFooterFrieze";
import { SiteFooterSaleTypes } from "@/components/SiteFooterSaleTypes";
import { SkipLink } from "@/components/SkipLink";
import { COMPANY_DESCRIPTION } from "@/lib/company-description";
import { cspRequiresDynamicRendering } from "@/lib/security-headers";
import { siteOrigin } from "@/lib/site-url";

// Police auto-hébergée dans src/fonts/ (voir le README du dossier) : le build ne télécharge rien
// depuis Google Fonts. Manrope, police du texte courant : fichier WOFF2 « latin » variable, chaque graisse listée
// réutilise le même fichier (un seul téléchargement). Un @font-face par graisse employée.
// Les options de `next/font` doivent être des littéraux : pas de variable ni de fonction ici.
const manrope = localFont({
  src: [
    { path: "../fonts/manrope-latin.woff2", weight: "400", style: "normal" },
    { path: "../fonts/manrope-latin.woff2", weight: "500", style: "normal" },
    { path: "../fonts/manrope-latin.woff2", weight: "600", style: "normal" },
    { path: "../fonts/manrope-latin.woff2", weight: "700", style: "normal" },
    { path: "../fonts/manrope-latin.woff2", weight: "800", style: "normal" },
  ],
  display: "swap",
  variable: "--font-manrope",
  // Préchargée : tout le texte du premier écran s'affiche avec cette police.
  preload: true,
  // Police de secours ajustée (size-adjust, ascent/descent) calculée sur le fichier de la police,
  // comme le faisait `next/font/google` : limite le décalage de mise en page au remplacement.
  adjustFontFallback: "Arial",
  // Sous-ensemble latin uniquement, comme avec `subsets: ["latin"]`.
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
});

// Police des titres : Cormorant Garamond, auto-hébergée comme Manrope, WOFF2 variable, sans italique,
// en deux fichiers (voir `src/fonts/README.md`). Celui-ci a les caractères du français. Préchargé :
// arrivée après le premier affichage, la police changeait le nombre de lignes du titre et décalait la
// page. Ajuster la police de secours ne l'évite pas : `font-size-adjust`, posé sur les titres, annule
// son `size-adjust`.
const cormorant = localFont({
  src: [{ path: "../fonts/cormorant-garamond-francais.woff2", weight: "300 700", style: "normal" }],
  display: "swap",
  variable: "--font-cormorant",
  preload: true,
  // La police de secours suit la seconde déclaration, qui complète celle-ci.
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0020-007E, U+00A0, U+00AB, U+00B0, U+00B2-00B3, U+00B7, U+00BB, U+00BD, U+00C0, U+00C2, U+00C4, U+00C6-00CB, U+00CE-00CF, U+00D4, U+00D6-00D7, U+00D9, U+00DB-00DC, U+00E0, U+00E2, U+00E4, U+00E6-00EB, U+00EE-00EF, U+00F4, U+00F6, U+00F9, U+00FB-00FC, U+00FF, U+0152-0153, U+2009, U+2013-2014, U+2018-2019, U+201C-201D, U+2026, U+20AC",
    },
  ],
});

// Les autres caractères latins (« ñ », « ± »…), téléchargés seulement si un titre en contient un. Les
// deux plages ne se recouvrent pas : sinon le navigateur chargerait les deux fichiers.
const cormorantOthers = localFont({
  src: [{ path: "../fonts/cormorant-garamond-latin.woff2", weight: "300 700", style: "normal" }],
  display: "swap",
  variable: "--font-cormorant-others",
  preload: false,
  adjustFontFallback: "Times New Roman",
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+00A1-00AA, U+00AC-00AF, U+00B1, U+00B4, U+00B6, U+00B8-00BA, U+00BC, U+00BE-00BF, U+00C1, U+00C3, U+00C5, U+00CC-00CD, U+00D0-00D3, U+00D5, U+00D8, U+00DA, U+00DD-00DF, U+00E1, U+00E3, U+00E5, U+00EC-00ED, U+00F0-00F3, U+00F5, U+00F7-00F8, U+00FA, U+00FD-00FE, U+0131, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+2002, U+200B, U+201A, U+201E, U+2022, U+2032-2033, U+2039-203A, U+2044, U+2122, U+2191, U+2193, U+2212, U+FEFF",
    },
  ],
});

export const metadata: Metadata = {
  metadataBase: new URL(siteOrigin()),
  title: {
    default: "Immojudis - Les enchères immobilières, en toute clarté",
    template: "%s - Immojudis",
  },
  description: COMPANY_DESCRIPTION,
  authors: [{ name: "Immojudis" }],
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/brand/immojudis-justice-temple.svg", type: "image/svg+xml" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  openGraph: {
    title: "Immojudis - Les enchères immobilières, en toute clarté",
    description: COMPANY_DESCRIPTION,
    type: "website",
    // Pas d'`url` ici : cet objet est hérité par toutes les pages, et fixer l'accueil comme
    // adresse Open Graph de chacune d'elles serait faux. Chaque page pose la sienne.
    siteName: "Immojudis",
    locale: "fr_FR",
  },
  twitter: {
    card: "summary_large_image",
  },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // A nonce can only be stamped on scripts at request time. Enforcing the strict CSP (or
  // previewing it with CSP_NONCE_DYNAMIC=true) therefore renders every page dynamically; by
  // default the proxy sends no strict policy at all and static pages stay static.
  if (cspRequiresDynamicRendering()) await connection();
  return (
    <html
      lang="fr"
      className={`${manrope.variable} ${cormorant.variable} ${cormorantOthers.variable}`}
    >
      <body>
        <SkipLink />
        <AppProviders
          footer={<SiteFooter saleTypes={<SiteFooterSaleTypes />} frieze={<SiteFooterFrieze />} />}
        >
          {children}
        </AppProviders>
        <AudienceMeasurement />
        <DeferredGoogleAnalytics />
      </body>
    </html>
  );
}
