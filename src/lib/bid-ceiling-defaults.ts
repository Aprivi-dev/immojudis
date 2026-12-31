// Hypothèses de départ du plafond, tirées de la vente elle-même : surface,
// occupation, état, montants lus dans l'annonce, loyer et charges du secteur.
import { guaranteeGapEur, saleGuarantee, type SaleGuarantee } from "@/lib/auction-cost-analysis";
import {
  CEILING_LIMITS,
  WORKS_CONTINGENCY_PCT,
  WORKS_MONTHS,
  type CeilingHypotheses,
  type CeilingProfile,
  type CeilingProject,
  type CeilingWorksKey,
  type FeeSource,
  type OccupationCase,
  type ValueReliability,
} from "@/lib/bid-ceiling-engine";
import { consignationRuleOf, type FeeRegime } from "@/lib/fee-regime-definitions";
import { readNotarySaleConditions } from "@/lib/notary-sale-conditions";
import type { CeilingMarketEstimate } from "@/lib/market-estimate-ceiling";
import { occupancyClass, occupancyDetail } from "@/lib/occupancy-status";
import { propertyFamily } from "@/lib/property-type-family";
import type { WorksBreakdownItem } from "@/lib/works-breakdown";
import {
  DEFAULT_PRELIMINARY_FEES,
  DEFAULTS,
  estimateWorksBudget,
  registrationRateForDepartment,
  WORKS_SCENARIOS,
} from "@/lib/profitability";
import { isRentApplicable, resolveRentReference, type RentReference } from "@/lib/rent-reference";
import {
  acceptsEnteredBuiltSurface,
  getMarketValuationSurfaces,
  publishedBuiltSurface,
  validEnteredSurface,
} from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";
/*
 * Statut des valeurs par défaut du plafond (état au 31/10/2026).
 *
 * AUCUNE des constantes ci-dessous ne vient d'une source publique ou d'une mesure : ce sont des
 * hypothèses de travail d'Immojudis, des ordres de grandeur choisis par l'équipe. Elles ne valent
 * ni barème, ni moyenne constatée. Chacune est affichée comme hypothèse modifiable dans le panneau
 * des hypothèses ; la changer ici déplace tous les plafonds (voir `CEILING_ENGINE_VERSION`).
 * Pour en faire une valeur sourcée, citer la source (nom, date de lecture) à côté de la constante.
 *
 * - DEFAULT_RELEASE_COST : hypothèse, non sourcée (aucun devis ni statistique de commissaires de justice).
 * - DEFAULT_RELEASE_MONTHS : hypothèse, non sourcée ; la durée réelle d'une libération dépend du dossier.
 * - DEFAULT_RENTED_DISCOUNT_PCT : hypothèse, non sourcée ; citée telle quelle sur /methode-pepites.
 * - DEFAULT_CONDO_CHARGES_PER_M2, DEFAULT_MONTHLY_INSURANCE : hypothèses, non sourcées.
 * - DEFAULT_FINANCING_RATE_PCT, DEFAULT_RESALE_MONTHS, DEFAULT_SELLING_COSTS_PCT : hypothèses
 *   modifiables, non sourcées.
 * - DEFAULT_VACANCY_PCT, DEFAULT_NON_RECOVERABLE_PCT : hypothèses de rendement, non sourcées.
 * - Taxe foncière : plus de valeur par défaut. Elle dépendait de la table de loyers départementaux de
 *   `rent-reference.ts` (sans source) ; sans montant saisi elle vaut 0 et le champ est « à renseigner »
 *   (`carrying.annualPropertyTaxSource`).
 */
/** Commissaire de justice, serrurier, garde-meubles : ordre de grandeur d'une libération. */
const DEFAULT_RELEASE_COST = 3_000;
const DEFAULT_RELEASE_MONTHS = 12;
export const DEFAULT_RENTED_DISCOUNT_PCT = 10;
/** Charges de copropriété moyennes, en € par m² et par mois. */
const DEFAULT_CONDO_CHARGES_PER_M2 = 2.5;
const DEFAULT_MONTHLY_INSURANCE = 15;
const DEFAULT_FINANCING_RATE_PCT = 4;
const DEFAULT_RESALE_MONTHS = 4;
const DEFAULT_SELLING_COSTS_PCT = 5;
const DEFAULT_VACANCY_PCT = 5;
const DEFAULT_NON_RECOVERABLE_PCT = 7;

