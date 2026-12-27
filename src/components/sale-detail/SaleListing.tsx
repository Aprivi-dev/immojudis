"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  INTERRUPTED_SALE_STATUSES,
  listingOccupation,
  listingSaleStatus,
  propertyTypeToConfirm,
  saleTimeConflict,
  visitHasPassed,
} from "@/lib/listing-evidence";
import { saleOverStatus } from "@/lib/sale-over-notice";
import ArrowRight from "lucide-react/dist/esm/icons/arrow-right.js";
import CalendarDays from "lucide-react/dist/esm/icons/calendar-days.js";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.js";
import Globe from "lucide-react/dist/esm/icons/globe.js";
import KeyRound from "lucide-react/dist/esm/icons/key-round.js";
import Landmark from "lucide-react/dist/esm/icons/landmark.js";
import Mail from "lucide-react/dist/esm/icons/mail.js";
import MapPin from "lucide-react/dist/esm/icons/map-pin.js";
import Phone from "lucide-react/dist/esm/icons/phone.js";
import Share2 from "lucide-react/dist/esm/icons/share-2.js";
import { toast } from "@/lib/toast";
import { FavoriteButton } from "@/components/FavoriteButton";
import { MapThumbnail } from "@/components/MapThumbnail";
import { MapboxPreviewButton } from "@/components/MapboxPreviewButton";
import { SaleCalendarButton } from "@/components/SaleCalendarButton";
import { StreetViewDialog } from "@/components/StreetViewDialog";
import { SaleProcedureBadge } from "@/components/SaleProcedureBadge";
import { Terme } from "@/components/ceiling/Terme";
import { isPersistedSale } from "@/lib/example-sale-identity";
import { safeExternalHttpUrl } from "@/lib/external-url";
import { saleSourceLinks } from "@/lib/sale-source-links";
import { formatPrice } from "@/lib/format";
import { isMunicipalityCenter, isUnverifiedPrecision } from "@/lib/mapbox-sales";
import { buildStructuredDescription } from "@/lib/sale-description";
import {
  listingContactLinks,
  listingAddress,
  listingCoordinates,
  listingVisits,
  positiveListingNumber,
  saleMoment,
} from "@/lib/sale-listing";
import { guaranteeCheck, guaranteeOrigin, saleGuarantee } from "@/lib/auction-cost-analysis";
import { postponedNewDay } from "@/lib/postponed-sale";
import { getSaleProcedure } from "@/lib/sale-procedure";
import {
  announcedSaleEventLabel,
  participationModeLabel,
  saleProcedureIsConfirmed,
  stateSaleMethodLabel,
} from "@/lib/sale-procedure-labels";
import { saleHeading } from "@/lib/sale-heading";
import { SALE_TIME_CONFLICT_NOTE, saleKeyFacts } from "@/lib/sale-key-facts";
import { nonBreakingUnits } from "@/lib/non-breaking-units";
import { saleHeadingSubtitle, saleReference } from "@/lib/seo";
import { leaseMentionText } from "@/lib/lease-mention";
import { stateListingStatus } from "@/lib/property-characteristics";
import {
  isDroppedSlot,
  saleAppliedSchedule,
  saleClosesAt,
  saleDateIsStale,
  saleEndDate,
  saleSession,
  saleWindow,
} from "@/lib/sale-window";
import type { AuctionSale } from "@/lib/types";
import { PepiteHeroBadge } from "@/components/PepiteBadge";
import styles from "./SaleListing.module.css";
import { PublicListingFactSource } from "./ListingDataCoverage";
import { LawyerFactSourceNote } from "./LawyerFactSourceNote";
import { DocumentFactSourceNote } from "./DocumentFactSourceNote";
import { useDocumentFactLinks } from "./use-document-fact-links";
import {
  DOCUMENT_SURFACE_LABEL,
  documentSourceForDisplayedValue,
} from "@/lib/document-fact-sources";
import { SALE_DATA_RELIABILITY_NOTE } from "@/lib/sale-data-reliability";
import { SALE_DETAIL_PIECES_HREF as PIECES_SECTION_HREF } from "./sale-detail-anchors";
import {
  LAWYER_DAY_LABEL,
  LAWYER_PROPERTY_TYPE_LABEL,
  LAWYER_SURFACE_LABEL,
  lawyerSourceForDisplayedValue,
} from "@/lib/lawyer-fact-sources";
import {
  getFactPresentation,
  getFactReliabilityForDisplay,
  type FactReliabilityMap,
} from "@/lib/fact-reliability";
import { AiReviewField } from "./AiReviewField";
import { getListingPublicInformation } from "@/lib/listing-public-information";
import {
  AI_REVIEW_ENERGY_FIELD_KEYS,
  AI_REVIEW_SURFACE_FIELD_KEYS,
  getAiReviewFieldResult,
  saleBlockedFields,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
  type SaleBlockedFields,
  type SaleReview,
} from "@/lib/ai-review-guard";
import { saleTimeZone } from "@/lib/sale-timezone";

