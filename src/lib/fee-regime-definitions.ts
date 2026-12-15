// Régime de frais : tout ce qui change d'un type de vente à l'autre dans le calcul de l'enchère
// plafond (barème d'émoluments, frais par défaut, consignation, vocabulaire). À ne pas confondre
// avec les profils prudent / équilibré / offensif (`CeilingProfile`), qui sont des choix de
// l'utilisateur et non des règles de la vente.
//
// Module pur, sans import de `sale-procedure` : le moteur (`bid-ceiling-engine`) et le simulateur de
// frais l'importent sans alourdir leur lot. Le lien avec une vente donnée (`feeRegimeForSale`) et
// l'interrupteur par régime sont dans `fee-regime.ts`; le vocabulaire seul, sans les barèmes, dans
// `fee-regime-labels.ts`.
import {
  DEFAULT_PRELIMINARY_FEES,
  DEFAULTS,
  EMOLUMENT_SCALE_DATE,
  EMOLUMENT_SCALE_REFERENCE,
  TRIBUNAL_EMOLUMENT_BRACKETS,
  type EmolumentBracket,
} from "@/lib/profitability";
import { TRIBUNAL_FEE_REGIME_TERMS, type FeeRegimeTerms } from "@/lib/fee-regime-labels";
import type { FeeRegimeKey } from "@/lib/fee-regime-open";

/** Une ligne du calendrier de trésorerie : quand, quoi, et l'explication. */
type CashStepText = { when: string; label: string; detail: string };

/**
 * Les textes qui dépendent du régime. Ils servent de repli tant qu'un régime ne les redéfinit pas :
 * le régime tribunal reprend mot pour mot les textes écrits jusqu'ici dans le moteur et dans le
 * planificateur.
 */
export type FeeRegimeLabels = FeeRegimeTerms & {
  /** Le prix de départ de la vente, sans article : « mise à prix », « première offre possible ». */
  referencePriceTerm: string;
  /** Le verbe de ce que le montant permet : « enchérir » (enchères) ou « faire une offre allant » (offres). */
  bidVerb: string;
  /** Une vente par offres : ni enchère ni adjudication dans aucun titre ni aucune étape. */
  byOffers: boolean;
  /** Dernière étape du calcul. */
  ceilingStepLabel: string;
  ceilingStepDetail: string;
  /** Étape « frais de la vente » ; `amount` est l'enchère plafond déjà mise en forme (« 120 000 € »). */
  feesStepLabel: string;
  feesStepDetail: (amount: string) => string;
  /** Début de l'explication de la libération d'un bien occupé. */
  releaseOccupiedIntro: string;
  /** Ce que la marge de sécurité justifie, pour un projet « habiter » (suite de « 10 % sous la valeur : »). */
  marginWhy: string;
  planner: {
    title: string;
    intro: string;
    /** Étiquette du montant dans l'encadré du résultat. */
    resultEyebrow: string;
    checklistTitle: string;
    ceilingBeforeSaleAdvice: string;
    /** Intitulé du prix dans le simulateur « Si vous l’emportez à… ». */
    priceLabel: string;
    emolumentsLabel: string;
    /** `null` : pas d'avocat dans ce régime (vente notariale). */
    lawyerLabel: string | null;
    /** `null` : pas de frais préalables taxés dans ce régime. */
    preliminaryLabel: string | null;
    organizationLabel?: string;
    negotiationLabel?: string;
    advertisingLabel?: string;
    simulatorTitle: string;
    simulatorInputLabel: string;
    /** Introduction du calendrier de trésorerie ; `amount` est le prix simulé (« 120 000 € »). */
    cashIntro: (amount: string) => string;
    /** Action principale de la synthèse : « Préparer mon enchère ». */
    prepareLabel: string;
    /** Ce que le calcul ne couvre pas (« Hors débours et formalités du notaire. »), vente notariale. */
    scopeNote?: string;
    /** Mention obligatoire d'une vente par offres : le vendeur peut ne pas retenir la meilleure. */
    reserveNotice?: string;
    /** Mise en garde de bas de planificateur, quand elle diffère de celle du tribunal. */
    footnote?: string;
  };
  /**
   * Le calendrier de trésorerie, dans l'ordre où `buildCashPlan` l'écrit : une entrée absente n'est
   * pas écrite (pas de consignation, d'avocat ou de surenchère dans une vente interactive).
   */
  cash: {
    /**
     * `detail` : règle du régime ; `documentDetail` : montant lu dans l'annonce ; `enteredDetail` :
     * montant saisi ; `unknownDetail` : montant inconnu (rien n'est compté) ; `rateDetail` : taux lu
     * dans l'annonce (« 10 % »), défini par les régimes dont l'annonce peut publier un taux.
     */
    consignation?: CashStepText & {
      documentDetail: string;
      enteredDetail: string;
      unknownDetail: string;
      rateDetail?: (rate: string) => string;
    };
    lawyer?: CashStepText;
    /** Écrite seulement quand la surenchère est prévue (toujours au tribunal). */
    overbid?: CashStepText;
    /** `detail` : montant par défaut ; `documentDetail` : lu dans les pièces ; `enteredDetail` : saisi. */
    preliminary?: CashStepText & { documentDetail: string; enteredDetail: string };
    /** Vente interactive : la période d'offres, puis l'avant-contrat avec l'acheteur retenu. */
    offers?: CashStepText;
    precontract?: CashStepText;
    balance: CashStepText;
  };
};