export type CeilingUserChoices = {
  project?: CeilingProject;
  profile?: CeilingProfile;
  customMarginPct?: number | null;
  manualPricePerM2?: number | null;
  works?: { key: CeilingWorksKey; amount: number; months?: number | null } | null;
  /**
   * Postes saisis dans « Détail de vos travaux » (point 74). Gardés dans le navigateur avec les autres
   * choix, jamais envoyés au serveur ; seul leur total alimente `works.amount`.
   */
  worksBreakdown?: WorksBreakdownItem[];
  /** Budget travaux que le total des postes a remplacé : rendu quand ce total disparaît. */
  replacedWorks?: CeilingUserChoices["works"];
  occupation?: OccupationCase | null;
  releaseMonths?: number | null;
  releaseCost?: number | null;
  rentedDiscountPct?: number | null;
  fpt?: number | null;
  lawyerFees?: number | null;
  /**
   * Vente notariale : garantie à déposer lue dans les conditions de la vente (vente à la bougie),
   * honoraires de négociation (en % du prix) et frais de publicité (vente interactive).
   */
  consignation?: number | null;
  negotiationFeeRatePct?: number | null;
  advertisingFees?: number | null;
  registrationRatePct?: number | null;
  taxRegime?: "registration" | "vat";
  monthlyCharges?: number | null;
  annualPropertyTax?: number | null;
  financingRatePct?: number | null;
  monthlyRent?: number | null;
  /**
   * Charges récupérables comprises dans le loyer d'annonce estimé (€/mois), à saisir ; vide par défaut.
   * Sans effet sur un loyer saisi (déjà hors charges).
   */
  recoverableCharges?: number | null;
  targetNetYieldPct?: number | null;
  sellingCostsPct?: number | null;
};

/**
 * Cas d'occupation du plafond pour un `occupancy_status`. Même classe que l'écart au marché et le
 * libellé (`occupancyClass`, `occupancyDetail`) : « inoccupé » est un bien libre (aucun coût de
 * libération), pas un bien occupé. Une valeur qu'aucune règle ne reconnaît est « inconnu ».
 */
export function occupationCaseForStatus(status: string | null | undefined): OccupationCase {
  switch (occupancyClass(status)) {
    case "vacant":
      return "libre";
    case "rented":
      return "loue";
    case "occupied":
      return occupancyDetail(status) === "squatted" ? "squat" : "occupe";
    default:
      return "inconnu";
  }
}

/** Les choix que le calcul et le rapport retiennent : un taux ou une durée au-delà de sa limite y est ramené. */
export function limitCeilingChoices(choices: CeilingUserChoices): CeilingUserChoices {
  const limited = { ...choices };
  for (const field of Object.keys(CEILING_LIMITS) as Array<keyof typeof CEILING_LIMITS>) {
    const value = limited[field];
    if (value != null) limited[field] = Math.min(value, CEILING_LIMITS[field].max);
  }
  return limited;
}

/**
 * Hypothèses de départ du plafond d'une vente. `regime` : le régime de frais de la vente ; absent,
 * le calcul est celui du tribunal (barème, frais par défaut et consignation d'origine), sans que
 * l'hypothèse porte de régime. `rentReference` : la référence de loyer de la vente (carte ANIL à la
 * commune, lue par le serveur) ; absente, le loyer départemental sert de repli.
 * `enteredSurfaceM2` : la surface que l'utilisateur a lue dans les pièces (« Mon dossier »), retenue
 * seulement quand l'annonce ne publie pas la surface bâtie (`acceptsEnteredBuiltSurface`).
 */
