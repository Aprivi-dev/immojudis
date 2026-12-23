"use client";

import { RentSourceNotice } from "@/components/RentSourceNotice";
import { Badge } from "@/components/ui/primitives";
import {
  HOUSING_TENSION_NOTE,
  housingTensionLine,
  tensionAttribution,
  type HousingTension,
} from "@/lib/housing-tension";
import { formatRentPerM2 } from "@/lib/format/numbers";
import type { RentReference, RentReferenceSource, RentSegment } from "@/lib/rent-reference";
import { formatRentSourceDate, isAnilRentReference } from "@/lib/rent-source-notice";
import {
  PUBLIC_MONTHLY_RENT_LABEL,
  PUBLIC_YIELD_LABEL,
  PUBLIC_YIELD_NOT_SIGNIFICANT_NOTE,
  type PublicRentalYield,
} from "@/lib/public-rental-yield";
import styles from "./SalePublicPreview.module.css";
import { rentNature } from "@/lib/rent-nature";

/** Le segment dans la phrase : « le loyer d'annonce des appartements ». */
const SEGMENT_PHRASES: Record<RentSegment, string> = {
  apt_all: "des appartements",
  apt_1_2: "des petits appartements (T1-T2)",
  apt_3p: "des appartements de trois pièces et plus",
  house: "des maisons",
};

/** Où l'estimation a été calculée : la phrase ne dit « dans la commune » que pour une estimation communale. */
const PLACE_PHRASES: Record<Exclude<RentReferenceSource, "department_estimate">, string> = {
  anil_commune: "Dans la commune",
  anil_maille: "Pour la commune et ses voisines (loyer de maille)",
  anil_epci: "Dans l’intercommunalité",
  anil_arrondissements_median: "Dans la ville, tous arrondissements",
  anil_department_median: "Dans le département",
};

const countFormat = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });

/**
 * Section « Marché local » de la fiche publique : les chiffres du bloc « Marché locatif » (loyer
 * d'annonce de la carte de l'ANIL, fourchette, annonces observées, rendement brut à la mise à prix,
 * zonage tendu, mentions de source), mis en phrase, nombres surlignés et fourchette en réglette.
 * Aucune donnée de plus que le bloc des comptes. Sans loyer ANIL ni zonage, rien n'est rendu.
 */
export function SalePublicRentalMarket({
  reference,
  tension,
  yieldValue,
}: {
  reference: RentReference | null;
  tension: HousingTension | null;
  /**
   * Rendement brut à la mise à prix, calculé par le serveur (`publicRentalYield`), ou loyer mensuel
   * estimé quand ce rendement n'est pas significatif, ou pourquoi il n'est pas donné ; `null` : aucun.
   */
  yieldValue: PublicRentalYield | null;
}) {
  const anil = isAnilRentReference(reference) ? reference : null;
  if (!anil && !tension) return null;

  const bounds =
    anil?.lowPerM2 != null && anil.highPerM2 != null && anil.lowPerM2 !== anil.highPerM2
      ? ([
          Math.min(anil.lowPerM2, anil.highPerM2),
          Math.max(anil.lowPerM2, anil.highPerM2),
        ] as const)
      : null;
  const tick =
    anil && bounds
      ? Math.min(100, Math.max(0, ((anil.rentPerM2 - bounds[0]) / (bounds[1] - bounds[0])) * 100))
      : null;
  const observations = anil?.observations;

  return (
    <div data-testid="rental-market-block">
      {anil ? (
        <>
          <p className={styles.say}>
            {PLACE_PHRASES[anil.source as keyof typeof PLACE_PHRASES] ?? "Dans le secteur"}, le
            loyer d’annonce {SEGMENT_PHRASES[anil.segment ?? "apt_all"]} est estimé à{" "}
            <span className={styles.mark}>{formatRentPerM2(anil.rentPerM2)}</span> par mois, charges
            comprises
            {observations != null ? (
              <>
                , d’après <span className={styles.mark}>{countFormat.format(observations)}</span>{" "}
                {observations > 1 ? "annonces observées" : "annonce observée"} dans la commune
              </>
            ) : null}
            .
          </p>
          {bounds && tick != null ? (
            <div className={styles.range}>
              <p className="sr-only">
                Fourchette de {formatRentPerM2(bounds[0])} à {formatRentPerM2(bounds[1])}.
              </p>
              <div className={styles.rangeTrack} aria-hidden>
                <span className={styles.rangeTick} style={{ left: `${tick}%` }} />
              </div>
              <div className={styles.rangeLabels} aria-hidden>
                <span>{formatRentPerM2(bounds[0])}</span>
                <b>{formatRentPerM2(anil.rentPerM2)} estimé</b>
                <span>{formatRentPerM2(bounds[1])}</span>
              </div>
            </div>
          ) : null}
          <p className={styles.fine}>{rentNature(anil)}</p>
          {anil && yieldValue?.kind === "rent" ? (
            <p className={styles.yield}>
              {PUBLIC_MONTHLY_RENT_LABEL} : <strong>{yieldValue.text}</strong>
              <span className={styles.fine}>{PUBLIC_YIELD_NOT_SIGNIFICANT_NOTE}</span>
            </p>
          ) : null}
          {anil && yieldValue?.kind === "withheld" ? (
            <p className={styles.yield}>
              {PUBLIC_YIELD_LABEL} : {yieldValue.text}.
            </p>
          ) : null}
          {anil && yieldValue?.kind === "yield" ? (
            <p className={styles.yield}>
              {PUBLIC_YIELD_LABEL} : <strong>{yieldValue.text}</strong>
              <span className={styles.fine}>
                Calculé sur la mise à prix, avec les frais d’acquisition estimés du type de vente.
                Si la vente se conclut au-dessus de la mise à prix, le rendement est plus faible.
                Estimation, pas une promesse de gain.
              </span>
            </p>
          ) : null}
        </>
      ) : null}
      {tension ? (
        <p className={styles.zone} data-testid="housing-tension-line">
          <Badge tone="info">{housingTensionLine(tension.zoning).replace(/\.$/, "")}</Badge>
          <span>{HOUSING_TENSION_NOTE}</span>
        </p>
      ) : null}
      <div className={styles.sources}>
        {anil ? <RentSourceNotice reference={anil} className={styles.fine} /> : null}
        {tension ? (
          <p className={styles.fine}>
            {tensionAttribution(formatRentSourceDate(tension.sourceUpdatedOn))}
            {tension.sourceUrl ? (
              <>
                {" "}
                <a href={tension.sourceUrl} target="_blank" rel="noopener noreferrer">
                  Source : data.gouv.fr
                </a>
              </>
            ) : null}
          </p>
        ) : null}
      </div>
    </div>
  );
}
