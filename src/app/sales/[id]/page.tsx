import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { serverEnv } from "@/lib/env";
import { openFeeRegimesFromEnv } from "@/lib/fee-regime.server";
import { publicNextSalePricesText } from "@/lib/next-sale-prices.server";
import { saleMentionsPartialRights } from "@/lib/partial-rights.server";
import { publicRentalYield } from "@/lib/public-rental-yield";
import { publicStartingPriceFees } from "@/lib/public-starting-price-fees";
import { lookupPublicSale } from "@/lib/public-sale.server";
import { loadSaleHousingTension, loadSaleRentReference } from "@/lib/rent-reference.server";
import {
  GENERIC_SALE_SEO_TITLE,
  isIndexablePublicSale,
  saleSeoDescription,
  saleSeoTitle,
  saleStructuredData,
  type SaleWhen,
} from "@/lib/seo";
import { pageMetadata } from "@/lib/page-metadata";
import { saleFurtherLinks } from "@/lib/sale-further-links";
import { publicSaleOverNotice } from "@/lib/sale-over-notice";
import { getSaleProcedure, salePublicPreview } from "@/lib/sale-procedure";
import { SaleHearingNav } from "@/components/sale-detail/SaleHearingNav";
import { saleHearing } from "@/lib/sale-hearing";
import { loadSaleTribunalPage } from "@/lib/sale-tribunal-page.server";
import { tryLoadSaleHearings } from "@/lib/upcoming-hearings.server";
import { postponedSaleDay, saleDueDate } from "@/lib/sale-window";
import type { AuctionSale, SaleVenueType } from "@/lib/types";
import { siteOrigin } from "@/lib/site-url";
import { SaleDetailPage } from "./sale-detail-page";
import { jsonLdString } from "@/lib/json-ld";

type PageProps = {
  params: Promise<{ id: string }>;
};

const NOT_INDEXED = { index: false, follow: false } as const;
/** A thin page stays out of the index, but its links (to the catalogue, courts…) are followed. */
const THIN_PAGE = { index: false, follow: true } as const;

/**
 * Délai maximal de la lecture du loyer de référence dans le rendu de la fiche. Elle fait deux
 * allers-retours Supabase en série derrière la lecture de la vente : une base lente bloquerait la
 * première visite. Passé le délai, la fiche part avec le repli départemental (comme si la lecture
 * avait échoué, voir `loadSaleRentReference`), et la page est régénérée au bout d'une heure.
 */
const RENT_REFERENCE_TIMEOUT_MS = 1_500;

