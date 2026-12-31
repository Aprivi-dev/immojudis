import type { NextConfig } from "next";
import { buildUnversionedAssetCacheRules } from "./src/lib/asset-cache-headers.ts";
import { listingPhotoRemotePatterns } from "./src/lib/listing-photo-source.ts";
import { buildSecurityHeaders, resolveCspMode } from "./src/lib/security-headers.ts";

const propertyDemoEnabled = process.env.ENABLE_PROPERTY_DEMO === "true";
const securityHeaders = buildSecurityHeaders({
  // The strict, nonce-based CSP is emitted per request by src/proxy.ts only when it is enforced
  // (CSP_REPORT_ONLY=false) or previewed (CSP_NONCE_DYNAMIC=true). Until it is enforced, the
  // historical CSP keeps protecting pages; see `strictCspEnabled` in src/lib/security-headers.ts.
  includeLegacyCsp: !resolveCspMode().enforced,
  isProduction: process.env.NODE_ENV === "production",
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.VITE_SUPABASE_URL,
  extraFrameSources: process.env.CSP_FRAME_SRC_EXTRA,
});

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Types du code livré seulement ; ceux des tests sont contrôlés par `npx tsc --noEmit`.
  typescript: { tsconfigPath: "tsconfig.build.json" },
  distDir: process.env.IMMOJUDIS_NEXT_DIST_DIR?.trim() || ".next",
  experimental: {
    // Synced workspaces can restore conflicting *.sst cache files ("… 2.sst"),
    // which Turbopack cannot parse. Enable persistence only on a reliable cache.
    turbopackFileSystemCacheForBuild: process.env.IMMOJUDIS_BUILD_CACHE === "true",
  },
  // @napi-rs/canvas charge un binaire .node : Turbopack ne peut pas l'empaqueter (la route
  // /api/admin/information-agent/* l'importe pour aplatir les PDF publiés).
  serverExternalPackages: ["pdfjs-dist", "@napi-rs/canvas"],
  outputFileTracingIncludes: {
    // Published PDFs are flattened server-side (pdf.js + native canvas) at acceptance time.
    "/api/admin/information-agent": [
      "./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
      "./node_modules/@napi-rs/canvas/**/*",
      "./node_modules/@napi-rs/canvas-*/**/*",
    ],
    "/api/v1/sales/*/land-report": [
      "./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
      "./node_modules/@napi-rs/canvas/**/*",
      "./node_modules/@napi-rs/canvas-*/**/*",
    ],
  },
  images: {
    remotePatterns: listingPhotoRemotePatterns,
    formats: ["image/avif", "image/webp"],
    qualities: [75, 85],
  },
  turbopack: {
    root: process.cwd(),
    resolveAlias: {
      // Le site n'ouvre aucun canal temps réel : le navigateur ne télécharge pas cette partie de
      // supabase-js. Le serveur garde le vrai module.
      "@supabase/realtime-js": { browser: "./src/integrations/supabase/no-realtime.ts" },
    },
  },
  env: {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.VITE_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN:
      process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN ?? process.env.VITE_MAPBOX_ACCESS_TOKEN,
    NEXT_PUBLIC_MAPBOX_STYLE:
      process.env.NEXT_PUBLIC_MAPBOX_STYLE ??
      process.env.NEXT_PUBLIC_MAPBOX_STYLE_ID ??
      process.env.VITE_MAPBOX_STYLE ??
      process.env.VITE_MAPBOX_STYLE_ID,
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
      // Après la règle de sécurité : les deux s'appliquent (clés d'en-tête différentes). Les
      // règles suivantes ne portent que `Cache-Control`, jamais un en-tête de sécurité.
      ...buildUnversionedAssetCacheRules(),
    ];
  },
  async redirects() {
    // La page des offres a changé d'adresse : redirection permanente. Les liens, les signets
    // et les adresses de retour de paiement en /accompagnement continuent de fonctionner.
    const moved = [
      { source: "/accompagnement", destination: "/offres", statusCode: 301 },
      // Article fusionné avec le guide du cahier des conditions de vente.
      {
        source: "/ressources/clauses-cahier-conditions-vente-a-lire-en-premier",
        destination: "/ressources/cahier-des-conditions-de-vente",
        statusCode: 301,
      },
    ];

    if (propertyDemoEnabled) {
      return moved;
    }

    return [
      ...moved,
      {
        source: "/properties",
        destination: "/annonce-exemple",
        permanent: false,
      },
      {
        source: "/properties/:path*",
        destination: "/annonce-exemple",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
