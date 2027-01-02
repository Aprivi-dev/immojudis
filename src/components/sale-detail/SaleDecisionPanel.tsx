"use client";

import Link from "next/link";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { Terme } from "@/components/ceiling/Terme";
import { PointWave } from "@/components/sale-detail/PointWave";
import { RollingAmount } from "@/components/sale-detail/RollingAmount";
import { VisitorSignupInvite } from "@/components/sale-detail/VisitorSignupInvite";
import type {
  FreeValueReason,
  PriceSummaryCeiling,
  PriceSummaryValue,
} from "@/components/sale-detail/use-sale-price-summary";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import { getAiReviewFieldResult } from "@/lib/ai-review-guard";
import { guaranteeCheck, guaranteeOrigin, saleGuarantee } from "@/lib/auction-cost-analysis";
import {
  CEILING_PROFILES,
  CEILING_PROJECTS,
  ceilingsByWorks,
  type CeilingHypotheses,
} from "@/lib/bid-ceiling-engine";
import {
  getFactPresentation,
  getFactReliabilityForDisplay,
  type FactReliabilityMap,
} from "@/lib/fact-reliability";
import { formatPrice, upperFirst } from "@/lib/format";
import { unbrokenTime } from "@/lib/format/dates";
import { LAWYER_DAY_LABEL, lawyerSourceForDisplayedValue } from "@/lib/lawyer-fact-sources";
import { leaseMentionText } from "@/lib/lease-mention";
import { listingOccupation, listingSaleStatus, saleTimeConflict } from "@/lib/listing-evidence";
import { getListingPublicInformation } from "@/lib/listing-public-information";
import { MARKET_GAP_BAND_LABELS } from "@/lib/market-gap-band";
import { stateListingStatus } from "@/lib/property-characteristics";
import { SALE_TIME_CONFLICT_NOTE, saleKeyFacts } from "@/lib/sale-key-facts";
import { positiveListingNumber, saleMoment } from "@/lib/sale-listing";
import { getSaleProcedure } from "@/lib/sale-procedure";
import {
  announcedSaleEventLabel,
  participationModeLabel,
  saleProcedureIsConfirmed,
  stateSaleMethodLabel,
} from "@/lib/sale-procedure-labels";
import { saleTimeZone } from "@/lib/sale-timezone";
import { saleAppliedSchedule, saleClosesAt, saleDateIsStale, saleEndDate } from "@/lib/sale-window";
import type { AuctionSale, SaleVenueType } from "@/lib/types";
import { AiReviewField } from "./AiReviewField";
import { LawyerFactSourceNote } from "./LawyerFactSourceNote";
import { PublicListingFactSource } from "./ListingDataCoverage";
import { SALE_DETAIL_PIECES_HREF, type SaleDetailAction } from "./sale-detail-anchors";
import styles from "./SaleDecisionPanel.module.css";

/** « Habiter · Équilibré · sans travaux » : les hypothèses du plafond en une ligne. */
export function hypothesesSummary(h: CeilingHypotheses): string {
  const project = CEILING_PROJECTS.find((item) => item.key === h.project)?.label ?? null;
  const profile =
    h.customMarginPct != null
      ? `marge personnalisée ${h.customMarginPct} %`
      : (CEILING_PROFILES.find((item) => item.key === h.profile)?.label ?? null);
  const works =
    h.works.key === "aucun" || h.works.amount <= 0
      ? "sans travaux"
      : h.works.key === "devis"
        ? `travaux ${formatPrice(h.works.amount)}`
        : (ceilingsByWorks(h)
            .find((row) => row.key === h.works.key)
            ?.label.toLowerCase() ?? `travaux ${formatPrice(h.works.amount)}`);
  return [project, profile, works].filter(Boolean).join(" · ");
}

/** Le nom du prix de départ : panneau, réglette et barre du bas. */
export function startPriceLabel(venueType: SaleVenueType, byOffers: boolean): string {
  if (venueType === "state") return "Prix publié";
  return byOffers ? "Première offre possible" : "Mise à prix";
}

/** Une ligne du panneau : un libellé, sa valeur en face, et ce qu'il faut en savoir dessous. */
export function DecisionRow({
  label,
  children,
  note = null,
}: {
  label: ReactNode;
  children: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className={styles.row}>
      <dt>{label}</dt>
      <dd>{children}</dd>
      {note ? <dd className={styles.note}>{note}</dd> : null}
    </div>
  );
}