export function buildCeilingHypotheses(
  sale: AuctionSale,
  estimate: CeilingMarketEstimate | null,
  userChoices: CeilingUserChoices = {},
  regime: FeeRegime | null = null,
  rentReference: RentReference | null = null,
  enteredSurfaceM2: number | null = null,
): CeilingHypotheses {
  const choices = limitCeilingChoices(userChoices);
  // Surface lue dans les pièces par l'utilisateur (« Mon dossier ») : elle ne remplace qu'une surface
  // que l'annonce ne publie pas (absente ou estimée), jamais une surface publiée. Sans l'une ni l'autre,
  // aucune surface : une surface provisoire ne chiffre ni la valeur, ni les travaux, ni le loyer.
  const entered = acceptsEnteredBuiltSurface(sale) ? validEnteredSurface(enteredSurfaceM2) : null;
  const surface = entered ?? publishedBuiltSurface(sale);
  const apartment = propertyFamily(sale.property_type) === "apartment";
  // Un bien qui n'est pas un logement (terrain, parking, local…) n'a aucun loyer de référence.
  const reference = isRentApplicable(sale)
    ? resolveRentReference(rentReference, sale.department)
    : null;
  const referenceRent = surface && reference ? Math.round(surface * reference.rentPerM2) : null;
  // Charges récupérables comprises dans le loyer d'annonce : saisies par l'utilisateur, jamais inventées.
  // Elles sont retirées du loyer d'annonce estimé (ANIL, charges comprises) : le loyer retenu est hors charges.
  const recoverableCharges = positive(choices.recoverableCharges);
  const estimatedRent =
    referenceRent && recoverableCharges
      ? Math.max(0, referenceRent - recoverableCharges) || null
      : referenceRent;
  const notarial = regime?.kind === "notarial";
  // Les frais préalables sont une notion du tribunal : une vente notariale n'en a pas.
  const preliminary = notarial ? null : preliminaryFeesFromSale(sale);
  const conditions = notarial ? readNotarySaleConditions(sale) : null;
  const enteredDeposit = positive(choices.consignation);
  const consignationRule = consignationRuleOf({ regime });
  // Un régime sans garantie (vente interactive) ne lit aucune consignation dans le texte de l'annonce :
  // un montant parasite (« garantie de 3 000 € » d'une autre mention) ne devient pas une garantie.
  // Sinon, la garantie de la fiche (`saleGuarantee`) : un montant lu ou publié est repris tel quel ;
  // un montant calculé l'est par `consignationAmount`, avec la même règle (ou le taux de l'annonce).
  const guarantee = consignationRule === null ? null : saleGuarantee(sale);
  const consignation =
    consignationRule === null
      ? null
      : (enteredDeposit ??
        (guarantee && guarantee.origin !== "calculated" ? guarantee.amountEur : null));
  const consignationRatePct =
    consignation == null && guarantee?.origin === "calculated" && guarantee.rateRead
      ? guarantee.ratePct
      : null;
  const consignationPublishedEur = consignation == null ? guaranteeGapEur(guarantee) : null;
  const works = choices.works ?? { key: "aucun" as const, amount: 0 };
  // Un scénario au m² suit la surface retenue. Sans elle, son montant enregistré reste, sauf s'il a pu
  // être chiffré sur une surface provisoire. Un montant de l'utilisateur (« devis ») ne change jamais.
  const worksPerM2 = WORKS_SCENARIOS.find((item) => item.key === works.key);
  const worksAmount =
    worksPerM2 && (surface || getMarketValuationSurfaces(sale).builtSurfaceEstimated)
      ? estimateWorksBudget(surface, worksPerM2.key)
      : works.amount;
  // 0 n'est pas un loyer : un champ vidé ou à 0 revient au loyer de référence, ou à « absent ».
  const manualRent = positive(choices.monthlyRent);
  const buyerFees = regime?.buyerFeesFromListing ? buyerFeesHypothesis(conditions, choices) : null;
  // Une vente par offres ne publie pas de mise à prix : son prix de départ est la première offre
  // possible (`starting_price_eur` en porte le même montant).
  const startingPrice =
    regime?.labels.byOffers === true
      ? (conditions?.firstOfferEur ?? sale.starting_price_eur ?? null)
      : (sale.starting_price_eur ?? null);

  return {
    ...(regime ? { regime } : {}),
    project: choices.project ?? "habiter",
    profile: choices.profile ?? "equilibre",
    customMarginPct: choices.customMarginPct ?? null,
    surface,
    ...(entered != null ? { surfaceEnteredByUser: true } : {}),
    startingPrice,
    value: valueHypothesis(estimate, surface, choices),
    works: {
      key: works.key,
      amount: Math.max(0, Math.round(worksAmount || 0)),
      contingencyPct: WORKS_CONTINGENCY_PCT,
      months: works.months ?? WORKS_MONTHS[works.key],
    },
    occupation: {
      case: choices.occupation ?? occupationCaseForStatus(sale.occupancy_status),
      releaseMonths: choices.releaseMonths ?? DEFAULT_RELEASE_MONTHS,
      releaseCost: choices.releaseCost ?? DEFAULT_RELEASE_COST,
      rentedDiscountPct: choices.rentedDiscountPct ?? DEFAULT_RENTED_DISCOUNT_PCT,
    },
    carrying: {
      monthlyCharges:
        choices.monthlyCharges ??
        (apartment && surface ? Math.round(surface * DEFAULT_CONDO_CHARGES_PER_M2) : 0),
      // La taxe foncière n'est jamais devinée : sans montant saisi, elle vaut 0 et le champ est
      // « à renseigner » (`annualPropertyTaxSource: "absente"`). L'ancienne valeur par défaut
      // (8 % du loyer départemental, ou 12 € par m² hors table) reposait sur des loyers sans source.
      annualPropertyTax: choices.annualPropertyTax ?? 0,
      annualPropertyTaxSource: choices.annualPropertyTax != null ? "saisie" : "absente",
      monthlyInsurance: DEFAULT_MONTHLY_INSURANCE,
      financingRatePct: choices.financingRatePct ?? DEFAULT_FINANCING_RATE_PCT,
      resaleMonths: DEFAULT_RESALE_MONTHS,
    },
    fees: {
      // Chez le notaire : ni frais préalables, ni avocat (ce que l'utilisateur aurait saisi pour
      // une autre vente n'entre pas dans le calcul).
      fpt: notarial
        ? 0
        : (choices.fpt ??
          preliminary ??
          regime?.defaultPreliminaryFees ??
          DEFAULT_PRELIMINARY_FEES),
      lawyerFees: notarial
        ? 0
        : (choices.lawyerFees ?? regime?.defaultLawyerFees ?? DEFAULTS.lawyerFees),
      department: sale.department ?? null,
      registrationRate:
        choices.registrationRatePct != null
          ? choices.registrationRatePct / 100
          : registrationRateForDepartment(sale.department),
      taxRegime: choices.taxRegime ?? "registration",
      ...(regime ? { emolumentBrackets: regime.emolumentScale.brackets } : {}),
      ...(regime && regime.organizationFeeRate > 0
        ? { organizationFeeRate: regime.organizationFeeRate }
        : {}),
      ...(buyerFees
        ? {
            negotiationFeeRate: buyerFees.negotiationFeeRate,
            advertisingFees: buyerFees.advertisingFees,
          }
        : {}),
    },
    feesSource: {
      fpt: notarial
        ? "document"
        : choices.fpt != null
          ? "saisie"
          : preliminary != null
            ? "document"
            : "defaut",
      consignation: consignationSource(enteredDeposit != null, guarantee, consignationRule),
      ...(buyerFees
        ? { negotiation: buyerFees.negotiationSource, advertising: buyerFees.advertisingSource }
        : {}),
    },
    ...(notarial ? { overbidAllowed: conditions?.overbidAllowed ?? null } : {}),
    rent: {
      monthly: manualRent ?? estimatedRent,
      source: manualRent != null ? "saisi" : estimatedRent ? "estime" : "absent",
      ...(manualRent == null && estimatedRent && reference ? { reference } : {}),
      recoverableCharges,
      // Loyer d'annonce ANIL (charges comprises) sans charges saisies : le rendement n'est pas « net ».
      ...(manualRent == null &&
      estimatedRent &&
      !recoverableCharges &&
      reference?.source.startsWith("anil_")
        ? { chargesIncluded: true as const }
        : {}),
      vacancyPct: DEFAULT_VACANCY_PCT,
      nonRecoverablePct: DEFAULT_NON_RECOVERABLE_PCT,
      targetNetYieldPct: choices.targetNetYieldPct ?? null,
    },
    resale: { sellingCostsPct: choices.sellingCostsPct ?? DEFAULT_SELLING_COSTS_PCT },
    consignation,
    ...(consignationRatePct != null ? { consignationRatePct } : {}),
    ...(consignationPublishedEur != null ? { consignationPublishedEur } : {}),
  };
}

