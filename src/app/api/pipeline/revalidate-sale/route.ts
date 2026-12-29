import "server-only";
import { revalidatePath, revalidateTag } from "next/cache";
import { after, NextResponse } from "next/server";
import { z } from "zod";
import { pipelineCallbackAuthorized } from "@/lib/cron-auth";
import { DEPARTMENT_PAGES_PATH } from "@/lib/department-pages";
import { submitToIndexNow } from "@/lib/indexnow";
import { DEPARTMENT_CATALOGUE_CACHE_TAG } from "@/lib/department-pages.server";
import { PUBLIC_CATALOGUE_CACHE_TAG } from "@/lib/public-catalogue.server";
import { publicSaleCacheTag } from "@/lib/public-sale.server";
import { SITEMAP_CACHE_TAG } from "@/lib/public-sitemap.server";
import { UUID_PATTERN } from "@/lib/uuid";
import { PUBLIC_TRIBUNAL_ACTIVITY_CACHE_TAG } from "@/lib/public-tribunal-activity.server";
import { resolveRequestId } from "@/lib/request-id";
import { SALE_LANDING_KEYS, SALE_LANDING_PAGES } from "@/lib/sale-landing-pages";
import { warmSalePages } from "@/lib/sale-page-warmup";
import {
  SALES_DEFAULT_PATH,
  SALES_ISR_PAGES,
  SALES_PAGE_VARIANTS_ROUTE,
  SALES_PATH,
} from "@/lib/sales-isr";
import { TRIBUNAL_PAGES_PATH } from "@/lib/tribunal-pages";
import { TRIBUNAL_SALES_CACHE_TAG } from "@/lib/tribunal-pages.server";
import { HEARINGS_PATH } from "@/lib/upcoming-hearings";
import { HEARINGS_CACHE_TAG } from "@/lib/upcoming-hearings.server";
import {
  pagesListingSales,
  salePagesOfSameCourts,
  type SaleListing,
} from "@/lib/withdrawn-sale-pages.server";

const MAX_SALES_PER_CALL = 100;

// The warm-up runs in `after()`, inside this budget: four list pages at 4 at a time and 5 s each.
export const maxDuration = 60;

const saleIdSchema = z.string().regex(UUID_PATTERN, "Identifiant de vente invalide.");
// Texte libre : un lieu inconnu fait expirer toutes les pages, il ne refuse pas l'appel.
const listingKeySchema = z.string().nullable();
const bodySchema = z.union([
  z.object({ saleId: saleIdSchema }).strict(),
  z
    .object({
      saleIds: z.array(saleIdSchema).min(1).max(MAX_SALES_PER_CALL),
      listedOn: z
        .array(z.object({ tribunal: listingKeySchema, department: listingKeySchema }).strict())
        .min(1)
        .max(MAX_SALES_PER_CALL)
        .optional(),
    })
    .strict(),
]);

