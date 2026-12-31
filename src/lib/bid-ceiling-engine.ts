// Enchère plafond par « compte à rebours » : on part de ce que vaudra le bien,
// on retire la marge de sécurité, puis tout ce qu'il faudra payer en plus du
// prix (travaux, libération, portage, frais de la vente). Ce qui reste est la
// mise à ne pas dépasser. Toutes les valeurs sont en euros.
import type { RentReference } from "@/lib/rent-reference";
import {
  BUDGET_STEP_LABEL,
  SAFETY_MARGIN_STEP_LABEL,
  VALUE_STEP_LABEL,
} from "@/lib/ceiling-step-labels";
import {
  computeAcquisitionCosts,
  WORKS_SCENARIOS,
  type AcquisitionCostOptions,
  type AcquisitionCostResult,
} from "@/lib/profitability";
import {
  consignationRuleOf,
  labelsOf,
  ruleGuarantee,
  type ConsignationRule,
  type FeeRegime,
} from "@/lib/fee-regime-definitions";
import { TRIBUNAL_CONSIGNATION_RULE } from "@/lib/tribunal-consignation";
import { counted } from "@/lib/format/counted";
import { formatPercent, formatPrice, formatSurface } from "@/lib/format/numbers";

/**
 * Version des règles de calcul du plafond. À incrémenter dès qu'un résultat change volontairement
 * (barème, marge, hypothèse par défaut) : `bid-ceiling-characterization.test.ts` la compare à celle
 * qu'il a enregistrée avec le résultat de référence.
 *
 * Historique : « 2026-10-26.1 » (tests de caractérisation), « 2026-10-26.2 » (les frais préalables
 * du tribunal sortent de la base des droits de mutation et de la CSI, BOFiP § 50 ; régimes
 * notariaux), « 2026-10-26.3 » (lot 4a, n° 28 et 100 : plus de taxe foncière par défaut, elle vaut 0
 * tant qu'aucun montant n'est saisi ; « inoccupé » est un bien libre, sans coût de libération).
 */
export const CEILING_ENGINE_VERSION = "2026-10-26.3";

export type CeilingProject = "habiter" | "louer" | "revendre";
export type CeilingProfile = "prudent" | "equilibre" | "offensif";
export type OccupationCase = "libre" | "occupe" | "loue" | "squat" | "inconnu";
export type CeilingWorksKey = "aucun" | "rafraichissement" | "confort" | "premium" | "devis";
export type ValueReliability = "forte" | "correcte" | "fragile" | "saisie";
/**
 * D'où vient le montant d'un poste de frais : lu dans l'annonce ou les pièces (`document`), saisi par
 * l'utilisateur (`saisie`) ou valeur par défaut, à confirmer (`defaut`).
 */
export type FeeSource = "document" | "saisie" | "defaut";

export const CEILING_PROJECTS: ReadonlyArray<{
  key: CeilingProject;
  label: string;
  summary: string;
}> = [
  {
    key: "habiter",
    label: "Habiter",
    summary: "Payer nettement moins qu’un achat classique du même bien.",
  },
  {
    key: "louer",
    label: "Louer",
    summary: "Atteindre un rendement net cible avec le loyer du secteur.",
  },
  {
    key: "revendre",
    label: "Revendre",
    summary: "Revendre après travaux en gardant une marge après tous les frais.",
  },
];

export const CEILING_PROFILES: ReadonlyArray<{ key: CeilingProfile; label: string }> = [
  { key: "prudent", label: "Prudent" },
  { key: "equilibre", label: "Équilibré" },
  { key: "offensif", label: "Offensif" },
];

/** Marge gardée sous la valeur du bien (habiter, louer) ou marge de revente visée (revendre), en %. */
const PROFILE_MARGIN_PCT: Record<CeilingProject, Record<CeilingProfile, number>> = {
  habiter: { prudent: 15, equilibre: 10, offensif: 5 },
  louer: { prudent: 15, equilibre: 10, offensif: 5 },
  revendre: { prudent: 20, equilibre: 15, offensif: 10 },
};

/** Rendement net visé pour un projet locatif, en % du coût total. */
const TARGET_NET_YIELD_PCT: Record<CeilingProfile, number> = {
  prudent: 6,
  equilibre: 5,
  offensif: 4,
};

/** Une rénovation remet le bien au niveau des ventes les mieux placées, sans dépasser le quart supérieur. */
const WORKS_VALUE_UPLIFT_PCT: Record<CeilingWorksKey, number> = {
  aucun: 0,
  rafraichissement: 0,
  confort: 5,
  premium: 10,
  devis: 0,
};

export const WORKS_MONTHS: Record<CeilingWorksKey, number> = {
  aucun: 0,
  rafraichissement: 2,
  confort: 4,
  premium: 6,
  devis: 3,
};

export const WORKS_CONTINGENCY_PCT = 10;
/** Arrondi de l'enchère plafond (vers le bas) : le plafond en est toujours un multiple. */
export const BID_STEP = 500;

