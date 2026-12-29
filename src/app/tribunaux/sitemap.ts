import type { MetadataRoute } from "next";
import { siteOrigin } from "@/lib/site-url";
import { TRIBUNAL_PAGES_PATH } from "@/lib/tribunal-code-path";
import { FORMER_TRIBUNAL_ADDRESSES_REDIRECTED_ON, FORMER_TRIBUNAL_SLUGS } from "./former-addresses";

// `/tribunaux/sitemap.xml`, temporaire (voir `former-addresses.ts`). Read on request so that the origin
// (SITE_URL) is the one of the running deployment, not the one of the build.
export const dynamic = "force-dynamic";

export default function sitemap(): MetadataRoute.Sitemap {
  const origin = siteOrigin();
  return FORMER_TRIBUNAL_SLUGS.map((slug) => ({
    url: `${origin}${TRIBUNAL_PAGES_PATH}/${slug}`,
    lastModified: FORMER_TRIBUNAL_ADDRESSES_REDIRECTED_ON,
  }));
}