/**
 * Cache invalidation called by the data pipeline once it has changed a sale (P6-06).
 *
 * `POST /api/pipeline/revalidate-sale` with `Authorization: Bearer $PIPELINE_CALLBACK_SECRET`
 * (while that variable is unset, `CRON_SECRET` is still accepted: see `pipelineCallbackAuthorized`)
 * and a JSON body `{ "saleId": "<uuid>" }`
 * or `{ "saleIds": ["<uuid>", ...] }` (at most 100). For every sale it expires the
 * `sale-<id>` data-cache tag and the cached page `/sales/<id>`: the next visitor triggers
 * a fresh read instead of waiting for the 5-minute revalidation.
 *
 * The call also expires, once per call whatever the number of sales, the pages that list sales
 * without being their own page: the tribunal and department pages (see `listedOn` below), their two
 * indexes (`/tribunaux`, `/ventes-encheres-immobilieres`), the home page, which counts the departments,
 * the upcoming hearings (`/audiences-a-venir`) and the sale pages that link to the other sales of the
 * same hearing.
 * A withdrawn sale must leave them as soon as it leaves its own page. Same for the pages by type of
 * property or sale (`/maison-aux-encheres`…, data cache tagged `public-catalogue`) and for
 * the sitemaps: the sales list (`public-sitemap` tag, read by `/sales/sitemap/<n>.xml`) and `/sitemap.xml`,
 * whose courts and departments follow the same rule as their `robots` tag. Without them a
 * withdrawn sale stayed listed (a 404 in the sitemap) and a page that no longer met it
 * stayed announced while already `noindex`, which the Search Console reports. And the catalogue pages: the
 * `public-catalogue` data-cache tag (first page, 5 minutes) and the static page that serves the
 * bare `/sales`. A sale that is withdrawn, cancelled or changed must leave `/sales` as soon as it
 * leaves its own page, not 5 to 10 minutes later. The pipeline must therefore announce those
 * sales too, not only the new ones.
 *
 * `listedOn`, optional next to `saleIds`, says where the sales were listed: the court and the
 * department of each, `null` for none. Only the tribunal and department pages that showed them
 * (`pagesListingSales`) and the sale pages of the same courts (`salePagesOfSameCourts`) are then expired.
 * Without it, or when a list cannot be complete, all of them are.
 *
 * Once the response is sent (`after()`), the list pages most visited by people are requested once on
 * the public origin so that they are regenerated before the first visitor arrives: `/sales` itself and
 * its pages 2 and 3 (rewritten to the static pages expired above) and the upcoming hearings. The pages
 * of the sales and of the courts are left to their first visitor (often a crawler): warming them after
 * each of the ~50 daily pipeline runs regenerated up to 32 pages per call that nobody had asked for, and
 * exceeded the ISR writes and active CPU of the Vercel plan (30/10/2026). That warm-up never delays nor
 * fails the response (see `warmSalePages`).
 *
 * Also after the response, the pages of the announced sales are submitted once to IndexNow (Bing and
 * the engines that share its feed), so that a new, changed or withdrawn sale is read without waiting
 * for a crawl. Nothing is sent without `INDEXNOW_KEY` or while the site is closed to indexing, and a
 * refusal never fails the call (see `submitToIndexNow`).
 *
 * What this route cannot purge: the CDN copies of `/api/catalogue/preview` and of the `.ics` export
 * (`/api/sales/<id>/calendar`). Purging them by tag needs `invalidateByTag` of `@vercel/functions`,
 * which the repository does not depend on; both routes therefore keep their answer for 60 s only (see
 * `PREVIEW_CDN_MAX_AGE_SECONDS` and `CALENDAR_CACHE_SECONDS`).
 */