export type CeilingHypotheses = {
  /**
   * Régime de frais de la vente (règles et vocabulaire propres à son type). Absent : le régime du
   * tribunal, comme avant l'introduction des régimes.
   */
  regime?: FeeRegime | null;
  project: CeilingProject;
  profile: CeilingProfile;
  /** Remplace la marge du profil quand l'utilisateur la fixe lui-même. */
  customMarginPct?: number | null;
  surface: number | null;
  /**
   * La surface est celle que l'utilisateur a lue dans les pièces et saisie dans « Mon dossier »
   * (l'annonce ne la publie pas) : elle est signalée « saisie par vous » partout où elle est citée.
   */
  surfaceEnteredByUser?: boolean;
  startingPrice: number | null;
  value: {
    /** Valeur du bien dans l'état moyen des ventes du secteur. */
    amount: number | null;
    source: "estimation" | "mediane" | "saisie" | "absente";
    /** Valeur au prix du quart supérieur des ventes : plafond de la plus-value après travaux. */
    upperAmount: number | null;
    reliability: ValueReliability;
    /** Effectif (pondéré, décimal) : sous 8, la valeur est jugée fragile. */
    sampleSize: number | null;
    /** Nombre réel de ventes comparables, pour l'affichage (jamais l'effectif décimal). */
    salesCount?: number | null;
    surfaceEstimated: boolean;
  };
  works: { key: CeilingWorksKey; amount: number; contingencyPct: number; months: number };
  occupation: {
    case: OccupationCase;
    releaseMonths: number;
    releaseCost: number;
    rentedDiscountPct: number;
  };
  carrying: {
    monthlyCharges: number;
    annualPropertyTax: number;
    /**
     * `absente` : aucun montant saisi, la taxe foncière n'est pas comptée et le champ est à renseigner.
     * Absent du type pour les hypothèses déjà enregistrées : lu comme `saisie`.
     */
    annualPropertyTaxSource?: "saisie" | "absente";
    monthlyInsurance: number;
    financingRatePct: number;
    resaleMonths: number;
  };
  fees: Omit<AcquisitionCostOptions, "works"> & { fpt: number; lawyerFees: number };
  /**
   * Une source par poste de frais. `fpt` : frais préalables (tribunal). `consignation` : la garantie,
   * `regle` quand elle suit un texte de loi (tribunal), `defaut` quand elle est une valeur par
   * défaut (vente à la bougie), `absente` quand son montant n'est pas connu (vente au tribunal non
   * confirmée ou sans mise à prix : rien n'est compté, à confirmer). `negotiation` et `advertising` :
   * honoraires de négociation et frais de publicité de l'acquéreur (vente interactive).
   */
  feesSource: {
    fpt: FeeSource;
    consignation: FeeSource | "regle" | "absente";
    negotiation?: FeeSource;
    advertising?: FeeSource;
  };
  /** Ce que les conditions d'une vente notariale disent de la surenchère ; `null` : non lu. */
  overbidAllowed?: boolean | null;
  rent: {
    monthly: number | null;
    source: "saisi" | "estime" | "absent";
    /**
     * Référence dont vient le loyer estimé (carte ANIL à la commune ou repli départemental) : sa
     * source, sa fiabilité, son millésime. Absente quand le loyer est saisi ou manque.
     */
    reference?: RentReference | null;
    /** Charges récupérables saisies, comprises dans le loyer d'annonce estimé (€/mois) ; `null` : non saisies. */
    recoverableCharges?: number | null;
    /**
     * Loyer d'annonce estimé (ANIL, charges comprises) sans charges récupérables saisies : le rendement
     * qui en résulte est un rendement brut, charges comprises, jamais un rendement « net ».
     */
    chargesIncluded?: true;
    vacancyPct: number;
    nonRecoverablePct: number;
    targetNetYieldPct?: number | null;
  };
  resale: { sellingCostsPct: number };
  consignation: number | null;
  /**
   * Taux de la garantie lu dans l'annonce (en % de la mise à prix), appliqué à la place de celui de
   * la règle quand aucun montant n'est lu ni saisi. Absent des hypothèses enregistrées avant ce champ.
   */
  consignationRatePct?: number | null;
  /**
   * Montant de la garantie publié par l'annonce que la règle légale écarte (`saleGuarantee`) : le
   * calendrier de trésorerie l'écrit à côté de la règle. Absent sans écart ou quand l'utilisateur a
   * saisi un montant.
   */
  consignationPublishedEur?: number;
};

export type CeilingStep = {
  key: string;
  label: string;
  amount: number;
  kind: "start" | "add" | "minus" | "subtotal" | "result";
  detail: string;
};

export type CeilingPlan = {
  available: boolean;
  reason?: string;
  maxBid: number;
  /** Faux quand frais et travaux dépassent déjà le budget : aucune enchère n'est rentable. */
  reachable: boolean;
  binding: "valeur" | "rendement";
  /** Projet « Louer » sans loyer exploitable : le rendement ne limite pas le plafond. */
  rentMissing: boolean;
  valueAfterWorks: number;
  marginPct: number;
  dataMarginPct: number;
  marginAmount: number;
  rentedDiscount: number;
  sellingCosts: number;
  valueBudget: number;
  yieldBudget: number | null;
  budget: number;
  worksTotal: number;
  worksContingency: number;
  releaseCost: number;
  carryMonths: number;
  carryingFixed: number;
  financingAtMaxBid: number;
  feesAtMaxBid: AcquisitionCostResult;
  steps: CeilingStep[];
  startingPriceGap: number | null;
};

export function marginPctFor(
  h: Pick<CeilingHypotheses, "project" | "profile" | "customMarginPct">,
) {
  return h.customMarginPct != null && Number.isFinite(h.customMarginPct)
    ? clamp(h.customMarginPct, 0, CEILING_LIMITS.customMarginPct.max)
    : PROFILE_MARGIN_PCT[h.project][h.profile];
}

/** Marge ajoutée quand la valeur repose sur peu de ventes ou sur une surface estimée. */
function dataMarginPct(value: CeilingHypotheses["value"]): number {
  if (value.source === "saisie") return 0;
  const fragile = value.reliability === "fragile" || (value.sampleSize ?? 99) < 8;
  return (fragile ? 3 : 0) + (value.surfaceEstimated ? 2 : 0);
}

function occupationNeedsRelease(occupation: OccupationCase): boolean {
  return occupation === "occupe" || occupation === "squat" || occupation === "inconnu";
}