/** Le montant principal du panneau, sur toute sa largeur. */
function LeadAmount({ amount }: { amount: number }) {
  const text = formatPrice(amount);
  return (
    <p className={styles.amount} style={{ "--length": text.length } as CSSProperties}>
      <RollingAmount amount={amount} />
    </p>
  );
}

/**
 * L'écart du plafond au prix de départ, dit en toutes lettres et sans conseil : « 12 500 € au-dessus
 * de la mise à prix », « 8 000 € sous la mise à prix, à ces hypothèses ».
 */
export function ceilingStartGapLabel(gap: number, startTerm = "mise à prix"): string {
  if (gap === 0) return `Égale à la ${startTerm}`;
  return gap > 0
    ? `${formatPrice(gap)} au-dessus de la ${startTerm}`
    : `${formatPrice(-gap)} sous la ${startTerm}, à ces hypothèses`;
}

/**
 * Tête du panneau quand le compte lit le plafond : le montant, son écart avec le prix de départ, les
 * hypothèses qui l'ont donné et un lien pour les modifier. Sans plafond chiffré, ce qui manque.
 */
export function CeilingLead({
  label,
  ceiling,
  hypotheses,
  justUnlocked = false,
}: {
  label: ReactNode;
  ceiling: PriceSummaryCeiling | null;
  /** Le résumé des hypothèses (`hypothesesSummary`) ; absent sans plafond chiffré. */
  hypotheses: string | null;
  /** La vente vient d'être débloquée sur cette page : une vague de points découvre le montant. */
  justUnlocked?: boolean;
}) {
  const amount = ceiling?.kind === "amount" ? ceiling : null;
  // Le montant peut disparaître le temps d'un nouveau calcul : la vague ne rejoue pas à son retour.
  const [uncovered, setUncovered] = useState(false);
  return (
    <div className={styles.lead}>
      <div className={styles.label}>{label}</div>
      {amount ? (
        <LeadAmount amount={amount.amount} />
      ) : (
        <p className={`title-section ${styles.amountText}`}>
          {ceiling?.kind === "note" ? ceiling.note : "Non disponible pour cette vente"}
        </p>
      )}
      {amount?.startGap != null ? (
        <p>{ceilingStartGapLabel(amount.startGap, amount.startTerm)}</p>
      ) : null}
      {amount?.reminder ? <p>{amount.reminder}</p> : null}
      {hypotheses ? (
        <p className={styles.note}>
          {hypotheses}
          {amount?.reliability ? `. Fiabilité : ${amount.reliability.toLowerCase()}` : null}.{" "}
          <a href="#calculation" className={styles.link} aria-label="Modifier les hypothèses">
            Modifier
          </a>
        </p>
      ) : null}
      {justUnlocked && amount && !uncovered ? <PointWave onEnd={() => setUncovered(true)} /> : null}
    </div>
  );
}

/** Le plafond que ce compte ne lit pas encore, en une ligne. */
export function LockedCeilingRow({ label, action }: { label: ReactNode; action: ReactNode }) {
  return (
    <DecisionRow label={label} note={action}>
      {null}
    </DecisionRow>
  );
}

/**
 * La valeur du bien, au niveau que ce compte peut lire : un montant et sa fourchette, la fourchette
 * seule, le niveau d'écart sans montant. Un bien occupé ou d'occupation inconnue : le libellé dit que
 * la valeur n'en tient pas compte, et la note dit le motif (règle de `market-gap.ts`).
 */
export function MarketValueRow({
  value,
  withheld,
}: {
  value: PriceSummaryValue;
  withheld: FreeValueReason | null;
}) {
  if (value.kind === "band") {
    return (
      <DecisionRow label="Repère marché" note={MARKET_GAP_BAND_LABELS[value.band]}>
        {null}
      </DecisionRow>
    );
  }
  const notes = [
    value.kind === "amount" && value.range
      ? `${formatPrice(value.range.low)} – ${formatPrice(value.range.high)}, ${value.note}.`
      : value.kind === "amount"
        ? `${upperFirst(value.note)}.`
        : value.kind === "range"
          ? "Fourchette indicative, ventes comparables."
          : null,
    withheld ? FREE_VALUE_REASON[withheld] : null,
  ].filter(Boolean);
  return (
    <DecisionRow
      label={withheld ? "Valeur estimée, sans tenir compte de l’occupation" : "Valeur estimée"}
      note={
        value.kind === "signup" ? (
          <VisitorSignupInvite href={value.href} />
        ) : (
          notes.join(" ") || null
        )
      }
    >
      {value.kind === "amount"
        ? formatPrice(value.amount)
        : value.kind === "range"
          ? `${formatPrice(value.low)} – ${formatPrice(value.high)}`
          : value.kind === "pending"
            ? "Calcul…"
            : null}
    </DecisionRow>
  );
}