/** Textes du régime tribunal : ceux qui étaient écrits dans le moteur et dans le planificateur. */
const TRIBUNAL_FEE_REGIME_LABELS: FeeRegimeLabels = {
  ...TRIBUNAL_FEE_REGIME_TERMS,
  referencePriceTerm: "mise à prix",
  bidVerb: "enchérir",
  byOffers: false,
  ceilingStepLabel: "Enchère plafond",
  ceilingStepDetail:
    "Arrondie aux 500 € inférieurs. Au-delà, l’opération ne respecte plus vos objectifs.",
  feesStepLabel: "Frais de la vente",
  feesStepDetail: (amount) =>
    `Droits d’enregistrement, émoluments de l’avocat poursuivant, frais préalables et honoraires de votre avocat, calculés pour une enchère de ${amount}.`,
  releaseOccupiedIntro:
    "Bien occupé : le jugement d’adjudication vaut titre d’expulsion, mais la procédure prend du temps.",
  marginWhy:
    "l’écart qui justifie d’acheter aux enchères plutôt qu’en agence, et qui absorbe une estimation trop optimiste",
  planner: {
    title: "Votre enchère plafond",
    intro:
      "Le montant à ne pas dépasser à l’audience, une fois comptés la valeur du bien, votre marge, les travaux, la libération, le portage et tous les frais de la vente.",
    resultEyebrow: "Enchère plafond (simulation)",
    checklistTitle: "À vérifier avant l’audience",
    ceilingBeforeSaleAdvice:
      "Fixez votre plafond avant l’audience et donnez-le à votre avocat : les enchères vont vite.",
    priceLabel: "Prix d’adjudication",
    emolumentsLabel: "Émoluments de l’avocat poursuivant",
    lawyerLabel: "Honoraires de votre avocat",
    preliminaryLabel: "Frais préalables",
    simulatorTitle: "Si vous l’emportez à…",
    simulatorInputLabel: "Montant de l’enchère simulée",
    cashIntro: (amount) =>
      `Pour une adjudication à ${amount}, dans l’ordre où les sommes sont dues.`,
    prepareLabel: "Préparer mon enchère",
  },
  cash: {
    consignation: {
      when: "Avant l’audience",
      label: "Garantie pour enchérir",
      documentDetail:
        "Montant indiqué dans l’annonce, à remettre à votre avocat (chèque de banque ou caution bancaire irrévocable) : à confirmer dans le cahier des conditions de vente. Restituée si vous ne l’emportez pas.",
      enteredDetail:
        "Montant que vous avez saisi : à confirmer dans le cahier des conditions de vente.",
      detail:
        "10 % de la mise à prix, 3 000 € minimum, par chèque de banque ou caution bancaire irrévocable : à confirmer dans le cahier des conditions de vente. Restituée si vous ne l’emportez pas.",
      unknownDetail:
        "Montant à confirmer dans le cahier des conditions de vente, à remettre à votre avocat (chèque de banque ou caution bancaire irrévocable). Restituée si vous ne l’emportez pas.",
    },
    lawyer: {
      when: "Avant l’audience",
      label: "Honoraires de votre avocat",
      detail:
        "Seul un avocat du barreau du tribunal peut enchérir pour vous. Honoraires libres, à convenir avec lui.",
    },
    overbid: {
      when: "10 jours après",
      label: "Fin du délai de surenchère",
      detail:
        "Pendant 10 jours, n’importe qui peut surenchérir d’au moins 10 %. Votre adjudication n’est définitive qu’ensuite.",
    },
    preliminary: {
      when: "Dans le mois",
      label: "Frais préalables",
      documentDetail:
        "Frais de la procédure de saisie, indiqués dans les pièces, payés en plus du prix.",
      enteredDetail:
        "Frais de la procédure de saisie, montant que vous avez saisi, payés en plus du prix.",
      detail:
        "Frais de la procédure de saisie, payés en plus du prix. Leur montant exact est à lire dans le cahier des conditions de vente.",
    },
    balance: {
      when: "Sous 2 mois",
      label: "Solde du prix et droits",
      detail:
        "Prix moins la garantie, droits d’enregistrement et émoluments. Passé 2 mois, le prix porte intérêt au taux légal, majoré de 5 points deux mois plus tard.",
    },
  },
};