/** Plus forte réduction pour bien loué que le calcul applique, en % de la valeur. */
export const MAX_RENTED_DISCOUNT_PCT = 50;

/** Limites des hypothèses en taux et en mois, communes au calcul, aux champs de saisie et au rapport. */
export const CEILING_LIMITS = {
  customMarginPct: { max: 50, unit: "%" },
  releaseMonths: { max: 120, unit: "mois" },
  rentedDiscountPct: { max: MAX_RENTED_DISCOUNT_PCT, unit: "%" },
  negotiationFeeRatePct: { max: 20, unit: "%" },
  registrationRatePct: { max: 20, unit: "%" },
  financingRatePct: { max: 20, unit: "%" },
  targetNetYieldPct: { min: 0.5, max: 20, unit: "%" },
  sellingCostsPct: { max: 15, unit: "%" },
};

/** Réduction pour bien loué réellement appliquée, en % de la valeur. */
function rentedDiscountRatePct(h: CeilingHypotheses): number {
  return clamp(h.occupation.rentedDiscountPct, 0, MAX_RENTED_DISCOUNT_PCT);
}

/** Un budget au m² reçoit des imprévus ; un montant chiffré par l'utilisateur est repris tel quel. */
export function addsWorksContingency(key: CeilingWorksKey): boolean {
  return key !== "aucun" && key !== "devis";
}

export function computeCeilingPlan(h: CeilingHypotheses): CeilingPlan {
  const surface = positive(h.surface);
  const value = positive(h.value.amount);
  const feeOptions = { ...h.fees, works: 0 };
  if (!surface || !value) {
    return unavailablePlan(
      !surface ? "Surface du bien manquante" : "Valeur de marché à compléter",
      h,
    );
  }

  const uplift = WORKS_VALUE_UPLIFT_PCT[h.works.key] / 100;
  const ceilingValue = Math.max(value, positive(h.value.upperAmount) ?? value);
  const valueAfterWorks = Math.round(Math.min(value * (1 + uplift), ceilingValue));
  const rentedDiscount =
    h.occupation.case === "loue" && h.project !== "louer"
      ? Math.round(valueAfterWorks * (rentedDiscountRatePct(h) / 100))
      : 0;
  const marginPct = marginPctFor(h);
  const extraPct = dataMarginPct(h.value);
  const marginBase = h.project === "revendre" ? valueAfterWorks : valueAfterWorks - rentedDiscount;
  const marginAmount = Math.round(marginBase * ((marginPct + extraPct) / 100));
  const sellingCosts =
    h.project === "revendre"
      ? Math.round(
          valueAfterWorks *
            (clamp(h.resale.sellingCostsPct, 0, CEILING_LIMITS.sellingCostsPct.max) / 100),
        )
      : 0;
  const valueBudget = valueAfterWorks - rentedDiscount - marginAmount - sellingCosts;

  const worksBase = Math.max(0, Math.round(h.works.amount || 0));
  const worksContingency = !addsWorksContingency(h.works.key)
    ? 0
    : Math.round(worksBase * (clamp(h.works.contingencyPct, 0, 50) / 100));
  const worksTotal = worksBase + worksContingency;
  const release = occupationNeedsRelease(h.occupation.case);
  const releaseCost = release ? Math.max(0, Math.round(h.occupation.releaseCost)) : 0;
  const carryMonths =
    (release ? Math.max(0, h.occupation.releaseMonths) : 0) +
    (worksBase > 0 ? Math.max(0, h.works.months) : 0) +
    (h.project === "revendre" ? Math.max(0, h.carrying.resaleMonths) : 0);
  const monthlyCarry =
    Math.max(0, h.carrying.monthlyCharges) +
    Math.max(0, h.carrying.annualPropertyTax) / 12 +
    Math.max(0, h.carrying.monthlyInsurance);
  const carryingFixed = Math.round(carryMonths * monthlyCarry);
  const financingRate =
    clamp(h.carrying.financingRatePct, 0, CEILING_LIMITS.financingRatePct.max) / 100;
  const financing = (price: number, fees: number) =>
    Math.round((price + fees + worksTotal) * financingRate * (carryMonths / 12));

  const yieldBudget = h.project === "louer" ? rentalBudget(h) : null;
  const budget = yieldBudget != null ? Math.min(valueBudget, yieldBudget) : valueBudget;
  const binding = yieldBudget != null && yieldBudget < valueBudget ? "rendement" : "valeur";

  const totalAt = (price: number) => {
    const fees = computeAcquisitionCosts({ price, ...feeOptions });
    return (
      price +
      fees.acquisitionFeesTotal +
      worksTotal +
      releaseCost +
      carryingFixed +
      financing(price, fees.acquisitionFeesTotal)
    );
  };
  const maxBid = solveMaxBid(budget, totalAt);
  const reachable = maxBid > 0;
  const feesAtMaxBid = computeAcquisitionCosts({ price: maxBid, ...feeOptions });
  const financingAtMaxBid = financing(maxBid, feesAtMaxBid.acquisitionFeesTotal);

  const plan: CeilingPlan = {
    available: true,
    maxBid,
    reachable,
    binding,
    rentMissing: h.project === "louer" && yieldBudget == null,
    valueAfterWorks,
    marginPct,
    dataMarginPct: extraPct,
    marginAmount,
    rentedDiscount,
    sellingCosts,
    valueBudget: Math.round(valueBudget),
    yieldBudget: yieldBudget == null ? null : Math.round(yieldBudget),
    budget: Math.round(budget),
    worksTotal,
    worksContingency,
    releaseCost,
    carryMonths,
    carryingFixed,
    financingAtMaxBid,
    feesAtMaxBid,
    steps: [],
    startingPriceGap: positive(h.startingPrice) != null ? maxBid - (h.startingPrice ?? 0) : null,
  };
  plan.steps = buildSteps(h, plan, value);
  return plan;
}

