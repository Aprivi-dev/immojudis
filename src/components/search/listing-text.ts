import { ANALYSIS_TRIAL_DAYS } from "@/lib/analysis-offer";
import { FLOOD_EXPOSED_SHORT } from "@/lib/pepite-flood-copy";
import {
  AI_REVIEW_SURFACE_FIELD_KEYS,
  firstBlockedAiReviewField,
  getAiReviewFieldResult,
  type AiReviewFieldKey,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "@/lib/ai-review-guard";
import { departmentCode } from "@/lib/department-code";
import { FRENCH_DEPARTMENTS } from "@/lib/departments";
import {
  formatDate,
  formatShortDate,
  formatStartingPrice,
  isQualifiedPropertyType,
  propertyTypeLabel,
} from "@/lib/format";
import { pricePerM2 } from "@/lib/geo";
import { parisDateKey } from "@/lib/paris-time";
import { feeRegimeKeysForVenue, type FeeRegimeKey } from "@/lib/fee-regime-open";
import { getSaleProcedure } from "@/lib/sale-procedure";
import { withDisplayCity } from "@/lib/search/city-name";
import { saleShortHeading } from "@/lib/seo";
import { ACCOUNT_ACCESS_LINE } from "@/lib/sale-unlock-account-texts";
import { FREE_ACCESS_LINE } from "@/lib/sale-unlocks";
import { getDisplaySurface } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";

/**
 * Textes d'une annonce partagés par la carte et la ligne du tableau : les deux vues doivent dire
 * la même chose, au même visiteur, avec les mêmes règles d'accès.
 */

/** Titre de carte : « Appartement », « Maison »… ; « Bien » quand le type n'est pas qualifié. */
export function cardTypeLabel(propertyType: string | null | undefined): string {
  return isQualifiedPropertyType(propertyType) ? propertyTypeLabel(propertyType) : "Bien";
}

/** Relecture IA d'une annonce, telle que la liste la reçoit. */
export type ListingReview = {
  aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus: AiReviewRequestStatus;
};

/** Champs d'une annonce que la relecture IA retient : aucun texte de la liste ne les reprend. */
export function listingBlockedFields({ aiReviewProjections, aiReviewStatus }: ListingReview): {
  type: boolean;
  city: boolean;
  /** Premier champ de surface retenu (celui dont `AiReviewField` dit la source), ou `null`. */
  surface: AiReviewFieldKey | null;
  price: boolean;
  date: boolean;
} {
  const blocked = (fieldKey: AiReviewFieldKey) =>
    getAiReviewFieldResult(aiReviewProjections, fieldKey, aiReviewStatus).blocked;
  return {
    type: blocked("property.property_type"),
    city: blocked("property.city"),
    surface: firstBlockedAiReviewField(
      aiReviewProjections,
      AI_REVIEW_SURFACE_FIELD_KEYS,
      aiReviewStatus,
    ),
    price: blocked("sale.starting_price_eur"),
    date: blocked("sale.sale_date"),
  };
}

const DEPARTMENT_NAMES = new Map(FRENCH_DEPARTMENTS.map(({ code, name }) => [code, name]));

/**
 * Ligne du département d'une carte : « Gironde (33) » ; « Département 975 » pour un code hors du
 * référentiel ; la valeur reçue telle quelle sinon. Une commune en cours de vérification ne laisse
 * pas son département (comme sur la fiche).
 */
export function listingDepartmentLine(sale: AuctionSale, review: ListingReview): string | null {
  if (listingBlockedFields(review).city) return null;
  const code = departmentCode(sale.department);
  const name = code ? DEPARTMENT_NAMES.get(code) : undefined;
  if (code) return name ? `${name} (${code})` : `Département ${code}`;
  return sale.department?.trim() || null;
}

/**
 * Titre court d'une carte (« Appartement de 39 m² à Beure ») et ce qui le compose : une surface ou
 * une commune en cours de vérification n'y entre pas, un type en cours de vérification devient
 * « Type de bien à confirmer ». Jamais le titre de la source (`sale.title`), qui peut dire ce que
 * la relecture ou l'offre retient (occupation, adresse, surface).
 */
export function listingHeading(
  sale: AuctionSale,
  review: ListingReview,
): { text: string; city: string | null; typeBlocked: boolean } {
  const blocked = listingBlockedFields(review);
  const shown = withDisplayCity(sale);
  const city = blocked.city ? null : shown.city?.trim() || null;
  const text = blocked.type
    ? `Type de bien à confirmer${city ? ` à ${city}` : ""}`
    : saleShortHeading({
        ...shown,
        city,
        app_surface_m2: blocked.surface ? null : sale.app_surface_m2,
      });
  return { text, city, typeBlocked: blocked.type };
}

/** Ligne d'accès par défaut d'une annonce que le visiteur peut ouvrir. */
export const LISTING_DETAIL_LINE = "Voir le détail";

/**
 * Ligne courte de chaque carte pendant l'essai à l'inscription (cartes d'un visiteur sans compte).
 * Les règles de l'essai ne sont écrites qu'une fois, dans la bannière repliable au-dessus de la liste
 * (`LaunchOfferListBanner`) : répétées sur 24 cartes, elles noyaient la liste.
 */
export const LISTING_LAUNCH_OFFER_LINE = `Inscription gratuite : ${ANALYSIS_TRIAL_DAYS} jours d’offre Analyse`;

/** Mention d'une cession domaniale dont la source ne publie aucun prix. */
const STATE_PRICE_NOT_PUBLISHED = "Prix non publié";

/** Cession domaniale (`venueType` « state ») sans prix publié : `starting_price_eur` absent ou nul. */
export function stateSaleWithoutPrice(sale: AuctionSale): boolean {
  // Le prix d'abord : une vente qui en publie un n'a pas besoin du type de vente.
  return (
    !(sale.starting_price_eur != null && sale.starting_price_eur > 0) &&
    getSaleProcedure(sale).venueType === "state"
  );
}

/**
 * Le prix d'une carte de résultat : « Prix non publié » pour une cession domaniale sans prix, sinon
 * la mise à prix (ou « Prix non communiqué » quand elle manque).
 */
export function listingPriceText(sale: AuctionSale): string {
  return stateSaleWithoutPrice(sale)
    ? STATE_PRICE_NOT_PUBLISHED
    : formatStartingPrice(sale.starting_price_eur);
}

/**
 * Prix au m² de la mise à prix : seulement avec une surface publiée, non estimée, qui n'est pas celle
 * d'un terrain (le prix d'un terrain au m² ne se compare pas à celui d'un logement). Jamais quand la
 * mise à prix ou la surface est en cours de vérification : il permettrait de recalculer l'une avec
 * l'autre.
 */
export function listingPricePerM2(sale: AuctionSale, review: ListingReview): number | null {
  const blocked = listingBlockedFields(review);
  if (stateSaleWithoutPrice(sale) || blocked.price || blocked.surface) return null;
  const surface = getDisplaySurface(sale);
  return surface.kind === "recorded"
    ? pricePerM2(sale.starting_price_eur, surface.value, surface.kind)
    : null;
}

/**
 * Un régime de frais est ouvert pour ce type de vente (le tribunal, la bougie et la vente
 * interactive d'une vente notariale) : le déblocage ouvre son plafond. Les cartes ignorent le
 * mode d'une vente notariale, que seules les conditions de la vente donnent.
 */
function ceilingOpenFor(sale: AuctionSale, open?: readonly FeeRegimeKey[]): boolean {
  return feeRegimeKeysForVenue(getSaleProcedure(sale).venueType, open).length > 0;
}

/**
 * Ce que la fiche coûte au visiteur : un compte gratuit, le déblocage d'une vente (ventes dont le
 * plafond est ouvert, le tribunal aujourd'hui) ou rien (« Voir le détail »). Offre de lancement active (`launchOffer`) : la ligne
 * courte de l'offre (`LISTING_LAUNCH_OFFER_LINE`) à la place de la ligne du compte gratuit,
 * pour toutes les ventes. Tant que l'état de l'offre est inconnu (`launchPending`, rendu serveur
 * compris), la ligne reste neutre : aucune promesse de quota qui serait remplacée à l'hydratation.
 */
export function listingAccessLine(
  sale: AuctionSale,
  access: {
    locked: boolean;
    analysisLocked: boolean;
    unlocked: boolean;
    launchOffer?: boolean;
    /** L'état de l'offre de lancement n'est pas encore lu (`useLaunchOffer().pending`). */
    launchPending?: boolean;
    /**
     * Compte reconnu dont les droits sont en cours de vérification (la liste publique reste
     * affichée, donc `locked`) : la ligne reste neutre. « Gratuit, sans carte bancaire » et
     * « Fiche complète avec un compte gratuit » s'adressent à un visiteur sans compte.
     */
    verifying?: boolean;
    /** Régimes de frais ouverts (`openFeeRegimesFromEnv`) ; absent : tous ceux qui sont définis. */
    openFeeRegimes?: readonly FeeRegimeKey[];
  },
): string {
  if (access.verifying || access.launchPending) return LISTING_DETAIL_LINE;
  if (access.locked) {
    if (access.launchOffer) return LISTING_LAUNCH_OFFER_LINE;
    return ceilingOpenFor(sale, access.openFeeRegimes)
      ? FREE_ACCESS_LINE
      : "Fiche complète avec un compte gratuit";
  }
  // Le déblocage n'est proposé que pour les ventes dont le plafond est ouvert (régime de frais).
  // Compte déjà créé : sa formule (`ACCOUNT_ACCESS_LINE`), pas celle d'un visiteur.
  if (access.analysisLocked && !access.unlocked && ceilingOpenFor(sale, access.openFeeRegimes)) {
    return ACCOUNT_ACCESS_LINE;
  }
  return LISTING_DETAIL_LINE;
}

/** Libellé d'une vente dont le jour est passé (heure de Paris) : jamais une date de 2020 en clair. */
export const PAST_SALE_LABEL = "Vente passée";

/**
 * Date affichée sur une carte : la date de la vente, ou « Vente passée » quand ce jour est derrière
 * nous. La comparaison se fait au jour près (Paris), comme le compte à rebours : une vente
 * d'aujourd'hui garde sa date jusqu'à minuit. `now` est injectable pour les tests.
 */
export function listingDateLabel(sale: AuctionSale, now: Date = new Date()): string {
  const date = sale.sale_date ? new Date(sale.sale_date) : null;
  if (date && Number.isFinite(date.getTime()) && parisDateKey(date) < parisDateKey(now)) {
    return PAST_SALE_LABEL;
  }
  return formatDate(sale.sale_date);
}

/**
 * Date courte de la case « Vente le » d'une carte : « 6 nov. 2026 » ; « Vente passée » et « Date à
 * confirmer » comme `listingDateLabel`.
 */
export function listingShortDateLabel(sale: AuctionSale): string {
  const long = listingDateLabel(sale);
  if (long === PAST_SALE_LABEL) return long;
  return formatShortDate(sale.sale_date, long);
}

/**
 * Pastille du type de vente d'une carte, avec les mots des filtres de type (« Au tribunal », « Chez
 * le notaire ») : la pastille et le filtre disent la même chose.
 */
export function saleTypeBadgeLabel(sale: AuctionSale): string {
  return {
    tribunal: "Au tribunal",
    notary: "Chez le notaire",
    state: "Vente domaniale",
    online: "En ligne",
    unknown: "Type de vente à préciser",
  }[getSaleProcedure(sale).venueType];
}

/**
 * Repère « Pépite » d'une annonce, et sa mention PPRi : les identifiants des deux ensembles sont en
 * minuscules. La mention ne vaut que pour une pépite affichée.
 */
export function pepiteFlags(
  saleId: string,
  pepiteSaleIds: ReadonlySet<string> | undefined,
  pepiteExposedSaleIds: ReadonlySet<string> | undefined,
): { pepite: boolean; pepiteFloodExposed: boolean } {
  const id = saleId.toLowerCase();
  const pepite = pepiteSaleIds?.has(id) === true;
  return { pepite, pepiteFloodExposed: pepite && pepiteExposedSaleIds?.has(id) === true };
}

/**
 * Nom accessible du lien qui couvre une carte, une ligne du tableau ou de la liste dense : « Voir »
 * et le titre court de la carte (`listingHeading`). Le titre seul ne distingue pas deux annonces de
 * la même ville, la liste de liens du lecteur d'écran en serait pleine d'homonymes : le prix, ou à
 * défaut la date, les sépare. Une valeur en cours de vérification n'entre jamais dans le nom : il ne
 * dit que ce que la carte montre.
 */
export function listingLinkLabel(
  sale: AuctionSale,
  options: ListingReview & { pepite?: boolean; pepiteFloodExposed?: boolean },
): string {
  const label = baseListingLinkLabel(
    sale,
    listingHeading(sale, options).text,
    listingBlockedFields(options),
  );
  // Le repère « Pépite » entre dans le nom du lien : un lecteur d'écran l'annonce sans ouvrir la carte. Un bien
  // dans le périmètre d'un PPRi le dit aussi (mention courte, sans montant).
  if (!options.pepite) return label;
  return options.pepiteFloodExposed
    ? `${label}, pépite. ${FLOOD_EXPOSED_SHORT}`
    : `${label}, pépite`;
}

function baseListingLinkLabel(
  sale: AuctionSale,
  title: string,
  blocked: { price?: boolean; date?: boolean },
): string {
  if (!blocked.price && sale.starting_price_eur != null && sale.starting_price_eur > 0) {
    // Prix positif : le texte est celui de la mise à prix, jamais « Prix non publié ».
    return `Voir ${title}, ${formatStartingPrice(sale.starting_price_eur)}`;
  }
  if (!blocked.date && sale.sale_date) {
    const date = listingDateLabel(sale);
    return `Voir ${title}, ${date === PAST_SALE_LABEL ? "vente passée" : `vente le ${date}`}`;
  }
  return `Voir ${title}`;
}