function consignationSource(
  entered: boolean,
  guarantee: SaleGuarantee | null,
  rule: ReturnType<typeof consignationRuleOf>,
): CeilingHypotheses["feesSource"]["consignation"] {
  if (entered) return "saisie";
  // Lu pour la vente, publié par l'annonce ou calculé avec le taux qu'elle indique : lu ; calculé
  // avec la règle légale du tribunal : la règle.
  if (guarantee) {
    return guarantee.origin !== "calculated" || guarantee.rateRead ? "document" : "regle";
  }
  // Rien de connu. Une valeur par défaut qui n'est pas une règle de loi (vente à la bougie) est à
  // confirmer ; la règle légale ne donne aucun montant pour une vente au tribunal non confirmée ou
  // sans mise à prix. Une vente sans garantie (règle `null`) garde la source de la règle.
  if (rule?.estimated) return "defaut";
  return rule === null ? "regle" : "absente";
}

type BuyerFeesHypothesis = {
  negotiationFeeRate: number;
  advertisingFees: number;
  negotiationSource: FeeSource;
  advertisingSource: FeeSource;
};

/**
 * Honoraires de négociation et frais de publicité de l'acquéreur d'une vente interactive, lus dans
 * l'annonce ou saisis. Sans montant lu, rien n'est inventé :
 *  - le vendeur paie les honoraires : 0, lu dans l'annonce ;
 *  - l'acquéreur les paie : le taux lu est appliqué au prix ; sans taux lu, 0 est compté et le poste
 *    est signalé comme estimé, à confirmer dans les conditions de la vente ;
 *  - le redevable est inconnu : par prudence le taux lu est compté, le poste est signalé estimé ;
 *  - frais de publicité : ceux de l'annonce quand ils sont indiqués, sinon 0 (le pipeline n'écrit
 *    pas un montant nul).
 * Ce que l'utilisateur saisit remplace la valeur lue ou par défaut (source `saisie`).
 */