/** « rendement net » ; « rendement brut, charges comprises » pour un loyer ANIL sans charges saisies. */
export function yieldNoun(h: Pick<CeilingHypotheses, "rent">): string {
  return h.rent.chargesIncluded ? "rendement brut, charges comprises" : "rendement net";
}

/** Coût total maximal compatible avec le rendement net visé. */
function rentalBudget(h: CeilingHypotheses): number | null {
  const rent = positive(h.rent.monthly);
  if (!rent) return null;
  const annualRent = rent * 12;
  const income =
    annualRent * (1 - clamp(h.rent.vacancyPct, 0, 50) / 100) -
    annualRent * (clamp(h.rent.nonRecoverablePct, 0, 50) / 100) -
    Math.max(0, h.carrying.annualPropertyTax) -
    Math.max(0, h.carrying.monthlyInsurance) * 12;
  const target = targetYieldPct(h);
  return income > 0 && target > 0 ? income / (target / 100) : 0;
}

export function targetYieldPct(h: Pick<CeilingHypotheses, "profile" | "rent">): number {
  const custom = h.rent.targetNetYieldPct;
  return custom != null && Number.isFinite(custom) && custom > 0
    ? clamp(custom, CEILING_LIMITS.targetNetYieldPct.min, CEILING_LIMITS.targetNetYieldPct.max)
    : TARGET_NET_YIELD_PCT[h.profile];
}

function buildSteps(h: CeilingHypotheses, plan: CeilingPlan, value: number): CeilingStep[] {
  const steps: CeilingStep[] = [
    {
      key: "value",
      label: VALUE_STEP_LABEL,
      amount: value,
      kind: "start",
      detail: valueDetail(h),
    },
  ];
  if (plan.valueAfterWorks > value) {
    steps.push({
      key: "uplift",
      label: "Plus-value après rénovation",
      amount: plan.valueAfterWorks - value,
      kind: "add",
      detail:
        "Une rénovation complète rapproche le bien des ventes les mieux valorisées du secteur. Nous la limitons au prix du quart supérieur des ventes.",
    });
  }
  if (plan.rentedDiscount > 0) {
    steps.push({
      key: "rented",
      label: "Réduction pour bien loué",
      amount: -plan.rentedDiscount,
      kind: "minus",
      // Phrase vraie aussi quand le compte a changé le taux : le champ dit d'où vient la valeur de départ.
      detail: `Vous ne pourrez ni habiter ce bien ni le revendre libre avant la fin du bail. Nous retirons ${formatPercent(rentedDiscountRatePct(h), 1)} de sa valeur : c’est une hypothèse, pas une mesure. L’écart réel dépend du bail et du loyer. Pour changer ce taux, ouvrez « Modifier les hypothèses », puis « Réduction pour bien loué ».`,
    });
  }
  const marginLabel =
    h.project === "revendre" ? "Marge de revente visée" : SAFETY_MARGIN_STEP_LABEL;
  const marginDetail =
    h.project === "revendre"
      ? `${plan.marginPct} % du prix de revente : c’est votre bénéfice avant impôt si tout se passe comme prévu.`
      : h.project === "habiter"
        ? `${plan.marginPct} % sous la valeur : ${labelsOf(h).marginWhy}.`
        : `${plan.marginPct} % sous la valeur : votre coussin si l’estimation est trop optimiste.`;
  steps.push({
    key: "margin",
    label: marginLabel,
    amount: -plan.marginAmount,
    kind: "minus",
    detail:
      plan.dataMarginPct > 0
        ? `${marginDetail} Nous ajoutons ${counted(plan.dataMarginPct, "point")} de prudence : ${dataMarginReason(h.value)}.`
        : marginDetail,
  });
  if (plan.sellingCosts > 0) {
    steps.push({
      key: "selling",
      label: "Frais de revente",
      amount: -plan.sellingCosts,
      kind: "minus",
      detail: `${h.resale.sellingCostsPct} % du prix de revente (agence, diagnostics). Mettez 0 si vous vendez sans intermédiaire.`,
    });
  }
  if (plan.binding === "rendement" && plan.yieldBudget != null) {
    steps.push({
      key: "yield",
      label: "Limite fixée par le loyer",
      amount: -(plan.valueBudget - plan.yieldBudget),
      kind: "minus",
      detail: `Avec ${formatPrice(h.rent.monthly ?? 0)} de loyer par mois, le coût total ne doit pas dépasser ${formatPrice(plan.yieldBudget)} pour un ${yieldNoun(h)} de ${targetYieldPct(h)} %.`,
    });
  }
  steps.push({
    key: "budget",
    label: BUDGET_STEP_LABEL,
    amount: plan.budget,
    kind: "subtotal",
    detail: "Tout compris : prix, frais de la vente, travaux, libération et portage.",
  });
  if (plan.worksTotal > 0) {
    steps.push({
      key: "works",
      label: worksLabel(h.works.key),
      amount: -(plan.worksTotal - plan.worksContingency),
      kind: "minus",
      detail: worksDetail(h),
    });
  }
  if (plan.worksContingency > 0) {
    steps.push({
      key: "contingency",
      label: `Imprévus de chantier (${h.works.contingencyPct} %)`,
      amount: -plan.worksContingency,
      kind: "minus",
      detail:
        "Une réserve pour les mauvaises surprises : un chantier dépasse presque toujours le budget initial.",
    });
  }
  if (plan.releaseCost > 0) {
    steps.push({
      key: "release",
      label: "Libération du bien",
      amount: -plan.releaseCost,
      kind: "minus",
      detail: releaseDetail(h),
    });
  }
  const carrying = plan.carryingFixed + plan.financingAtMaxBid;
  if (carrying > 0) {
    steps.push({
      key: "carrying",
      label: `Portage pendant ${plan.carryMonths} mois`,
      amount: -carrying,
      kind: "minus",
      detail: carryingDetail(h, plan),
    });
  }
  const labels = labelsOf(h);
  steps.push({
    key: "fees",
    label: labels.feesStepLabel,
    amount: -Math.round(plan.feesAtMaxBid.acquisitionFeesTotal),
    kind: "minus",
    detail: labels.feesStepDetail(formatPrice(plan.maxBid)),
  });
  steps.push({
    key: "ceiling",
    label: labels.ceilingStepLabel,
    amount: plan.maxBid,
    kind: "result",
    detail: labels.ceilingStepDetail,
  });
  return steps;
}