export function ListingActions({
  sale,
  shareTitle,
  publicDemo = false,
  showFavorite = true,
}: {
  sale: AuctionSale;
  /** Titre de la fiche (`saleDetailTitle`), celui que le partage envoie. */
  shareTitle: string;
  publicDemo?: boolean;
  /** Faux quand le bouton favori est placé ailleurs (seconde action du haut de page). */
  showFavorite?: boolean;
}) {
  const [sharing, setSharing] = useState(false);
  const persistedSale = showFavorite && isPersistedSale(sale);
  async function share() {
    setSharing(true);
    try {
      const url = new URL(window.location.href);
      url.hash = "";
      url.searchParams.delete("from");
      if (navigator.share) {
        await navigator.share({ title: shareTitle, url: url.href });
      } else {
        await navigator.clipboard.writeText(url.href);
        toast.success("Lien de l’annonce copié");
      }
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) {
        toast.error("Partage indisponible. Vous pouvez copier l’adresse de cette page.");
      }
    } finally {
      setSharing(false);
    }
  }
  return (
    <div className={styles.actions}>
      {!publicDemo && persistedSale ? (
        <FavoriteButton saleId={sale.id} className="min-h-11 px-4 text-sm" />
      ) : null}
      <button
        type="button"
        className={styles.share}
        aria-label="Partager cette annonce"
        title="Partager cette annonce"
        onClick={() => void share()}
        disabled={sharing}
      >
        <Share2 className="h-4 w-4" aria-hidden />
        <span>Partager</span>
      </button>
    </div>
  );
}

/**
 * Le vocabulaire du plafond de la vente (régime de frais) : absent, celui du tribunal. Le haut de
 * page n'en lit que `byOffers` (le prix de départ d'une vente par offres) ; le reste sert aux
 * panneaux de prix.
 */
export type CeilingWording = {
  /** « Enchère plafond (simulation) » ou « Offre plafond (simulation) ». */
  label: string;
  /** Une vente par offres : le prix de départ est la « première offre possible ». */
  byOffers?: boolean;
};

/** L'action principale du haut de page : un lien interne (onglet, ancre) ou une page du site. */
export type OverviewAction = { href: string; label: string };

/**
 * Le haut de page de la fiche : le prix de départ, un repère marché, deux actions, puis quatre faits
 * (date, visite, garantie pour enchérir ou lieu, occupation). L'enchère plafond et ses hypothèses
 * sont dans l'Aperçu et l'onglet Prix : le visiteur qui découvre la fiche n'a pas à les lire ici.
 */
