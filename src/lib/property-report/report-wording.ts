import { FEE_REGIMES, type FeeRegime, type FeeRegimeKey } from "@/lib/fee-regime";
import { formatDate } from "@/lib/format";

/**
 * Le régime dont un rapport enregistré prend les mots : celui de son plafond
 * (`ceiling_snapshot.regime`) ou, à défaut, pour une vente chez le notaire (`snapshot.sale.venueType`)
 * dont l'annonce ne dit pas le mode, l'adjudication, la formulation la plus neutre.
 */
function wordingRegime(regimeKey: unknown, venueType: unknown): FeeRegime | null {
  if (typeof regimeKey === "string" && Object.hasOwn(FEE_REGIMES, regimeKey)) {
    return FEE_REGIMES[regimeKey as FeeRegimeKey] ?? null;
  }
  return venueType === "notary" ? (FEE_REGIMES.notary_auction ?? null) : null;
}

/** Les mots d'une vente hors du tribunal : adjudication ou offres chez le notaire, cession de l'État. */
export type OutOfCourtWording = "auction" | "offers" | "state";

/** Une cession de l'État se fait aux enchères, par appel d'offres ou à l'amiable. */
export const BEFORE_ANY_STATE_BID = "avant toute offre ou enchère";

/** Les mots de la vente ; `null` : ceux du tribunal, dans lesquels les analyses sont écrites. */
export function outOfCourtWording(
  regimeKey: unknown,
  venueType: unknown,
): OutOfCourtWording | null {
  const regime = wordingRegime(regimeKey, venueType);
  if (regime?.kind === "notarial") return regime.labels.byOffers ? "offers" : "auction";
  return !regime && venueType === "state" ? "state" : null;
}

/**
 * Vocabulaire des rapports enregistrés (PDF, dossier de financement, page partagée), choisi d'après
 * le régime de `wordingRegime`. Sans lui (rapport antérieur aux régimes, vente sans plafond), c'est
 * le vocabulaire du tribunal, celui d'origine (« mise à prix », « enchère », « frais de poursuite »),
 * sauf le lieu, le moment et la garantie d'une cession de l'État (`outOfCourtWording`). Une vente notariale par
 * offres n'a ni mise à prix ni enchère : « première offre possible », « offre plafond ».
 */
export type ReportWording = {
  /** « Mise à prix » ou « Première offre possible ». */
  referencePrice: string;
  /** « mise à prix » ou « première offre possible ». */
  referencePriceLower: string;
  marketGapLabel: string;
  /** Intitulé du plafond : « Enchère plafond (simulation) » ou « Offre plafond (simulation) ». */
  ceilingLabel: string;
  /** « avant toute enchère » ou « avant toute offre ». */
  beforeAnyBid: string;
  /** « l’enchère plafond » ou « l’offre plafond ». */
  ceilingTermWithArticle: string;
  /** Ce que couvrent les frais estimés par défaut, entre parenthèses du dossier de financement. */
  feesCoverage: string;
  /** Phrase du plafond inférieur au prix de départ. */
  belowStartSentence: string;
  /** « Tribunal » (vente judiciaire) ou « Lieu de la vente » (notaire, cession de l’État). */
  venueLabel: string;
  /** « Préparation audience » (tribunal) ou « Préparation de la vente » (notaire, cession de l’État). */
  audiencePreparation: string;
  /** « avant l’audience » ou « avant la vente » (dossier de financement). */
  beforeHearing: string;
  /** Intertitre de la garantie du dossier de financement : « …avant les enchères » ou « …avant votre offre ». */
  guaranteeHeading: string;
  /** Pied de page du PDF : « …avant toute enchère » ou « …avant toute offre ». */
  footerSentence: string;
};

const capitalize = (value: string) => `${value.charAt(0).toUpperCase()}${value.slice(1)}`;

const NOTARY_FEES_COVERAGE: Partial<Record<FeeRegimeKey, string>> = {
  notary_auction: "émoluments du notaire, droits de mutation, frais d’organisation et de publicité",
  notary_online:
    "émoluments du notaire, droits de mutation, honoraires de négociation et frais de publicité selon l’annonce",
};

export function reportWording(regimeKey: unknown, venueType?: unknown): ReportWording {
  const regime = wordingRegime(regimeKey, venueType);
  const labels = regime?.labels;
  const saleWording = outOfCourtWording(regimeKey, venueType);
  const outOfCourt = saleWording != null;
  const state = saleWording === "state";
  const byOffers = labels?.byOffers === true;
  const beforeAnyBid = state
    ? BEFORE_ANY_STATE_BID
    : byOffers
      ? "avant toute offre"
      : "avant toute enchère";
  const referencePriceLower = labels?.referencePriceTerm ?? "mise à prix";
  return {
    venueLabel: outOfCourt ? "Lieu de la vente" : "Tribunal",
    audiencePreparation: outOfCourt ? "Préparation de la vente" : "Préparation audience",
    guaranteeHeading: state
      ? "Garantie à remettre avec votre offre ou avant les enchères"
      : byOffers
        ? "Garantie à remettre avant votre offre"
        : "Garantie à remettre avant les enchères",
    beforeHearing: state
      ? BEFORE_ANY_STATE_BID
      : outOfCourt
        ? "avant la vente"
        : "avant l’audience",
    footerSentence: `Immojudis - rapport indicatif. Vérifiez les pièces officielles avec votre avocat ou votre notaire ${beforeAnyBid}.`,
    referencePrice: capitalize(referencePriceLower),
    referencePriceLower,
    marketGapLabel: `Écart entre la ${referencePriceLower} et la valeur estimée`,
    ceilingLabel: labels?.ceilingSimulationLabel ?? "Enchère plafond (simulation)",
    ceilingTermWithArticle: labels?.ceilingTermWithArticle ?? "l’enchère plafond",
    beforeAnyBid,
    // Les frais simulés sans régime sont ceux du tribunal, quels que soient les mots du rapport.
    feesCoverage:
      NOTARY_FEES_COVERAGE[regimeKey as FeeRegimeKey] ??
      "émoluments, droits de mutation, frais de poursuite, honoraires d’avocat",
    belowStartSentence: byOffers
      ? "Plafond inférieur à la première offre possible : ce scénario ne permet pas de faire une offre."
      : "Plafond inférieur à la mise à prix : ce scénario ne permet pas d’enchérir au prix de départ.",
  };
}

/**
 * Avertissement en tête du rapport partagé public (proposition juridique J1, validée le 08/11/2026) :
 * le destinataire du lien n'a pas accepté les CGU. Même module que le pied de page du PDF
 * (`footerSentence`), pour que les mentions des rapports restent au même endroit. `calculatedAt` :
 * date de génération du rapport ; absente ou illisible, la phrase est donnée sans date.
 */
export function reportIndicativeNotice(calculatedAt: string | null | undefined): string {
  const date = calculatedAt ? new Date(calculatedAt) : null;
  const when = date && !Number.isNaN(date.getTime()) ? ` le ${formatDate(calculatedAt)}` : "";
  return `Rapport indicatif calculé automatiquement${when}. Ni conseil, ni recommandation d’enchérir ou de faire une offre, ni garantie de prix ou de rendement. Vérifiez les pièces officielles avec votre avocat ou votre notaire.`;
}