function valueDetail(h: CeilingHypotheses): string {
  const surface = `${formatSurface(h.surface ?? 0)}${h.surfaceEnteredByUser ? " (surface saisie par vous)" : ""}`;
  if (h.value.source === "saisie") return `Prix au m² que vous avez saisi, appliqué à ${surface}.`;
  const sales = h.value.salesCount;
  const plural = sales && sales > 1 ? "s" : "";
  const sample = sales ? ` à partir de ${sales} vente${plural} comparable${plural}` : "";
  const reliability = { forte: "solide", correcte: "correcte", fragile: "fragile", saisie: "" }[
    h.value.reliability
  ];
  return `Estimation Immojudis pour ${surface}${sample} (fiabilité ${reliability}). Elle correspond à un bien dans l’état moyen des ventes du secteur.`;
}

function dataMarginReason(value: CeilingHypotheses["value"]): string {
  const reasons = [];
  if (value.reliability === "fragile" || (value.sampleSize ?? 99) < 8)
    reasons.push("peu de ventes comparables");
  if (value.surfaceEstimated) reasons.push("surface estimée");
  return reasons.join(" et ");
}

function worksLabel(key: CeilingWorksKey): string {
  if (key === "devis") return "Travaux (votre montant)";
  const scenario = WORKS_SCENARIOS.find((item) => item.key === key);
  return scenario ? `Travaux : ${scenario.label.toLowerCase()}` : "Travaux";
}

function worksDetail(h: CeilingHypotheses): string {
  if (h.works.key === "devis")
    return "Montant saisi dans l’onglet Travaux (devis ou détail poste par poste).";
  const scenario = WORKS_SCENARIOS.find((item) => item.key === h.works.key);
  return scenario
    ? `${scenario.pricePerM2.toLocaleString("fr-FR")}\u00a0€/m² × ${formatSurface(h.surface ?? 0)} : ${scenario.scope}`
    : "";
}

function releaseDetail(h: CeilingHypotheses): string {
  const intro =
    h.occupation.case === "inconnu"
      ? "Occupation non confirmée : par prudence, nous comptons le coût d’une libération."
      : h.occupation.case === "squat"
        ? "Bien occupé sans droit ni titre : il faudra faire constater et libérer les lieux."
        : labelsOf(h).releaseOccupiedIntro;
  return `${intro} Frais de commissaire de justice, serrurier et garde-meubles estimés. Le délai (${h.occupation.releaseMonths} mois, trêve hivernale comprise) est compté dans le portage.`;
}

function carryingDetail(h: CeilingHypotheses, plan: CeilingPlan): string {
  const parts = [];
  if (h.carrying.monthlyCharges > 0)
    parts.push(`charges ${formatPrice(h.carrying.monthlyCharges)}/mois`);
  if (h.carrying.annualPropertyTax > 0)
    parts.push(`taxe foncière ${formatPrice(h.carrying.annualPropertyTax)}/an`);
  if (h.carrying.monthlyInsurance > 0)
    parts.push(`assurance ${formatPrice(h.carrying.monthlyInsurance)}/mois`);
  if (plan.financingAtMaxBid > 0)
    parts.push(
      `coût de l’argent ${h.carrying.financingRatePct} %/an (${formatPrice(plan.financingAtMaxBid)})`,
    );
  const periods = [];
  if (plan.releaseCost > 0) periods.push("libération");
  if (plan.worksTotal > 0) periods.push("travaux");
  if (h.project === "revendre") periods.push("revente");
  return `Ce que coûte le bien avant ${h.project === "louer" ? "le premier loyer" : h.project === "habiter" ? "d’emménager" : "la revente"} (${periods.join(", ")}) : ${parts.join(", ")}.`;
}

export type BidEvaluation = {
  price: number;
  fees: AcquisitionCostResult;
  financing: number;
  totalCost: number;
  /** Ce qu'il reste sous le budget total maximal (négatif : dépassement). */
  headroom: number;
  netYieldPct: number | null;
  resaleProfit: number | null;
};

/** Ce que coûte réellement une enchère donnée, avec les mêmes hypothèses que le plafond. */
export function evaluateBid(h: CeilingHypotheses, plan: CeilingPlan, price: number): BidEvaluation {
  const cleanPrice = Math.max(0, price || 0);
  const fees = computeAcquisitionCosts({ price: cleanPrice, ...h.fees, works: 0 });
  const financing = Math.round(
    (cleanPrice + fees.acquisitionFeesTotal + plan.worksTotal) *
      (clamp(h.carrying.financingRatePct, 0, CEILING_LIMITS.financingRatePct.max) / 100) *
      (plan.carryMonths / 12),
  );
  const totalCost = Math.round(
    cleanPrice +
      fees.acquisitionFeesTotal +
      plan.worksTotal +
      plan.releaseCost +
      plan.carryingFixed +
      financing,
  );
  const rent = positive(h.rent.monthly);
  const income = rent
    ? rent * 12 * (1 - h.rent.vacancyPct / 100) -
      rent * 12 * (h.rent.nonRecoverablePct / 100) -
      h.carrying.annualPropertyTax -
      h.carrying.monthlyInsurance * 12
    : null;
  return {
    price: cleanPrice,
    fees,
    financing,
    totalCost,
    headroom: plan.available ? plan.budget - totalCost : 0,
    netYieldPct:
      h.project === "louer" && income != null && totalCost > 0
        ? Math.round((income / totalCost) * 1000) / 10
        : null,
    resaleProfit:
      h.project === "revendre"
        ? Math.round(plan.valueAfterWorks - plan.sellingCosts - totalCost)
        : null,
  };
}