/** Garantie à déposer pour enchérir : part de la mise à prix, avec un minimum. */
export type ConsignationRule = {
  rate: number;
  minimum: number;
  /** Texte de loi, pour les mentions et les tests. */
  reference: string;
  /**
   * Vrai quand la règle n'est pas un texte de loi mais une valeur par défaut (vente notariale :
   * 20 % de la mise à prix, montant à lire dans les conditions de la vente) : sans montant lu dans
   * l'annonce, la garantie est signalée comme estimée.
   */
  estimated?: boolean;
};

type EmolumentScale = {
  reference: string;
  /** Date de relevé du barème (jj/mm/aaaa). */
  date: string;
  brackets: readonly EmolumentBracket[];
};

export type FeeRegime = {
  key: FeeRegimeKey;
  /**
   * Cadre de la vente : « judicial » (vente au tribunal : avocat, frais préalables taxés,
   * surenchère de 10 jours) ou « notarial » (vente chez le notaire : ni avocat, ni frais préalables).
   */
  kind: "judicial" | "notarial";
  /**
   * À changer avec toute règle ou tout montant du régime (barème, frais par défaut, consignation),
   * pas avec une reformulation des textes : elle ne rend pas obsolètes les évaluations existantes.
   */
  version: string;
  emolumentScale: EmolumentScale;
  /** Frais préalables retenus quand l'annonce ne les chiffre pas (0 : ce régime n'en a pas). */
  defaultPreliminaryFees: number;
  /** Honoraires de l'avocat enchérisseur retenus par défaut (TTC, hors émoluments tarifés). */
  defaultLawyerFees: number;
  /** `null` : le régime n'exige aucune consignation. */
  consignation: ConsignationRule | null;
  /** Frais d'organisation et de publicité, part HT du prix (vente à la bougie) ; 0 sinon. */
  organizationFeeRate: number;
  /** Honoraires de négociation et frais de publicité de l'acquéreur lus dans l'annonce (vente interactive). */
  buyerFeesFromListing: boolean;
  labels: FeeRegimeLabels;
};

/** Consignation exigée pour enchérir (art. R322-41 CPCE) : 10 % de la mise à prix, 3 000 € minimum. */
export const TRIBUNAL_CONSIGNATION_RULE: ConsignationRule = {
  rate: 0.1,
  minimum: 3_000,
  reference: "art. R322-41 CPCE",
};