const FREE_VALUE_REASON: Record<FreeValueReason, string> = {
  occupied: "Bien occupé.",
  occupancy_unknown: "Occupation non précisée.",
};

/**
 * Le panneau de décision de la fiche : le plafond (ou le prix de départ tant qu'il n'est pas lu), les
 * montants et la date qui décident, l'occupation, et l'action principale. Il reste à l'écran pendant
 * la lecture du dossier (`SaleDetailColumns`), qui ne répète aucun de ces montants.
 */
export function SaleDecisionPanel({
  sale,
  factReliabilities = null,
  aiReviewProjections = null,
  aiReviewStatus = "ready",
  byOffers = false,
  preparation = null,
  lead = null,
  amounts = null,
  actions = null,
  footer = null,
  leaseSources = [],
}: {
  sale: AuctionSale;
  /** Où un locataire ou un bail est cité pour un bien annoncé libre (`leaseMentionSources`). */
  leaseSources?: readonly string[];
  /** Le plafond en tête (`CeilingLead`) ; absent : le prix de départ. */
  lead?: ReactNode;
  /** Les lignes de montants qui suivent le prix de départ et la date (`DecisionRow`). */
  amounts?: ReactNode;
  /** Actions à la place des rendez-vous et contacts (dossier de l'offre Analyse). */
  actions?: ReactNode;
  /** L'action de la page elle-même à la place des rendez-vous et contacts (annonce exemple). */
  footer?: ReactNode;
  /** Vente par offres : le prix de départ est la « première offre possible ». */
  byOffers?: boolean;
  /** Action principale (« Créer un compte », « Préparer mon enchère »…). */
  preparation?: SaleDetailAction | null;
  factReliabilities?: FactReliabilityMap | null;
  aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus?: AiReviewRequestStatus;
}) {
  const publicInformation = useMemo(
    () => getListingPublicInformation(sale, factReliabilities),
    [sale, factReliabilities],
  );
  const publicFactsById = new Map(publicInformation.items.map((fact) => [fact.id, fact]));
  const price = positiveListingNumber(sale.starting_price_eur);
  const procedure = getSaleProcedure(sale);
  const timeZone = saleTimeZone(sale);
  // Calendrier écarté : la date de vente, comme sur la carte.
  const schedule = saleAppliedSchedule(sale);
  const saleStatus = listingSaleStatus(sale);
  const notary = procedure.venueType === "notary";
  const state = procedure.venueType === "state";
  const tribunal = procedure.venueType === "tribunal";
  const stateListing = state ? stateListingStatus(sale) : null;
  // Vente ouverte aux offres plusieurs jours : sa clôture (l'ouverture est dans « Rendez-vous »). Une
  // cession de l'État montre déjà la sienne sous « Échéance annoncée ».
  const closesAt = state ? null : saleClosesAt(sale);
  const eventDate = state
    ? schedule
      ? saleEndDate(schedule.closes_at, timeZone)
      : sale.sale_date
    : (closesAt ?? schedule?.opens_at ?? sale.sale_date);
  // Annulée, ou reportée sans nouvelle date : l'ancienne date n'est pas donnée, le statut la remplace.
  const dateReplaced = saleDateIsStale(sale);
  const eventLabel = announcedSaleEventLabel(closesAt ? "unknown" : procedure.venueType);
  const priceReview = getAiReviewFieldResult(
    aiReviewProjections,
    "sale.starting_price_eur",
    aiReviewStatus,
  );
  const dateReview = getAiReviewFieldResult(aiReviewProjections, "sale.sale_date", aiReviewStatus);
  const occupancyReview = getAiReviewFieldResult(
    aiReviewProjections,
    "property.occupancy_status",
    aiReviewStatus,
  );
  const hasVisibleEvent = Boolean(
    !saleStatus && !dateReview.blocked && eventDate && !saleTimeConflict(sale),
  );
  const dateReliability = getFactReliabilityForDisplay(
    sale,
    "sale_date",
    eventDate,
    factReliabilities,
  );
  const showDateFact = Boolean(eventDate || saleStatus || dateReliability.status !== "observed");
  const keyFacts = saleKeyFacts(sale);
  // La garantie pour enchérir (tribunal) : ce qu'il faut avoir en main avant l'audience. Mise à prix
  // en cours de vérification : la fiche la retire de la vente (`saleForAiReviewDisplay`), aucun
  // montant n'est donc calculé sur elle.
  const guarantee = tribunal && !saleStatus ? saleGuarantee(sale) : null;
  const publicOccupancyFact = occupancyReview.blocked
    ? null
    : publicFactsById.get("occupancy_status");
  const publicPriceFact = priceReview.blocked ? null : publicFactsById.get("starting_price_eur");
  const publicDateFact = dateReview.blocked ? null : publicFactsById.get("sale_date");
  const occupancyMissing =
    getFactPresentation(sale, "occupancy_status", undefined, factReliabilities).kind === "missing";
  // Valeurs transmises par l'avocat poursuivant (règle partagée avec la fiche publique) : jamais à côté
  // d'une valeur en cours de vérification ni d'une date tirée des modalités de vente.
  const lawyerPrice = lawyerSourceForDisplayedValue(sale, "starting_price_eur", {
    blocked: priceReview.blocked,
  });
  const lawyerDate = lawyerSourceForDisplayedValue(sale, "sale_date", {
    blocked: dateReview.blocked || !hasVisibleEvent,
    displayedDate: eventDate,
  });
  const lawyerOccupancy = lawyerSourceForDisplayedValue(sale, "occupancy_status", {
    blocked: occupancyReview.blocked || occupancyMissing,
  });
  const priceSource = publicPriceFact ? (
    <PublicListingFactSource fact={publicPriceFact} compact />
  ) : null;
  const contactHref = state ? "#participation" : "#rendez-vous";
  const startLabel = startPriceLabel(procedure.venueType, byOffers);
  const priceLabel = (
    <>
      {state ? (
        startLabel
      ) : (
        <Terme terme={byOffers ? "premiere-offre" : "mise-a-prix"}>{startLabel}</Terme>
      )}
      {priceSource}
    </>
  );
  const priceShown = price != null && !priceReview.blocked;
  const missingPrice = (
    <AiReviewField
      fieldKey="sale.starting_price_eur"
      projections={aiReviewProjections}
      reviewStatus={aiReviewStatus}
      fallback="À confirmer"
      sourceName={sale.source_name}
      sourceUrl={sale.source_url}
    >
      {state ? "Non publié" : "Non renseigné"}
    </AiReviewField>
  );
  const priceNote = (
    <LawyerFactSourceNote
      items={[{ label: "", source: lawyerPrice }]}
      cahierHref={SALE_DETAIL_PIECES_HREF}
    />
  );
  return (
    <section aria-label="Synthèse de la vente" className={`on-dark ${styles.panel}`}>
      {lead ?? (
        <div className={styles.lead}>
          <div className={styles.label}>{priceLabel}</div>
          {priceShown ? (
            <LeadAmount amount={price} />
          ) : (
            <p className={`title-section ${styles.amountText}`}>{missingPrice}</p>
          )}
          <p className={styles.note}>
            {state
              ? price != null
                ? "Conditions et frais à vérifier dans l’annonce officielle"
                : "Consultez les conditions de cession"
              : byOffers
                ? "Plus bas montant que l’on peut proposer, hors frais"
                : "Prix de départ des enchères, hors frais"}
          </p>
          {priceNote}
        </div>
      )}
      <dl>
        {lead ? (
          <DecisionRow label={priceLabel} note={lawyerPrice ? priceNote : null}>
            {priceShown ? formatPrice(price) : missingPrice}
          </DecisionRow>
        ) : null}
        {/* Avant les montants : la date reste à l'écran dans une fenêtre basse. */}
        {showDateFact ? (
          <DecisionRow
            label={
              <>
                {eventLabel}
                {publicDateFact && !dateReplaced ? (
                  <PublicListingFactSource fact={publicDateFact} compact />
                ) : null}
              </>
            }
            note={
              <>
                {saleStatus ? (
                  <span role="status" className={styles.warning}>
                    {/* La nouvelle date est déjà au-dessus : le report suffit. */}
                    {sale.status === "postponed" && !dateReplaced ? "Vente reportée" : saleStatus}
                  </span>
                ) : null}
                {keyFacts.timeConflict && !saleStatus && !dateReview.blocked ? (
                  <span className={styles.warning}>{SALE_TIME_CONFLICT_NOTE}</span>
                ) : null}
                <LawyerFactSourceNote
                  items={[{ label: LAWYER_DAY_LABEL, source: lawyerDate }]}
                  cahierHref={SALE_DETAIL_PIECES_HREF}
                />
              </>
            }
          >
            {dateReplaced ? null : (
              <>
                <AiReviewField
                  fieldKey="sale.sale_date"
                  projections={aiReviewProjections}
                  reviewStatus={aiReviewStatus}
                  fallback="Date à confirmer"
                  sourceName={sale.source_name}
                  sourceUrl={sale.source_url}
                >
                  {unbrokenTime(
                    closesAt
                      ? `Clôture le ${saleMoment(closesAt, timeZone)}`
                      : saleMoment(eventDate, timeZone),
                  )}
                </AiReviewField>
              </>
            )}
          </DecisionRow>
        ) : null}
        {amounts}
        {guarantee != null ? (
          <DecisionRow
            label={<Terme terme="garantie-encherir">Garantie pour enchérir</Terme>}
            note={`${upperFirst(guaranteeOrigin(guarantee))}${
              !saleProcedureIsConfirmed(procedure)
                ? " : modalités à confirmer"
                : guarantee.origin === "sale"
                  ? ""
                  : ` : ${guaranteeCheck(guarantee)} dans le cahier`
            }`}
          >
            {formatPrice(guarantee.amountEur)}
          </DecisionRow>
        ) : null}
        {keyFacts.nextVisit && !dateReview.blocked ? (
          <DecisionRow label="Prochaine visite">{unbrokenTime(keyFacts.nextVisit)}</DecisionRow>
        ) : null}
        {notary || state ? (
          <DecisionRow
            label={notary ? "Vente notariale" : "Vente de l’État"}
            note={
              notary
                ? participationModeLabel(procedure.participationMode)
                : hasVisibleEvent
                  ? "Conditions à vérifier dans l’annonce officielle"
                  : (stateListing?.label ?? "Échéance à confirmer dans l’annonce officielle")
            }
          >
            {notary
              ? (procedure.organizerName ?? "Étude non renseignée")
              : stateSaleMethodLabel(procedure)}
          </DecisionRow>
        ) : null}
        {guarantee == null && keyFacts.venueName ? (
          <DecisionRow label={keyFacts.venueLabel}>{keyFacts.venueName}</DecisionRow>
        ) : null}
        <DecisionRow
          label={
            <>
              Occupation
              {publicOccupancyFact ? (
                <PublicListingFactSource fact={publicOccupancyFact} compact />
              ) : null}
            </>
          }
          note={
            <>
              <LawyerFactSourceNote
                items={[{ label: "", source: lawyerOccupancy }]}
                cahierHref={SALE_DETAIL_PIECES_HREF}
              />
              {leaseSources.length ? (
                <span className={styles.warning}>{leaseMentionText(leaseSources)}</span>
              ) : null}
            </>
          }
        >
          <AiReviewField
            fieldKey="property.occupancy_status"
            projections={aiReviewProjections}
            reviewStatus={aiReviewStatus}
            sourceName={sale.source_name}
            sourceUrl={sale.source_url}
          >
            {listingOccupation(sale)}
          </AiReviewField>
        </DecisionRow>
      </dl>
      <div className={styles.actions} data-hero-actions="">
        {actions ??
          (preparation ? (
            preparation.href.startsWith("#") ? (
              <a href={preparation.href} className={styles.primary}>
                {preparation.label}
              </a>
            ) : (
              <Link href={preparation.href} className={styles.primary}>
                {preparation.label}
              </Link>
            )
          ) : null)}
        {actions || footer || preparation?.href === contactHref ? null : (
          <a href={contactHref} className="text-action">
            {state ? "Voir la procédure de cession" : "Rendez-vous et contacts"}
          </a>
        )}
        {footer}
      </div>
    </section>
  );
}