export async function POST(request: Request) {
  const requestId = resolveRequestId(request.headers.get("x-request-id"));
  const headers = { "cache-control": "no-store", "x-request-id": requestId };

  if (!pipelineCallbackAuthorized(request)) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized", code: "AUTH_REQUIRED", requestId },
      { status: 401, headers },
    );
  }

  const payload = bodySchema.safeParse(await readJson(request));
  if (!payload.success) {
    return NextResponse.json(
      {
        ok: false,
        error: `Corps attendu : { "saleId": "<uuid>" } ou { "saleIds": [<uuid>, ...] } (${MAX_SALES_PER_CALL} au plus).`,
        code: "INVALID_REQUEST",
        requestId,
      },
      { status: 400, headers },
    );
  }

  const ids = [
    ...new Set(
      ("saleId" in payload.data ? [payload.data.saleId] : payload.data.saleIds).map((id) =>
        id.toLowerCase(),
      ),
    ),
  ];
  for (const id of ids) {
    // `expire: 0`: no stale copy is served, the next request reads the database.
    revalidateTag(publicSaleCacheTag(id), { expire: 0 });
    revalidatePath(`/sales/${id}`);
  }
  // The catalogue lists the sale whatever its id: once per call, not once per sale.
  revalidateTag(PUBLIC_CATALOGUE_CACHE_TAG, { expire: 0 });
  // The destination of the rewrite, not `/sales`: `revalidatePath` works on the route files, and
  // the proxy (which rewrites `/sales` to this page) does not run for revalidations.
  revalidatePath(SALES_DEFAULT_PATH);
  // Pages 2 et 3 du catalogue (variantes statiques `/sales/defaut/[page]`) : même durée de vie, même
  // retrait d'une vente. Le motif de la route, avec le type « page », les couvre toutes.
  revalidatePath(SALES_PAGE_VARIANTS_ROUTE, "page");
  // Audiences à venir, index des tribunaux et des départements, et accueil,
  // qui compte les départements : toute vente retirée peut les changer.
  revalidatePath(HEARINGS_PATH);
  revalidatePath(TRIBUNAL_PAGES_PATH);
  revalidatePath(DEPARTMENT_PAGES_PATH);
  revalidatePath("/");
  const listedOn = "listedOn" in payload.data ? payload.data.listedOn : undefined;
  await expireTribunalAndDepartmentPages(listedOn);
  await expireSalePagesOfSameHearing(listedOn);
  // Pages par type de bien ou de vente (`/maison-aux-encheres`…) : leurs lectures sont sous
  // l'étiquette du catalogue public, expirée plus haut ; les pages elles-mêmes (une heure) ici.
  for (const key of SALE_LANDING_KEYS) revalidatePath(SALE_LANDING_PAGES[key].path);
  // Sitemaps : la liste des ventes (lue à chaque demande de `/sales/sitemap/<n>.xml`, mise en cache une
  // heure) et `/sitemap.xml` (ISR, une heure), qui suit les seuils des tribunaux et des départements.
  // Reconstruits à la prochaine visite d'un robot, pas maintenant.
  revalidateTag(SITEMAP_CACHE_TAG, { expire: 0 });
  revalidatePath("/sitemap.xml");
  // One GET on the public `/sales` and its static pages 2 and 3 (the proxy rewrites them to the
  // variants just expired) and on the hearings, after the response: it cannot call this route back.
  after(async () => {
    await warmSalePages([], {
      requestId,
      extraPaths: [
        SALES_PATH,
        ...SALES_ISR_PAGES.map((page) => `${SALES_PATH}?page=${page}`),
        HEARINGS_PATH,
      ],
    });
    // After the warm-up: the engines are told once the list pages are fresh again.
    await submitToIndexNow(
      ids.map((id) => `${SALES_PATH}/${id}`),
      { requestId },
    );
  });

  return NextResponse.json(
    { ok: true, revalidated: ids.map(publicSaleCacheTag), requestId },
    { headers },
  );
}

/**
 * Une étiquette de données expire toutes les pages qui ont lu ces données. Les lectures partagées par
 * ces pages (activité des tribunaux, catalogue des départements) ne sont donc expirées par étiquette
 * que pour les expirer toutes. Sinon le chemin suffit : une page expirée par son chemin relit ses
 * données au lieu de reprendre celles du cache, et les remet en cache pour les autres.
 */
async function expireTribunalAndDepartmentPages(listedOn: SaleListing[] | undefined) {
  const pages = listedOn ? await pagesListingSales(listedOn) : null;
  if (pages) {
    for (const page of pages) revalidatePath(page);
    return;
  }
  revalidateTag(TRIBUNAL_SALES_CACHE_TAG, { expire: 0 });
  revalidateTag(PUBLIC_TRIBUNAL_ACTIVITY_CACHE_TAG, { expire: 0 });
  revalidateTag(DEPARTMENT_CATALOGUE_CACHE_TAG, { expire: 0 });
  // Routes dynamiques : le motif avec le type « page » les couvre toutes.
  revalidatePath(`${TRIBUNAL_PAGES_PATH}/[slug]`, "page");
  revalidatePath(`${DEPARTMENT_PAGES_PATH}/[departement]`, "page");
}

/** Chaque fiche lit les audiences à venir : leur étiquette, elle aussi, les expire toutes. */
async function expireSalePagesOfSameHearing(listedOn: SaleListing[] | undefined) {
  const pages = listedOn ? await salePagesOfSameCourts(listedOn) : null;
  if (pages) for (const page of pages) revalidatePath(page);
  else revalidateTag(HEARINGS_CACHE_TAG, { expire: 0 });
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}
