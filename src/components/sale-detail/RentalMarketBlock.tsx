"use client";

import { RentSourceNotice } from "@/components/RentSourceNotice";
import { estimateSaleGrossYieldRange } from "@/lib/geo";
import { feeRegimeKeyForSale } from "@/lib/fee-regime-key";
import { formatRentPerM2 } from "@/lib/format/numbers";
import {
  HOUSING_TENSION_NOTE,
  tensionAttribution,
  housingTensionLine,
  type HousingTension,
} from "@/lib/housing-tension";
import { formatRentSourceDate, isAnilRentReference } from "@/lib/rent-source-notice";
import type { RentReference, RentSegment } from "@/lib/rent-reference";
import type { AuctionSale } from "@/lib/types";
import { rentNature } from "@/lib/rent-nature";
import {
  PUBLIC_YIELD_LABEL,
  publicYieldText,
  YIELD_WITHHELD_PARTIAL_RIGHTS,
} from "@/lib/public-rental-yield";
import { presumedSurfaceNote } from "@/lib/presumed-surface";
import type { SaleSurface } from "@/lib/surface";

/** Titre du bloc (n° 44). */
export const RENTAL_MARKET_TITLE = "Marché locatif (estimation)";

const SEGMENT_LABELS: Record<RentSegment, string> = {
  apt_all: "appartements",
  apt_1_2: "petits appartements (T1-T2)",
  apt_3p: "appartements de trois pièces et plus",
  house: "maisons",
};

const countFormat = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });

type MarketSale = Parameters<typeof estimateSaleGrossYieldRange>[0];

/**
 * Bloc « Marché locatif (estimation) » de la fiche : loyer d’annonce de la carte de l’ANIL (charges comprises) avec
 * sa fourchette et le nombre d’annonces, « loyer de maille » quand la source l’est, rendement brut à la mise à prix en
 * fourchette quand la référence est indicative (calculé sur une surface présumée, il le dit : `presumedSurfaceNote`),
 * zonage tendu (TLV) en ligne neutre, et les mentions de source
 * obligatoires. Rien d’autre : aucun conseil, aucune promesse de gain. Chargé à la demande
 * (`RentalMarketBlockLazy`).
 *
 * Sans loyer de la carte de l’ANIL (repli départemental, bien qui n’est pas un logement), seul le zonage s’affiche ;
 * sans l’un ni l’autre, le bloc n’affiche rien.
 */
export function RentalMarketBlock({
  sale,
  startingPriceEur,
  surface,
  reference,
  tension,
  partialRights = false,
  yieldHidden = false,
  className = "mx-auto w-full max-w-[1380px] px-4 sm:px-6 lg:px-8",
}: {
  /**
   * La vente (type, département, conditions) : détermine les frais d’acquisition du rendement ; un
   * bien occupé n’en a pas (`rentalYieldWithheldReason`).
   */
  sale: MarketSale & { occupancy_status?: string | null };
  /** Mise à prix lisible par ce compte ; `null` : non lisible, aucun rendement. */
  startingPriceEur: number | null;
  /** Surface de la vente (`getSaleSurface`) : présumée, le rendement le dit. */
  surface: Pick<SaleSurface, "value" | "kind">;
  reference: RentReference | null;
  tension: HousingTension | null;
  /** L'annonce mentionne un droit partiel : le motif à la place du rendement. */
  partialRights?: boolean;
  /** On ne sait pas si elle en mentionne un : pas de rendement, sans motif. */
  yieldHidden?: boolean;
  className?: string;
}) {
  const anil = isAnilRentReference(reference) ? reference : null;
  if (!anil && !tension) return null;

  // Le régime de la vente doit être connu : vente notariale aux conditions illisibles ou vente domaniale, les frais
  // seraient ceux d’un autre type de vente.
  const regimeKnown = feeRegimeKeyForSale(sale as AuctionSale) != null;
  const range =
    anil && regimeKnown && startingPriceEur != null && startingPriceEur > 0
      ? estimateSaleGrossYieldRange(
          { ...sale, starting_price_eur: startingPriceEur },
          surface.value,
          anil,
        )
      : null;
  const yieldValue = range && anil ? publicYieldText(range, anil.reliability) : null;
  const surfaceNote = presumedSurfaceNote(surface);
  const low = anil?.lowPerM2;
  const high = anil?.highPerM2;
  const observations = anil?.observations;

  return (
    <section
      aria-labelledby="rental-market-title"
      data-testid="rental-market-block"
      className={className}
    >
      <div className="rounded-lg border border-line-soft bg-white p-4 text-sm text-foreground">
        <h2 id="rental-market-title" className="font-display text-lg font-semibold text-brand-navy">
          {RENTAL_MARKET_TITLE}
        </h2>
        {anil ? (
          <div className="mt-2 space-y-1.5">
            <p>
              Loyer d’annonce estimé, {SEGMENT_LABELS[anil.segment ?? "apt_all"]} :{" "}
              <strong>{formatRentPerM2(anil.rentPerM2)} par mois</strong>, charges comprises
              {low != null && high != null
                ? ` (fourchette de ${formatRentPerM2(Math.min(low, high))} à ${formatRentPerM2(Math.max(low, high))})`
                : ""}
              .
            </p>
            {observations != null ? (
              <p>
                {countFormat.format(observations)}{" "}
                {observations > 1 ? "annonces observées" : "annonce observée"} dans la commune.
              </p>
            ) : null}
            <p className="text-ink-soft">{rentNature(anil)}</p>
            {yieldValue && partialRights ? (
              <p>
                {PUBLIC_YIELD_LABEL} : {YIELD_WITHHELD_PARTIAL_RIGHTS}.
              </p>
            ) : yieldValue && !yieldHidden ? (
              <p>
                {PUBLIC_YIELD_LABEL} : <strong>{yieldValue}</strong>
                {surfaceNote ? (
                  <span className="mt-1 block text-xs text-ink-soft">{surfaceNote}</span>
                ) : null}
                <span className="mt-1 block text-xs text-ink-soft">
                  Calculé sur la mise à prix, avec les frais d’acquisition estimés du type de vente.
                  Si la vente se conclut au-dessus de la mise à prix, le rendement est plus faible.
                  Estimation, pas une promesse de gain.
                </span>
              </p>
            ) : null}
          </div>
        ) : null}
        {tension ? (
          <p className="mt-2" data-testid="housing-tension-line">
            {housingTensionLine(tension.zoning)}{" "}
            <span className="text-ink-soft">{HOUSING_TENSION_NOTE}</span>
          </p>
        ) : null}
        <div className="mt-3 space-y-1">
          {anil ? <RentSourceNotice reference={anil} /> : null}
          {tension ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {tensionAttribution(formatRentSourceDate(tension.sourceUpdatedOn))}
              {tension.sourceUrl ? (
                <>
                  {" "}
                  <a
                    href={tension.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline"
                  >
                    Source : data.gouv.fr
                  </a>
                </>
              ) : null}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