export function ListingOverview({
  sale,
  factReliabilities = null,
  aiReviewProjections = null,
  aiReviewStatus = "ready",
  ceilingWording = null,
  preparation = null,
  marketReference = null,
  followAction = null,
  showSecondaryAction = true,
  lead = null,
  actions = null,
  leaseSources = [],
}: {
  sale: AuctionSale;
  /** Où un locataire ou un bail est cité pour un bien annoncé libre (`leaseMentionSources`). */
  leaseSources?: readonly string[];
  /**
   * Tête du panneau à la place du prix et du repère marché (offre Analyse : « Votre analyse », le
   * plafond en grand). Les faits (date, lieu, garantie, occupation) restent ceux de la synthèse.
   */
  lead?: ReactNode;
  /** Actions du panneau à la place de l'action principale et du suivi (dossier de l'offre Analyse). */
  actions?: ReactNode;
  /** Vocabulaire du plafond de la vente ; absent : celui du tribunal. */
  ceilingWording?: CeilingWording | null;
  /** Action principale (« Créer un compte gratuit », « Préparer mon enchère »…). */
  preparation?: OverviewAction | null;
  /** Repère marché sous le prix (`MarketReference`), selon les droits du compte. */
  marketReference?: ReactNode;
  /** Seconde action : suivre la vente (favori). Absente : les rendez-vous et contacts. */
  followAction?: ReactNode;
  /** Faux quand la page ajoute sa propre action sous la synthèse (annonce exemple). */
  showSecondaryAction?: boolean;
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
  const sourceLink = saleSourceLinks(sale)[0];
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
  // Libellé du montant dans la mention, avec son article (« Source de la mise à prix : … »).
  const startLabel = state
    ? "le prix publié"
    : ceilingWording?.byOffers
      ? "la première offre possible"
      : "la mise à prix";
  return (
    <section className={styles.overview} aria-label="Synthèse de la vente">
      {lead}
      {lead ? (
        // Avec le panneau d'analyse, le montant est dans ce panneau : la mention le nomme.
        <LawyerFactSourceNote
          items={[{ label: startLabel, source: lawyerPrice }]}
          cahierHref={PIECES_SECTION_HREF}
        />
      ) : null}
      {!lead && (notary || state) ? (
        <div className={styles.procedureLead}>
          <p className={styles.procedureLeadEyebrow}>
            {notary ? "Vente notariale" : "Cession domaniale"}
          </p>
          <strong>
            {notary
              ? (procedure.organizerName ?? "Étude non renseignée")
              : stateSaleMethodLabel(procedure)}
          </strong>
          <span>
            {notary
              ? participationModeLabel(procedure.participationMode)
              : hasVisibleEvent
                ? "Conditions à vérifier dans l’annonce officielle"
                : (stateListing?.label ?? "Échéance à confirmer dans l’annonce officielle")}
          </span>
        </div>
      ) : null}
      {lead ? null : price != null || !state ? (
        <div className={styles.heroPrice}>
          <div className={styles.priceLabel}>
            {state ? (
              "Prix publié"
            ) : ceilingWording?.byOffers ? (
              <Terme terme="premiere-offre">Première offre possible</Terme>
            ) : (
              <Terme terme="mise-a-prix">Mise à prix</Terme>
            )}
            {publicPriceFact ? <PublicListingFactSource fact={publicPriceFact} compact /> : null}
          </div>
          <p className={styles.price}>
            <AiReviewField
              fieldKey="sale.starting_price_eur"
              projections={aiReviewProjections}
              reviewStatus={aiReviewStatus}
              fallback="À confirmer"
              sourceName={sale.source_name}
              sourceUrl={sale.source_url}
            >
              {price == null ? "Non renseigné" : formatPrice(price)}
            </AiReviewField>
          </p>
          <LawyerFactSourceNote
            items={[{ label: "", source: lawyerPrice }]}
            cahierHref={PIECES_SECTION_HREF}
          />
          <p className={styles.muted}>
            {state
              ? "Conditions et frais à vérifier dans l'annonce officielle"
              : ceilingWording?.byOffers
                ? "Plus bas montant que l’on peut proposer, hors frais"
                : "Prix de départ des enchères, hors frais"}
          </p>
        </div>
      ) : (
        <div className={`${styles.muted} mt-5`}>
          Prix non publié : consultez les conditions de cession.
          {publicPriceFact ? <PublicListingFactSource fact={publicPriceFact} compact /> : null}
        </div>
      )}
      {marketReference ? <div className={styles.heroMarket}>{marketReference}</div> : null}
      <div className={styles.summaryActions} data-hero-actions="">
        {actions}
        {actions ? null : preparation ? (
          preparation.href.startsWith("#") ? (
            <a href={preparation.href} className={styles.primaryAction}>
              {preparation.label}
            </a>
          ) : (
            <Link href={preparation.href} className={styles.primaryAction}>
              {preparation.label}
            </Link>
          )
        ) : null}
        {!showSecondaryAction || actions
          ? null
          : (followAction ?? (
              <a
                href={state ? "#participation" : "#rendez-vous"}
                className={styles.secondaryAction}
              >
                {state ? "Voir la procédure de cession" : "Rendez-vous et contacts"}
              </a>
            ))}
        {sourceLink ? (
          <a
            href={sourceLink.href}
            target="_blank"
            rel="noopener noreferrer"
            className={styles.sourceLink}
          >
            Source originale · {sourceLink.label} <span className="sr-only">(nouvel onglet)</span>
          </a>
        ) : null}
      </div>
      <dl className={styles.heroFacts}>
        {showDateFact ? (
          <div className={styles.heroFact}>
            <dt>{eventLabel}</dt>
            <dd>
              {dateReplaced ? null : (
                <span className={styles.heroFactValue}>
                  <AiReviewField
                    fieldKey="sale.sale_date"
                    projections={aiReviewProjections}
                    reviewStatus={aiReviewStatus}
                    fallback="Date à confirmer"
                    sourceName={sale.source_name}
                    sourceUrl={sale.source_url}
                  >
                    {closesAt
                      ? `Clôture le ${saleMoment(closesAt, timeZone)}`
                      : saleMoment(eventDate, timeZone)}
                  </AiReviewField>
                  {publicDateFact ? (
                    <PublicListingFactSource fact={publicDateFact} compact />
                  ) : null}
                </span>
              )}
              <LawyerFactSourceNote
                items={[{ label: LAWYER_DAY_LABEL, source: lawyerDate }]}
                cahierHref={PIECES_SECTION_HREF}
              />
              {saleStatus ? (
                <span role="status" className={styles.summaryNote}>
                  {/* La nouvelle date est déjà au-dessus : le report suffit. */}
                  {sale.status === "postponed" && !dateReplaced ? "Vente reportée" : saleStatus}
                </span>
              ) : null}
              {keyFacts.timeConflict && !saleStatus && !dateReview.blocked ? (
                <span className={styles.summaryNote}>{SALE_TIME_CONFLICT_NOTE}</span>
              ) : null}
            </dd>
          </div>
        ) : null}
        {keyFacts.nextVisit && !dateReview.blocked ? (
          <div className={styles.heroFact}>
            <dt>Prochaine visite</dt>
            <dd>
              <span className={styles.heroFactValue}>{keyFacts.nextVisit}</span>
            </dd>
          </div>
        ) : null}
        {guarantee != null ? (
          <div className={styles.heroFact}>
            <dt>
              <Terme terme="garantie-encherir">Garantie pour enchérir</Terme>
            </dt>
            <dd>
              <span className={styles.heroFactValue}>{formatPrice(guarantee.amountEur)}</span>
              <span className={styles.heroFactNote}>
                {guaranteeOrigin(guarantee)}
                {!saleProcedureIsConfirmed(procedure)
                  ? " : modalités à confirmer"
                  : `${
                      guarantee.origin === "sale"
                        ? ""
                        : ` : ${guaranteeCheck(guarantee)} dans le cahier`
                    }, chèque de banque ou caution bancaire irrévocable remis à votre avocat`}
              </span>
            </dd>
          </div>
        ) : keyFacts.venueName ? (
          <div className={styles.heroFact}>
            <dt>{keyFacts.venueLabel}</dt>
            <dd>
              <span className={styles.heroFactValue}>{keyFacts.venueName}</span>
            </dd>
          </div>
        ) : null}
        <div className={styles.heroFact}>
          <dt>Occupation</dt>
          <dd className={occupancyMissing ? styles.factMissing : undefined}>
            <span className={styles.heroFactValue}>
              <AiReviewField
                fieldKey="property.occupancy_status"
                projections={aiReviewProjections}
                reviewStatus={aiReviewStatus}
                sourceName={sale.source_name}
                sourceUrl={sale.source_url}
              >
                {listingOccupation(sale)}
              </AiReviewField>
              {publicOccupancyFact ? (
                <PublicListingFactSource fact={publicOccupancyFact} compact />
              ) : null}
            </span>
            <LawyerFactSourceNote
              items={[{ label: "", source: lawyerOccupancy }]}
              cahierHref={PIECES_SECTION_HREF}
            />
            {leaseSources.length ? (
              <span className={styles.summaryNote}>{leaseMentionText(leaseSources)}</span>
            ) : null}
          </dd>
        </div>
      </dl>
      <p className={styles.dataReliability}>{SALE_DATA_RELIABILITY_NOTE}</p>
    </section>
  );
}

/**
 * Champs que la fiche tient pour retenus : ceux de la relecture IA, et un type de bien contredit par
 * le titre de la source (`propertyTypeToConfirm`).
 */
function saleDetailBlockedFields(sale: AuctionSale, review: SaleReview): SaleBlockedFields {
  return {
    ...saleBlockedFields(review),
    type: propertyTypeToConfirm(sale, review.aiReviewProjections ?? null, review.aiReviewStatus),
  };
}

/**
 * Titre de la fiche hors de son en-tête : photos et galerie, vue aérienne, partage, dossier de
 * travail exporté. Le titre court de l'en-tête (`saleHeading`), suivi de « Localisation à
 * confirmer » quand la commune est retenue, ce que l'en-tête dit dans sa ligne.
 */
export function saleDetailTitle(sale: AuctionSale, review: SaleReview): string {
  const blocked = saleDetailBlockedFields(sale, review);
  const { text } = saleHeading(sale, blocked);
  return blocked.city && !blocked.type ? `${text} · Localisation à confirmer` : text;
}

/**
 * En-tête de la fiche complète, le même que celui de la fiche publique (même adresse, même titre) :
 * type de vente, titre court (type, surface, ville) et une ligne (lieu de vente, département, date).
 * Un champ en cours de vérification sort du titre ou de la ligne au lieu d'y être affiché.
 */
export function SaleDetailHeading({
  sale,
  publicDemo = false,
  aiReviewProjections = null,
  aiReviewStatus = "ready",
  pepite = false,
  pepiteFloodExposed = false,
  showAddress = false,
}: {
  sale: AuctionSale;
  publicDemo?: boolean;
  aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus?: AiReviewRequestStatus;
  /**
   * Ligne lieu / date / référence : l'adresse de l'annonce en tête quand le compte la lit (fiche des
   * comptes connectés), et la référence de la vente.
   */
  showAddress?: boolean;
  /** La vente est une pépite publiable : pastille « Pépite » et lien « Pourquoi ? » vers le bloc `#pepite`. */
  pepite?: boolean;
  /** Pépite dont le bien est dans le périmètre d'un PPRi : mention courte à côté de la pastille. */
  pepiteFloodExposed?: boolean;
}) {
  const procedure = getSaleProcedure(sale);
  const blocked = saleDetailBlockedFields(sale, { aiReviewProjections, aiReviewStatus });
  const { type: typeBlocked, city: cityBlocked, surface: surfaceBlocked } = blocked;
  const shown = {
    ...sale,
    city: cityBlocked ? null : sale.city,
    // Une ville en cours de vérification ne laisse pas non plus son département dans la ligne.
    department: cityBlocked ? null : sale.department,
    app_surface_m2: surfaceBlocked ? null : sale.app_surface_m2,
  };
  const title = nonBreakingUnits(saleHeading(sale, blocked).text);
  // Une vente reportée, annulée ou passée montre son statut à la place de la date.
  const status = saleOverStatus(sale);
  const subtitle = saleHeadingSubtitle(shown, procedure.venueType, {
    withDate: !blocked.date && !status,
    // Une cession de l'État garde sa date de vente, comme dans la barre du bas.
    closesAt: procedure.venueType === "state" ? null : saleClosesAt(sale),
  });
  // Le titre montre le type de bien et la surface des colonnes de la vente : leur origine « avocat
  // poursuivant » est dite sous le titre (la date de la ligne l'est dans la synthèse, sans l'heure).
  const lawyerHeadingItems = publicDemo
    ? []
    : [
        {
          label: LAWYER_PROPERTY_TYPE_LABEL,
          source: lawyerSourceForDisplayedValue(sale, "property_type", { blocked: typeBlocked }),
        },
        {
          label: LAWYER_SURFACE_LABEL,
          source: lawyerSourceForDisplayedValue(sale, "surface", {
            blocked: Boolean(surfaceBlocked),
            surface: shown.app_surface_m2,
          }),
        },
      ];
  // La surface du titre relevée automatiquement dans une pièce : la pièce et sa page, en lien vers le PDF quand la
  // vue sert la pièce (offre Analyse, vente débloquée).
  const documentHeadingItems = publicDemo
    ? []
    : [
        {
          label: DOCUMENT_SURFACE_LABEL,
          source: documentSourceForDisplayedValue(sale, "surface", {
            blocked: Boolean(surfaceBlocked),
            surface: shown.app_surface_m2,
          }),
        },
      ];
  const documentLinks = useDocumentFactLinks(sale.documents_rich, documentHeadingItems);
  const address = showAddress && !cityBlocked ? listingAddress(sale) : "";
  return (
    <header className={styles.pageHeading}>
      <div className={styles.headingBadges}>
        <SaleProcedureBadge procedure={procedure} />
        {pepite ? <PepiteHeroBadge floodExposed={pepiteFloodExposed} /> : null}
        {publicDemo ? (
          <span className={styles.demoNote}>Annonce exemple · données fictives</span>
        ) : null}
      </div>
      <h1 className={styles.title}>
        {title}
        {/* Une page d'exemple ne doit jamais se lire (ni se citer) comme une vente réelle. */}
        {publicDemo ? " (exemple fictif)" : null}
      </h1>
      <p className={styles.subtitle}>
        {address ? `${address} · ` : null}
        {subtitle}
        {status ? (
          <>
            {" · "}
            <strong className={styles.headingStatus}>{status}</strong>
          </>
        ) : null}
        {cityBlocked ? " · localisation à confirmer" : null}
        {showAddress && !publicDemo ? (
          <span className="tabular-nums"> · Réf. {saleReference(sale.id)}</span>
        ) : null}
      </p>
      <LawyerFactSourceNote items={lawyerHeadingItems} cahierHref={PIECES_SECTION_HREF} />
      <DocumentFactSourceNote items={documentHeadingItems} links={documentLinks} />
    </header>
  );
}

export function ListingPracticalDetails({
  sale,
  aiReviewProjections = null,
  aiReviewStatus = "ready",
}: {
  sale: AuctionSale;
  aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus?: AiReviewRequestStatus;
}) {
  const status = listingSaleStatus(sale);
  const interrupted = INTERRUPTED_SALE_STATUSES.includes(sale.status ?? "");
  const timeZone = saleTimeZone(sale);
  const published = [saleWindow(sale), saleSession(sale)];
  // Un créneau qui n'est plus celui de la vente ne s'affiche pas à côté de sa date.
  const [window, session] = published.map((slot) =>
    slot && isDroppedSlot(sale, slot) ? null : slot,
  );
  const schedule = window ?? session;
  const timeConflict = saleTimeConflict(sale);
  const procedure = getSaleProcedure(sale);
  const tribunal = procedure.venueType === "tribunal";
  const notary = procedure.venueType === "notary";
  const state = procedure.venueType === "state";
  // « Ajouter à mon agenda » only for a plain announced hearing: the server re-checks the date.
  const calendarExportable =
    tribunal &&
    Boolean(sale.sale_date) &&
    !status &&
    !published.some(Boolean) &&
    !timeConflict &&
    !getAiReviewFieldResult(aiReviewProjections, "sale.sale_date", aiReviewStatus).blocked;
  const visits = listingVisits(sale);
  const acceptedVisit = sale.accepted_reply_facts?.visit;
  const contacts = listingContactLinks(procedure.organizerContact);
  const role = procedure.procedure?.organizer_type;
  const roleLabel =
    role === "pursuing_lawyer" ? "Avocat poursuivant" : role === "notary" ? "Notaire" : null;
  return (
    <section id="rendez-vous" className={styles.section} aria-labelledby="listing-practical-title">
      <h3 id="listing-practical-title" className={styles.heading}>
        {tribunal
          ? "L’audience et les visites"
          : notary
            ? "La séance notariale et les visites"
            : state
              ? "Échéance, visites et service vendeur"
              : "La vente et les visites"}
      </h3>
      {status && (
        <div
          role="status"
          className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <p className="font-semibold">{status}</p>
          {interrupted && (
            <p className="mt-2">
              {postponedNewDay(sale.postponed_new_date, saleTimeZone(sale))
                ? "Vérifiez cette nouvelle date auprès de l’organisateur avant tout déplacement."
                : "Les dates conservées dans le dossier ne confirment pas un nouveau rendez-vous. Contactez l’organisateur avant tout déplacement."}
            </p>
          )}
        </div>
      )}
      <div className={styles.card}>
        <dl className={styles.rows}>
          <div className={styles.row}>
            <dt>
              <CalendarDays aria-hidden />
              {window
                ? "Ouverture"
                : session && procedure.participationMode !== "unknown"
                  ? "Début de séance"
                  : state
                    ? "Date ou échéance"
                    : "Date annoncée"}
            </dt>
            <dd>
              <AiReviewField
                fieldKey="sale.sale_date"
                projections={aiReviewProjections}
                reviewStatus={aiReviewStatus}
                sourceName={sale.source_name}
                sourceUrl={sale.source_url}
              >
                {saleMoment(schedule?.opens_at ?? sale.sale_date, timeZone)}
              </AiReviewField>
              {calendarExportable ? <SaleCalendarButton saleId={sale.id} /> : null}
              {timeConflict ? (
                <p role="status" className="mt-2 text-sm font-medium text-amber-900">
                  {timeConflict}
                </p>
              ) : null}
            </dd>
          </div>
          {schedule ? (
            <div className={styles.row}>
              <dt>
                <CalendarDays aria-hidden />
                {window
                  ? "Clôture"
                  : session && procedure.participationMode !== "unknown"
                    ? "Fin de séance annoncée"
                    : "Fin annoncée"}
              </dt>
              <dd>
                <AiReviewField
                  fieldKey="sale.sale_date"
                  projections={aiReviewProjections}
                  reviewStatus={aiReviewStatus}
                  sourceName={sale.source_name}
                  sourceUrl={sale.source_url}
                >
                  {saleMoment(saleEndDate(schedule.closes_at, timeZone), timeZone)}
                </AiReviewField>
              </dd>
            </div>
          ) : null}
          <div className={styles.row}>
            <dt>
              <Landmark aria-hidden />
              {tribunal
                ? "Tribunal"
                : notary
                  ? "Étude ou organisateur"
                  : state
                    ? "Service vendeur"
                    : "Lieu"}
            </dt>
            <dd>
              {(state ? (procedure.organizerName ?? procedure.venueName) : procedure.venueName) ||
                `${
                  tribunal
                    ? "Tribunal"
                    : notary
                      ? "Étude ou organisateur"
                      : state
                        ? "Service vendeur"
                        : "Lieu"
                } non renseigné`}
              {procedure.venueAddress ? (
                <p className={`${styles.muted} mt-1 font-normal`}>{procedure.venueAddress}</p>
              ) : null}
            </dd>
          </div>
          <div className={styles.row}>
            <dt>
              <KeyRound aria-hidden />
              Visites
            </dt>
            <dd>
              {visits.length
                ? visits.map((visit) => (
                    <ListingVisit key={visit} text={visit} timeZone={timeZone} />
                  ))
                : acceptedVisit
                  ? null
                  : "Dates de visite non renseignées"}
              {acceptedVisit ? <p className="break-words">{acceptedVisit}</p> : null}
            </dd>
          </div>
        </dl>
        <div className={styles.contact}>
          <p className={styles.contactTitle}>Interlocuteur du dossier</p>
          <p className={styles.contactName}>{procedure.organizerName || "Contact non renseigné"}</p>
          {roleLabel ? (
            <p className={styles.muted}>
              {role === "pursuing_lawyer" ? (
                <Terme terme="avocat-poursuivant">{roleLabel}</Terme>
              ) : (
                roleLabel
              )}
            </p>
          ) : null}
          {contacts.length ? (
            <div className={styles.contactLinks}>
              {contacts.map(({ href, label, kind }) => {
                const Icon = kind === "email" ? Mail : kind === "phone" ? Phone : Globe;
                return (
                  <a
                    key={href}
                    href={href}
                    className={styles.textLink}
                    {...(kind === "website"
                      ? { target: "_blank", rel: "noopener noreferrer" }
                      : {})}
                  >
                    <Icon className="h-4 w-4 shrink-0" aria-hidden />
                    {label}
                  </a>
                );
              })}
            </div>
          ) : null}
          {procedure.organizerContact && procedure.organizerContact !== contacts[0]?.label ? (
            <p className={`${styles.muted} mt-2 break-words`}>{procedure.organizerContact}</p>
          ) : null}
          <p className={`${styles.muted} mt-3`}>
            {procedure.organizerContact
              ? "Contact mentionné dans le dossier. Confirmez les horaires et modalités avant de vous déplacer."
              : "Les coordonnées seront affichées lorsqu’elles seront renseignées dans le dossier."}
          </p>
          {role === "pursuing_lawyer" ? (
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              L’avocat poursuivant suit la vente ; il n’est pas automatiquement votre représentant
              pour enchérir.
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}

function ListingVisit({ text, timeZone }: { text: string; timeZone: string | undefined }) {
  const conditionsStart = text.search(/\bconditions\s+de\s+la\s+vente\b/i);
  const slot = conditionsStart < 0 ? text : text.slice(0, conditionsStart).trim();
  const conditions = conditionsStart < 0 ? null : text.slice(conditionsStart);
  return (
    <div>
      {slot ? (
        <p>
          {slot}
          {visitHasPassed(slot, new Date(), timeZone) ? (
            <span className="ml-2 text-sm font-semibold text-amber-900">Visite passée</span>
          ) : null}
        </p>
      ) : null}
      {conditions ? (
        <details className="mt-2 text-left text-sm font-normal">
          <summary className="cursor-pointer font-semibold">Conditions de la source</summary>
          <p className="mt-2 leading-relaxed">{conditions}</p>
        </details>
      ) : null}
    </div>
  );
}

export function ListingDescription({
  sale,
  aiReviewProjections = null,
  aiReviewStatus = "ready",
}: {
  sale: AuctionSale;
  aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus?: AiReviewRequestStatus;
}) {
  const guardedFields = [
    "property.property_type",
    "property.city",
    "sale.sale_date",
    "sale.starting_price_eur",
    ...AI_REVIEW_SURFACE_FIELD_KEYS,
    "property.occupancy_status",
    "property.rooms_count",
    "property.parking_count",
    ...AI_REVIEW_ENERGY_FIELD_KEYS,
  ] as const;
  const hasBlockedField = guardedFields.some(
    (fieldKey) => getAiReviewFieldResult(aiReviewProjections, fieldKey, aiReviewStatus).blocked,
  );
  const description = hasBlockedField
    ? "La synthèse est à confirmer dans les pièces et la source officielle de l’annonce."
    : buildStructuredDescription(sale);
  const original = sale.source_description?.trim() || sale.description?.trim();
  const originalDiffers =
    !hasBlockedField &&
    !!original &&
    original.replace(/\s+/g, " ") !== description.replace(/\s+/g, " ");
  const sourceUrl = safeExternalHttpUrl(sale.source_url);
  return (
    <section className={styles.section} aria-labelledby="listing-description-title">
      <h3 id="listing-description-title" className={styles.heading}>
        Description
      </h3>
      <p className={`${styles.body} ${styles.descriptionPreview}`}>
        {description.length > 360
          ? `${description.slice(0, 360).replace(/\s+\S*$/, "")}…`
          : description}
      </p>
      <details id="description-ia" className={styles.descriptionDisclosure}>
        <summary>
          Lire la synthèse du dossier <ChevronDown className="h-4 w-4 shrink-0" aria-hidden />
        </summary>
        <div className={styles.card}>
          <p className={`${styles.muted} mb-3`}>
            {hasBlockedField
              ? "Certaines valeurs sont momentanément masquées jusqu’à vérification de la relecture IA."
              : "Synthèse issue des données de la fiche. Elle ne remplace pas le texte source."}
          </p>
          <p className={styles.body}>{description}</p>
        </div>
      </details>
      {originalDiffers ? (
        <details className={styles.original}>
          <summary>
            Afficher le texte de l’annonce source{" "}
            <ChevronDown className="h-4 w-4 shrink-0" aria-hidden />
          </summary>
          <div className={styles.card}>
            {sale.source_name ? (
              <p className={`${styles.muted} mb-3`}>Source : {sale.source_name}</p>
            ) : null}
            <p className={styles.body}>{original}</p>
            {sourceUrl ? (
              <a
                href={sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={`${styles.textLink} mt-3`}
              >
                Consulter l’annonce source <ArrowRight className="h-4 w-4" aria-hidden />
              </a>
            ) : null}
          </div>
        </details>
      ) : null}
    </section>
  );
}

/**
 * Ce que dit la position du bien sur la carte : un point au centre de la commune (précision
 * `municipality`) ne désigne pas le bien ; une précision absente ou inconnue n'est pas vérifiée ; un
 * point que le pipeline n'a pas pu recouper avec la source (`unverified_source_coordinates`) est à
 * vérifier. Rien à dire pour une position à l'adresse, à la parcelle ou à la rue.
 */
function locationPositionNotes(
  sale: Pick<AuctionSale, "location_precision" | "quality_flags">,
): string[] {
  const notes: string[] = [];
  if (isMunicipalityCenter(sale)) notes.push("Centre de la commune");
  else if (isUnverifiedPrecision(sale)) notes.push("Précision non vérifiée");
  const flags = Array.isArray(sale.quality_flags) ? sale.quality_flags : [];
  if (flags.includes("unverified_source_coordinates")) notes.push("Position à vérifier");
  return notes;
}

export function ListingLocation({
  sale,
  aiReviewProjections = null,
  aiReviewStatus = "ready",
}: {
  sale: AuctionSale;
  aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus?: AiReviewRequestStatus;
}) {
  const coordinates = listingCoordinates(sale);
  const cityReview = getAiReviewFieldResult(aiReviewProjections, "property.city", aiReviewStatus);
  const address = cityReview.blocked ? null : listingAddress(sale);
  const positionNotes = coordinates && !cityReview.blocked ? locationPositionNotes(sale) : [];
  const price = positiveListingNumber(sale.starting_price_eur);
  const priceReview = getAiReviewFieldResult(
    aiReviewProjections,
    "sale.starting_price_eur",
    aiReviewStatus,
  );
  return (
    <section id="localisation" className={styles.section} aria-labelledby="listing-location-title">
      <h3 id="listing-location-title" className={styles.heading}>
        Localisation
      </h3>
      <div className={styles.card}>
        {coordinates && !cityReview.blocked ? (
          <div className={styles.map}>
            <MapThumbnail
              lat={coordinates.lat}
              lng={coordinates.lng}
              zoom={14}
              className="h-[230px] w-full sm:h-[300px]"
              alt={`Localisation indicative du bien${sale.city ? ` à ${sale.city}` : ""}`}
              markerLabel={!priceReview.blocked && price != null ? formatPrice(price) : undefined}
            />
          </div>
        ) : (
          <p className={`${styles.muted} mb-4`}>
            La carte sera disponible lorsque les coordonnées du bien seront renseignées.
          </p>
        )}
        <p className={styles.address}>
          <MapPin className="mt-1 h-4 w-4 shrink-0" aria-hidden />
          <AiReviewField
            fieldKey="property.city"
            projections={aiReviewProjections}
            reviewStatus={aiReviewStatus}
            fallback="Localisation à confirmer"
            sourceName={sale.source_name}
            sourceUrl={sale.source_url}
          >
            {address || "Adresse non renseignée"}
          </AiReviewField>
        </p>
        {positionNotes.length ? (
          <p className={`${styles.muted} font-semibold`} data-testid="location-position-note">
            {positionNotes.join(" · ")}
          </p>
        ) : null}
        <p className={styles.muted}>
          Localisation indicative. À vérifier dans les pièces du dossier.
        </p>
        {coordinates && !cityReview.blocked ? (
          <div className="flex flex-wrap gap-2">
            <StreetViewDialog
              target={{ ...coordinates, address }}
              className={`${styles.button} ${styles.outline}`}
            />
            <MapboxPreviewButton
              mode="streetLevel"
              lat={coordinates.lat}
              lng={coordinates.lng}
              label="Explorer le quartier"
              title="Le quartier du bien"
              description={address || "Localisation indicative"}
              ariaLabel="Explorer le quartier sur la carte"
              icon={MapPin}
              className={`${styles.button} ${styles.outline}`}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}
