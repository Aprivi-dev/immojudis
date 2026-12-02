import { indexNowKey } from "@/lib/indexnow";
import { isSiteIndexable } from "@/lib/seo-indexing";

// Read at every request, like /robots.txt and /llms.txt: the key and the indexing switch are
// environment variables.
export const dynamic = "force-dynamic";

const TEXT = "text/plain; charset=utf-8";

/**
 * `/indexnow-key.txt`: the IndexNow key of the site, which proves to the search engines that the
 * submissions of `submitToIndexNow` come from its owner (`keyLocation`, see `src/lib/indexnow.ts`).
 * A plain 404 while no key is configured or while the site is closed to search engines.
 */
export function GET() {
  const key = isSiteIndexable() ? indexNowKey() : null;
  if (!key) {
    return new Response("Not found\n", { status: 404, headers: { "content-type": TEXT } });
  }
  return new Response(key, {
    headers: { "content-type": TEXT, "cache-control": "public, max-age=0, s-maxage=300" },
  });
}