export const TRIBUNAL_FEE_REGIME: FeeRegime = {
  key: "tribunal",
  kind: "judicial",
  // .2 : les frais préalables sortent de la base des droits de mutation (BOFiP § 50).
  version: "2026-10-26.2",
  emolumentScale: {
    reference: EMOLUMENT_SCALE_REFERENCE,
    date: EMOLUMENT_SCALE_DATE,
    brackets: TRIBUNAL_EMOLUMENT_BRACKETS,
  },
  defaultPreliminaryFees: DEFAULT_PRELIMINARY_FEES,
  defaultLawyerFees: DEFAULTS.lawyerFees,
  consignation: TRIBUNAL_CONSIGNATION_RULE,
  organizationFeeRate: 0,
  buyerFeesFromListing: false,
  labels: TRIBUNAL_FEE_REGIME_LABELS,
};

/**
 * Le régime du tribunal seul. La table complète des régimes définis (`FEE_REGIMES`) est dans
 * `fee-regime.ts` : le moteur, le planificateur et le simulateur de frais lisent le régime porté par
 * leurs hypothèses (`labelsOf`) et n'embarquent pas les textes des régimes notariaux.
 */
export const TRIBUNAL_ONLY_FEE_REGIMES: Readonly<Partial<Record<FeeRegimeKey, FeeRegime>>> = {
  tribunal: TRIBUNAL_FEE_REGIME,
};

/** Textes du régime d'une hypothèse ; sans régime, ceux du tribunal (comportement d'origine). */
export function labelsOf(source: { regime?: FeeRegime | null }): FeeRegimeLabels {
  return (source.regime ?? TRIBUNAL_FEE_REGIME).labels;
}

/** La règle de garantie appliquée (taux en % de la mise à prix, minimum) et le montant qu'elle donne. */
export type RuleGuarantee = { ratePct: number; minimumEur: number; amountEur: number };

/**
 * La garantie que donne une règle pour une mise à prix : sa part de la mise à prix, au moins son
 * minimum. Un taux lu dans l'annonce (`readRatePct`, retenu de 0 exclu à 100 %) remplace la règle,
 * sans minimum : le minimum de 3 000 € est celui du tribunal. `null` sans règle ni taux, ou sans mise
 * à prix connue (aucun montant n'est inventé). Seul calcul de la garantie : le plafond
 * (`consignationAmount`), la fiche (`saleGuarantee`) et le dossier de financement.
 */
export function ruleGuarantee(
  rule: Pick<ConsignationRule, "rate" | "minimum"> | null,
  startingPrice: number | null | undefined,
  readRatePct?: number | null,
): RuleGuarantee | null {
  const readRate = readRatePct && readRatePct > 0 && readRatePct <= 100 ? readRatePct : null;
  const effective = readRate ? { rate: readRate / 100, minimum: 0 } : rule;
  if (
    !effective ||
    startingPrice == null ||
    !Number.isFinite(startingPrice) ||
    startingPrice <= 0
  ) {
    return null;
  }
  return {
    ratePct: readRate ?? effective.rate * 100,
    minimumEur: effective.minimum,
    amountEur: Math.max(effective.minimum, Math.round(startingPrice * effective.rate)),
  };
}

/**
 * Au tribunal, le montant que publie l'annonce ne remplace la règle légale que s'il l'atteint : en
 * dessous, c'est la règle qui s'affiche, avec le montant publié en note (`publishedEur` : écart à
 * vérifier dans le cahier des conditions de vente), sauf s'il n'est que le minimum de la règle
 * (3 000 €) : l'annonce rappelle alors la règle (« 10 %, minimum 3 000 € »), sans écart. `undefined`
 * quand le montant publié s'affiche. Seule règle de la fiche (`saleGuarantee`) et du rapport
 * (`reportGuarantee`).
 */
export function publishedBelowRule(
  publishedEur: number,
  rule: RuleGuarantee | null,
): { publishedEur?: number } | undefined {
  if (!rule || publishedEur >= rule.amountEur) return undefined;
  return publishedEur === rule.minimumEur ? {} : { publishedEur };
}

/** Règle de consignation du régime d'une hypothèse ; sans régime, celle du tribunal. */
export function consignationRuleOf(source: { regime?: FeeRegime | null }): ConsignationRule | null {
  return source.regime ? source.regime.consignation : TRIBUNAL_CONSIGNATION_RULE;
}