/**
 * Budget travaux maximal si l'on remporte la vente à `price` : ce qui reste sous
 * le budget total maximal une fois le prix, les frais, la libération et
 * le portage payés. Le montant est un devis (sans imprévus ajoutés).
 */
export function maxWorksAtBid(h: CeilingHypotheses, price: number): number {
  const withoutWorks = computeCeilingPlan({ ...h, works: { ...h.works, key: "devis", amount: 0 } });
  if (!withoutWorks.available) return 0;
  const evaluation = evaluateBid(h, withoutWorks, price);
  const months = withoutWorks.carryMonths + Math.max(0, h.works.months || WORKS_MONTHS.devis);
  const monthlyCarry =
    Math.max(0, h.carrying.monthlyCharges) +
    Math.max(0, h.carrying.annualPropertyTax) / 12 +
    Math.max(0, h.carrying.monthlyInsurance);
  const extraCarry = (months - withoutWorks.carryMonths) * monthlyCarry;
  const rate =
    (clamp(h.carrying.financingRatePct, 0, CEILING_LIMITS.financingRatePct.max) / 100) *
    (months / 12);
  const extraFinancing =
    (price + evaluation.fees.acquisitionFeesTotal) * rate - evaluation.financing;
  const room = evaluation.headroom - extraCarry - extraFinancing;
  return Math.max(0, Math.floor(room / (1 + rate) / 100) * 100);
}

export type CashStep = { when: string; label: string; amount: number | null; detail: string };

/** Les sommes à sortir, dans l'ordre où elles sont dues, pour une enchère donnée. */
export function buildCashPlan(h: CeilingHypotheses, plan: CeilingPlan, price: number): CashStep[] {
  const evaluation = evaluateBid(h, plan, price);
  const rule = consignationRuleOf(h);
  const consignation = consignationAmount(h, rule);
  const cash = labelsOf(h).cash;
  const fees = evaluation.fees;
  const duties = Math.round(fees.registrationDuties + fees.csi + fees.vatOnPrice);
  const steps: CashStep[] = [];
  if (cash.consignation) {
    const source = h.feesSource.consignation;
    const rate = positive(h.consignationRatePct);
    steps.push({
      when: cash.consignation.when,
      label: cash.consignation.label,
      amount: consignation,
      detail:
        consignation == null
          ? cash.consignation.unknownDetail
          : source === "document" && rate && cash.consignation.rateDetail
            ? cash.consignation.rateDetail(formatPercent(rate, 1))
            : source === "saisie"
              ? cash.consignation.enteredDetail
              : source === "document"
                ? cash.consignation.documentDetail
                : h.consignationPublishedEur && cash.consignation.publishedDetail
                  ? cash.consignation.publishedDetail(formatPrice(h.consignationPublishedEur))
                  : cash.consignation.detail,
    });
  }
  if (cash.offers) {
    steps.push({ ...cash.offers, amount: null });
  }
  if (cash.lawyer) {
    steps.push({
      when: cash.lawyer.when,
      label: cash.lawyer.label,
      amount: Math.round(fees.lawyerFees),
      detail: cash.lawyer.detail,
    });
  }
  // Au tribunal la surenchère est de droit ; chez le notaire, seulement quand l'annonce la prévoit.
  if (cash.overbid && (h.regime?.kind !== "notarial" || h.overbidAllowed === true)) {
    steps.push({
      when: cash.overbid.when,
      label: cash.overbid.label,
      amount: null,
      detail: cash.overbid.detail,
    });
  }
  if (cash.preliminary) {
    steps.push({
      when: cash.preliminary.when,
      label: cash.preliminary.label,
      amount: Math.round(fees.fpt),
      detail:
        h.feesSource.fpt === "document"
          ? cash.preliminary.documentDetail
          : h.feesSource.fpt === "saisie"
            ? cash.preliminary.enteredDetail
            : cash.preliminary.detail,
    });
  }
  if (cash.precontract) {
    steps.push({ ...cash.precontract, amount: null });
  }
  steps.push({
    when: cash.balance.when,
    label: cash.balance.label,
    amount: Math.round(
      Math.max(0, price - (consignation ?? 0)) +
        duties +
        fees.emolumentsTTC +
        fees.organizationFees +
        fees.negotiationFees +
        fees.advertisingFees,
    ),
    detail: cash.balance.detail,
  });
  if (plan.releaseCost > 0) {
    steps.push({
      when: "Ensuite",
      label: "Libération du bien",
      amount: plan.releaseCost,
      detail: `Libération du bien et frais annexes (délai et coût à confirmer), sur environ ${h.occupation.releaseMonths} mois.`,
    });
  }
  if (plan.worksTotal > 0) {
    steps.push({
      when: "Ensuite",
      label: "Travaux et imprévus",
      amount: plan.worksTotal,
      detail: "À engager une fois le bien libre et les clés remises.",
    });
  }
  return steps;
}