function buyerFeesHypothesis(
  conditions: ReturnType<typeof readNotarySaleConditions>,
  choices: CeilingUserChoices,
): BuyerFeesHypothesis {
  const enteredRate = choices.negotiationFeeRatePct;
  const enteredAdvertising = choices.advertisingFees;
  const payer = conditions?.negotiationFeePayer ?? null;
  const rate = conditions?.negotiationFeeRate ?? null;
  let negotiationFeeRate = 0;
  let negotiationSource: FeeSource = "defaut";
  if (enteredRate != null) {
    negotiationFeeRate = Math.max(0, enteredRate) / 100;
    negotiationSource = "saisie";
  } else if (payer === "VENDEUR") {
    negotiationSource = "document";
  } else if (rate != null) {
    negotiationFeeRate = rate;
    negotiationSource = payer === "ACQUEREUR" ? "document" : "defaut";
  }
  const listedAdvertising = conditions?.advertisingFeesEur ?? null;
  return {
    negotiationFeeRate,
    advertisingFees:
      enteredAdvertising != null ? Math.max(0, enteredAdvertising) : (listedAdvertising ?? 0),
    negotiationSource,
    advertisingSource:
      enteredAdvertising != null ? "saisie" : listedAdvertising != null ? "document" : "defaut",
  };
}

function valueHypothesis(
  estimate: CeilingMarketEstimate | null,
  surface: number | null,
  choices: CeilingUserChoices,
): CeilingHypotheses["value"] {
  const manual = positive(choices.manualPricePerM2);
  if (manual && surface) {
    return {
      amount: Math.round(manual * surface),
      source: "saisie",
      upperAmount: null,
      reliability: "saisie",
      sampleSize: null,
      surfaceEstimated: false,
    };
  }
  const usable = estimate?.actionable === true ? estimate : null;
  const median = positive(usable?.medianPricePerM2);
  const estimated = positive(usable?.estimatedValueEur);
  const amount = estimated ?? (median && surface ? Math.round(median * surface) : null);
  const p75 = positive(usable?.p75PricePerM2);
  return {
    amount,
    source: estimated ? "estimation" : amount ? "mediane" : "absente",
    upperAmount: p75 && surface ? Math.round(p75 * surface) : null,
    reliability: (usable?.qualityLabel as ValueReliability | undefined) ?? "fragile",
    sampleSize: usable?.effectiveSampleSize ?? usable?.sampleSize ?? null,
    salesCount: usable && Number.isInteger(usable.sampleSize) ? usable.sampleSize : null,
    surfaceEstimated: usable?.subjectSurfaceEstimated === true,
  };
}

const PRELIMINARY_FEES_PATTERN =
  /frais\s+pr[ée]alables(?:\s+(?:taxés|tax[ée]s|de\s+(?:la\s+)?(?:vente|poursuite)|s['’]?[ée]l[èe]vent|estim[ée]s|d['’]un\s+montant|[àa]|de|au\s+titre|:|environ)){0,6}\s*:?\s*([0-9][0-9\s.,]*)\s*(?:€|euros?|EUR)/i;

/** Frais préalables lus dans l'annonce, quand elle les chiffre. */
export function preliminaryFeesFromSale(sale: AuctionSale): number | null {
  const texts = [
    sale.source_description,
    sale.description,
    JSON.stringify(sale.source_blocks ?? {}),
  ];
  for (const text of texts) {
    const match = typeof text === "string" ? PRELIMINARY_FEES_PATTERN.exec(text) : null;
    const amount = match ? moneyValue(match[1]) : null;
    if (amount != null && amount >= 300 && amount <= 60_000) return amount;
  }
  return null;
}

function moneyValue(raw: string): number | null {
  const compact = raw.replace(/\s/g, "");
  const normalized = /,\d{1,2}$/.test(compact)
    ? compact.replace(/\./g, "").replace(",", ".")
    : compact.replace(/[.,]/g, "");
  const value = Number.parseFloat(normalized);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

function positive(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}