/** `load`, ou `null` passé le délai : la génération de la fiche n'attend jamais une lecture annexe. */
async function withinDeadline<T>(load: Promise<T>, timeoutMs: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    return await Promise.race([load, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function rentReferenceWithinDeadline(
  sale: Parameters<typeof loadSaleRentReference>[0],
): Promise<Awaited<ReturnType<typeof loadSaleRentReference>>> {
  return withinDeadline(loadSaleRentReference(sale), RENT_REFERENCE_TIMEOUT_MS);
}

/**
 * Délai maximal de la lecture des audiences (bandeau des ventes de la même audience). Elle est en
 * cache une heure ; cache expiré et base lente, la fiche part sans bandeau plutôt que d'attendre.
 */
const HEARINGS_TIMEOUT_MS = 1_500;

/** Délai maximal de la lecture de l'adresse du tribunal : au-delà, la fiche garde le lien par code. */
const TRIBUNAL_PAGE_TIMEOUT_MS = 1_500;

/** Délai maximal de la lecture d'un droit partiel dans l'annonce : au-delà, la fiche part sans rendement. */
const PARTIAL_RIGHTS_TIMEOUT_MS = 1_500;

/** Le statut et la clôture que les textes de la page écrivent à la place de la date enregistrée. */
function saleWhen(sale: AuctionSale, venueType: SaleVenueType, now: Date): SaleWhen {
  const due = saleDueDate(sale, now);
  return {
    over: publicSaleOverNotice(sale, venueType, now)?.status,
    closesAt: due.closing ? due.date : null,
  };
}

function salePath(saleId: string): string {
  return `/sales/${saleId.toLowerCase()}`;
}

// The public page of a sale is identical for every visitor: it is generated on
// first request, served from the cache, and refreshed at most every hour. The database
// read itself is cached and tagged `sale-<id>` in `lookupPublicSale`; the pipeline expires
// the tag and this page through `POST /api/pipeline/revalidate-sale` (P6-06). The value below
// must equal PUBLIC_SALE_REVALIDATE_SECONDS (a test checks it): Next.js wants a literal.
// An unknown sale calls notFound(): the response carries the 404 page, a real 404 status and
// `noindex`. An identifier removed by a duplicate merge calls permanentRedirect() to the kept sale
// (308), under the same condition. The status is fixed by the first streamed chunk: it stays right
// because no Suspense boundary sits above the page. There is deliberately no `loading.tsx` here nor in
// `/sales` (removed on 02/12/2026), and no root `app/loading.tsx` (it made `/comparaisons/<unknown>` a
// 200). Under such a boundary, React moved the whole page (h1 included) out of its place into a
// `<div hidden>` at the end of the HTML, swapped in by a script, as soon as it weighed more than
// 12.8 kB, even in a static generation: a reader without JavaScript (most AI assistants, which read
// these pages far more than any other) saw "Chargement de l'annonce…" where the content should be.
// `src/app/sales-no-loading-boundary.test.ts` keeps the files from coming back, and
// `scripts/check-production-smoke.mjs` checks that an unknown identifier answers 404.
// An hour, not 5 minutes (30/10/2026): the pipeline expires a sale as soon as it changes, and the
// periodic regenerations of ~1 000 pages, mostly requested by crawlers, exceeded the ISR writes of
// the Vercel plan.
export const revalidate = 3600;

export async function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  const lookup = await lookupPublicSale(id);

  // A merged duplicate only redirects (see Page): nothing to announce, nothing to index.
  if (lookup.status === "merged") {
    return { title: GENERIC_SALE_SEO_TITLE, robots: NOT_INDEXED };
  }

  // A sale that is not in the public catalogue must never be indexed, and the
  // generic title is kept when the server could not read the sale at all.
  if (lookup.status !== "found") {
    return {
      title: lookup.status === "missing" ? "Annonce introuvable" : GENERIC_SALE_SEO_TITLE,
      robots: NOT_INDEXED,
    };
  }

  // The root layout template appends " - Immojudis": the title must not repeat it.
  const { venueType } = getSaleProcedure(lookup.sale);
  const title = saleSeoTitle(lookup.sale, venueType);
  const when = saleWhen(lookup.sale, venueType, new Date());
  const description = saleSeoDescription(lookup.sale, venueType, when);
  // The identifier of the URL is case-insensitive: the address announced to search engines is
  // always the lower-case one of the sale itself.
  const path = salePath(lookup.sale.id);
  // The database verdict (same predicate as the sitemap) wins; the TypeScript copy only decides
  // while that function is not deployed.
  const indexable = lookup.indexable ?? isIndexablePublicSale(lookup.sale);
  return {
    ...(indexable ? {} : { robots: THIN_PAGE }),
    ...pageMetadata({ path, title, description }),
  };
}

export default async function Page({ params }: PageProps) {
  const { id } = await params;
  const lookup = await lookupPublicSale(id);
  // Answered while the page is generated as a whole, before anything is streamed: crawlers get
  // a real 404 status (see the note on `revalidate`).
  if (lookup.status === "missing") notFound();
  // A duplicate merged into another sale: permanent redirect (308) to the sale that was kept, which
  // is in the public catalogue. Same moment as the 404 above, before anything is streamed.
  if (lookup.status === "merged") permanentRedirect(salePath(lookup.targetId));

  const sale = lookup.status === "found" ? lookup.sale : null;
  // La procédure de la vente est lue et validée ici, une fois : la fiche publique la reçoit toute prête et
  // son JavaScript ne charge pas le schéma (budget de JavaScript client, voir `check-build-budgets.mjs`).
  const preview = sale ? salePublicPreview(sale) : null;
  // Loyer de référence de la commune (carte ANIL), lu côté serveur : le navigateur ne lit jamais la
  // table. Le rapport enregistré lit la même référence, pour que les deux plafonds restent égaux.
  // Le zonage « zone tendue » de la commune (fait neutre du bloc « Marché locatif ») se lit au même endroit.
  // Les audiences publiques des 30 prochains jours (une lecture mise en cache, commune à
  // toutes les fiches) : la fiche y retrouve les autres ventes de son audience. Base en panne ou
  // vente hors de la liste : pas de bandeau.
  const [rentReference, housingTension, hearings, partialRights, tribunalPage] = sale
    ? await Promise.all([
        rentReferenceWithinDeadline(sale),
        loadSaleHousingTension(sale),
        withinDeadline(tryLoadSaleHearings(), HEARINGS_TIMEOUT_MS),
        withinDeadline(saleMentionsPartialRights(sale.id), PARTIAL_RIGHTS_TIMEOUT_MS),
        sale.tribunal_code
          ? withinDeadline(loadSaleTribunalPage(sale.tribunal_code), TRIBUNAL_PAGE_TIMEOUT_MS)
          : null,
      ])
    : [null, null, null, null, null];
  const hearing =
    sale && hearings?.status === "ok" ? saleHearing(hearings.hearings, sale.id) : null;
  // Rendement brut de la fiche publique, calculé ici : le navigateur n'embarque pas le calcul des frais.
  const rentalYield = sale ? publicRentalYield(sale, rentReference, partialRights) : null;
  const openFeeRegimes = openFeeRegimesFromEnv();
  // Frais de la vente à la mise à prix (calcul en cascade de la fiche publique), calculés ici pour la même raison.
  const startingPriceFees = sale ? publicStartingPriceFees(sale, openFeeRegimes) : null;
  const furtherLinks = saleFurtherLinks(
    id.toLowerCase(),
    sale?.department,
    preview?.procedure.venueType === "tribunal" ? tribunalPage : null,
  );
  const now = new Date();
  const structuredData = preview
    ? saleStructuredData(
        { ...preview.sale, id: preview.sale.id.toLowerCase() },
        preview.procedure.venueType,
        {
          origin: siteOrigin(),
          ...saleWhen(preview.sale, preview.procedure.venueType, now),
          newDay: postponedSaleDay(preview.sale, now),
        },
      )
    : null;

  return (
    <>
      {structuredData ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: jsonLdString(structuredData),
          }}
        />
      ) : null}
      <SaleDetailPage
        // Minuscules, comme l'adresse canonique : les appels de la fiche et la comparaison avec les
        // favoris ou les ventes débloquées sont sensibles à la casse (adresse saisie en majuscules).
        id={id.toLowerCase()}
        initialData={{ sale: null, preview }}
        adjudicationStatisticsEnabled={serverEnv().adjudicationPriceStatisticsEnabled}
        openFeeRegimes={openFeeRegimes}
        rentReference={rentReference}
        housingTension={housingTension}
        rentalYield={rentalYield}
        partialRights={partialRights}
        startingPriceFees={startingPriceFees}
        tribunalPath={tribunalPage?.path}
        furtherLinks={furtherLinks}
        hearingNav={
          hearing ? (
            <SaleHearingNav
              hearing={hearing}
              tribunalPath={
                hearing.tribunalCode === sale?.tribunal_code ? tribunalPage?.path : undefined
              }
            />
          ) : null
        }
        nextSalePrices={publicNextSalePricesText()}
      />
    </>
  );
}