/** Une échéance de trésorerie : la somme de ce qui est dû à ce moment-là. */
export type CashDeadline = { when: string; amount: number };

/**
 * Les sommes de `buildCashPlan` regroupées par échéance, dans l'ordre où elles sont dues, et leur
 * total. Les étapes sans montant (délai de surenchère) n'y figurent pas.
 */
export function summarizeCashPlan(steps: readonly CashStep[]): {
  deadlines: CashDeadline[];
  total: number;
} {
  const deadlines: CashDeadline[] = [];
  for (const step of steps) {
    if (step.amount == null || step.amount <= 0) continue;
    const deadline = deadlines.find((entry) => entry.when === step.when);
    if (deadline) deadline.amount += step.amount;
    else deadlines.push({ when: step.when, amount: step.amount });
  }
  return { deadlines, total: deadlines.reduce((sum, entry) => sum + entry.amount, 0) };
}

/**
 * Consignation à prévoir : le montant lu dans l'annonce, sinon la règle du régime (par défaut celle
 * du tribunal) appliquée à la mise à prix, avec le taux lu dans l'annonce quand il y en a un. Une
 * règle `null` : le régime n'exige pas de consignation, 0 quand l'annonce n'en indique pas. `null` :
 * montant inconnu (source `absente`, ou pas de mise à prix), rien n'est inventé.
 */
export function consignationAmount(
  h: Pick<CeilingHypotheses, "consignation" | "startingPrice"> &
    Partial<Pick<CeilingHypotheses, "consignationRatePct" | "feesSource">>,
  rule: ConsignationRule | null = TRIBUNAL_CONSIGNATION_RULE,
): number | null {
  const found = positive(h.consignation);
  if (found) return Math.round(found);
  if (!rule) return 0;
  if (h.feesSource?.consignation === "absente") return null;
  return ruleGuarantee(rule, h.startingPrice, positive(h.consignationRatePct))?.amountEur ?? null;
}

export type WorksCeiling = {
  key: CeilingWorksKey;
  label: string;
  works: number;
  plan: CeilingPlan;
};

/** Le plafond pour chaque niveau de travaux, toutes autres hypothèses égales. */
export function ceilingsByWorks(h: CeilingHypotheses): WorksCeiling[] {
  const surface = positive(h.surface) ?? 0;
  const options: Array<{ key: CeilingWorksKey; label: string; amount: number }> = [
    { key: "aucun", label: "Sans travaux", amount: 0 },
    ...WORKS_SCENARIOS.map((scenario) => ({
      key: scenario.key as CeilingWorksKey,
      label: scenario.label,
      amount: Math.round(surface * scenario.pricePerM2),
    })),
  ];
  if (h.works.key === "devis") {
    options.push({ key: "devis", label: "Votre montant", amount: Math.round(h.works.amount) });
  }
  return options.map((option) => {
    const plan = computeCeilingPlan({
      ...h,
      works: {
        key: option.key,
        amount: option.amount,
        contingencyPct: h.works.contingencyPct,
        months: option.key === h.works.key ? h.works.months : WORKS_MONTHS[option.key],
      },
    });
    return { key: option.key, label: option.label, works: option.amount, plan };
  });
}

type CeilingConfidence = {
  score: number;
  label: "Solide" | "À consolider" | "Indicatif";
  gaps: string[];
};

export function ceilingConfidence(h: CeilingHypotheses): CeilingConfidence {
  const gaps: string[] = [];
  let score = 0;
  const fewSales = h.value.source !== "saisie" && (h.value.sampleSize ?? 99) < 8;
  const reliability = fewSales ? "fragile" : h.value.reliability;
  const valuePoints = { forte: 40, correcte: 30, fragile: 15, saisie: 25 }[reliability];
  score += h.value.source === "absente" ? 0 : valuePoints;
  // Sans valeur, rien ne dit que des ventes comparables ont été cherchées.
  if (h.value.source === "absente") gaps.push("valeur du bien");
  else if (reliability === "fragile") gaps.push("peu de ventes comparables autour du bien");
  const notarial = h.regime?.kind === "notarial";
  if (h.value.surfaceEstimated) {
    score += 8;
    gaps.push(
      notarial
        ? "surface estimée, à confirmer dans le descriptif et les diagnostics"
        : "surface estimée, à confirmer dans le procès-verbal descriptif",
    );
  } else score += 20;
  if (h.occupation.case === "inconnu") {
    score += 5;
    gaps.push("occupation non confirmée");
  } else score += 20;
  // Lus dans l'annonce ou saisis par l'utilisateur : le montant n'est plus une valeur par défaut.
  // Au tribunal, ce sont les frais préalables ; chez le notaire, les frais que l'annonce ne chiffre
  // pas (honoraires de négociation), la garantie ne changeant pas le coût.
  const estimatedCosts = estimatedFeeItems(h).filter((item) => item.key !== "consignation");
  const feesKnown = notarial ? estimatedCosts.length === 0 : h.feesSource.fpt !== "defaut";
  if (feesKnown) score += 20;
  else {
    score += 8;
    gaps.push(
      notarial
        ? `${estimatedCosts.map((item) => item.label.toLowerCase()).join(", ")} à confirmer dans les conditions de la vente`
        : "frais préalables à lire dans le cahier des conditions de vente",
    );
  }
  if (notarial && estimatedFeeItems(h).some((item) => item.key === "consignation")) {
    gaps.push("garantie à lire dans les conditions de la vente");
  }
  const rounded = Math.min(100, Math.round(score));
  const label = rounded >= 75 ? "Solide" : rounded >= 50 ? "À consolider" : "Indicatif";
  return {
    score: rounded,
    // Un frais par défaut ne peut pas donner une fiabilité « Solide » : le chiffre n'est pas lu.
    label: label === "Solide" && !feesKnown ? "À consolider" : label,
    gaps,
  };
}

/** Un poste de frais dont le montant n'est pas lu mais estimé : à confirmer avant de s'y fier. */
export type EstimatedFee = {
  key: "fpt" | "consignation" | "negotiation" | "advertising";
  label: string;
  /** Le montant retenu ; `null` : inconnu (rien n'est compté, à confirmer). */
  amount: number | null;
};

/** Sous ce montant, un poste estimé n'est pas assez important pour être signalé. */
const IMPORTANT_ESTIMATED_FEE_EUR = 1_000;

/** Mention affichée près du plafond (fiche, rapport PDF) tant que la taxe foncière n'est pas renseignée. */
export const PROPERTY_TAX_NOT_COUNTED = "Taxe foncière non comptée";

/**
 * La taxe foncière n'est pas renseignée : elle n'est pas comptée dans le portage et le plafond est
 * plus élevé qu'avec elle. Des hypothèses enregistrées avant cette source (champ absent) sont lues
 * comme renseignées.
 */
export function propertyTaxMissing(h: CeilingHypotheses): boolean {
  return h.carrying.annualPropertyTaxSource === "absente";
}

/**
 * Les postes importants dont le montant vient d'une valeur par défaut (source `defaut`) : frais
 * préalables au tribunal ; garantie, honoraires de négociation et frais de publicité chez le notaire.
 * Un poste saisi par l'utilisateur (`saisie`) ou lu dans l'annonce (`document`) n'y figure plus.
 * Alimente la pastille du planificateur et la réserve du rapport (`estimatedItemsLabel`).
 */
export function estimatedFeeItems(h: CeilingHypotheses): EstimatedFee[] {
  const labels = labelsOf(h);
  const items: EstimatedFee[] = [];
  const add = (item: EstimatedFee) => {
    if (item.amount == null || item.amount >= IMPORTANT_ESTIMATED_FEE_EUR) items.push(item);
  };
  if (labels.planner.preliminaryLabel && h.feesSource.fpt === "defaut") {
    add({ key: "fpt", label: labels.planner.preliminaryLabel, amount: h.fees.fpt });
  }
  if (labels.cash.consignation && h.feesSource.consignation === "defaut") {
    add({
      key: "consignation",
      label: labels.cash.consignation.label,
      amount: consignationAmount(h, consignationRuleOf(h)),
    });
  }
  if (labels.planner.negotiationLabel && h.feesSource.negotiation === "defaut") {
    const rate = h.fees.negotiationFeeRate ?? 0;
    const start = positive(h.startingPrice);
    add({
      key: "negotiation",
      label: labels.planner.negotiationLabel,
      amount: rate > 0 && start ? Math.round(rate * start) : null,
    });
  }
  if (labels.planner.advertisingLabel && h.feesSource.advertising === "defaut") {
    add({
      key: "advertising",
      label: labels.planner.advertisingLabel,
      amount: h.fees.advertisingFees ?? 0,
    });
  }
  return items;
}

/** Ce qui introduit ces postes : la garantie, rendue à qui n'emporte pas la vente, n'est pas un frais. */
export function estimatedItemsLabel(items: readonly { key?: unknown }[]): string {
  return items.some(({ key }) => key === "consignation")
    ? "Montants estimés, à confirmer"
    : "Frais estimés, à confirmer";
}

/**
 * Ce que 1 000 € de frais de plus font perdre au plafond (« +1 000 € de frais = −X € d'enchère
 * plafond »), en euros arrondis à 50 € ; `null` quand le plafond ne se calcule pas ou ne tient plus.
 * Le plafond étant arrondi à 500 €, l'écart est mesuré sur 10 000 € de frais puis ramené à 1 000 €
 * (1 000 € seuls tomberaient sur 0, 500 ou 1 000 € selon l'arrondi).
 */
export function feeSensitivity(h: CeilingHypotheses, plan: CeilingPlan): number | null {
  if (!plan.available || !plan.reachable) return null;
  const extra = 10_000;
  const heavier = computeCeilingPlan({ ...h, fees: { ...h.fees, fpt: h.fees.fpt + extra } });
  if (!heavier.available || !heavier.reachable) return null;
  const perThousand = ((plan.maxBid - heavier.maxBid) / extra) * 1_000;
  return Math.max(0, Math.round(perThousand / 50) * 50);
}

function solveMaxBid(budget: number, totalAt: (price: number) => number): number {
  if (budget <= 0 || totalAt(0) >= budget) return 0;
  let low = 0;
  let high = budget;
  for (let index = 0; index < 48; index += 1) {
    const mid = (low + high) / 2;
    if (totalAt(mid) <= budget) low = mid;
    else high = mid;
  }
  return Math.max(0, Math.floor(low / BID_STEP) * BID_STEP);
}

function unavailablePlan(reason: string, h: CeilingHypotheses): CeilingPlan {
  return {
    available: false,
    reason,
    maxBid: 0,
    reachable: false,
    binding: "valeur",
    rentMissing: h.project === "louer" && positive(h.rent.monthly) == null,
    valueAfterWorks: 0,
    marginPct: marginPctFor(h),
    dataMarginPct: 0,
    marginAmount: 0,
    rentedDiscount: 0,
    sellingCosts: 0,
    valueBudget: 0,
    yieldBudget: null,
    budget: 0,
    worksTotal: 0,
    worksContingency: 0,
    releaseCost: 0,
    carryMonths: 0,
    carryingFixed: 0,
    financingAtMaxBid: 0,
    feesAtMaxBid: computeAcquisitionCosts({ price: 0, ...h.fees, works: 0 }),
    steps: [],
    startingPriceGap: null,
  };
}

function positive(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}
