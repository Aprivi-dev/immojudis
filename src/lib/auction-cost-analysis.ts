import type { AcquisitionCostResult } from "@/lib/profitability";
import { excerpt, flattenKeyValues, type FlattenedValue } from "@/lib/analysis-text";
import { ruleGuarantee, type RuleGuarantee } from "@/lib/fee-regime-definitions";
import { TRIBUNAL_CONSIGNATION_RULE } from "@/lib/tribunal-consignation";
import { formatPercent, formatPrice } from "@/lib/format";
import { asRecordOrNull } from "@/lib/guards";
import { getSaleProcedure, type SaleProcedurePresentation } from "@/lib/sale-procedure";
import { GUARANTEE_GAP_CHECK, GUARANTEE_GAP_TO_CHECK } from "@/lib/guarantee-check";
import { consignationMention, saleProcedureIsConfirmed } from "@/lib/sale-procedure-labels";
import type { AuctionSale } from "@/lib/types";
import { cleanText, type TextCandidate } from "@/lib/clean-text";
import { dedupeNormalizedStrings as dedupeStrings } from "@/lib/analysis-text";
import { collectSaleTextCandidates, type SaleTextCandidate } from "@/lib/sale-text-candidates";
import { readableSourceField, shownSourceName } from "@/lib/source-field-text";

/**
 * La garantie pour enchérir lue dans les sources (`findConsignation`) : `sale`, lue pour cette vente ;
 * `published`, indiquée dans l'annonce. Enregistrée telle quelle dans les rapports : `origin` manque
 * à ceux enregistrés avant ce champ, que `reportGuarantee` relit comme un `Record`.
 */
type ReadGuarantee = {
  amountEur: number;
  label: string;
  source: string;
  origin: "sale" | "published";
};

/**
 * La garantie que la fiche, le rapport et le plafond affichent (`saleGuarantee`) : lue, ou
 * `calculated`, la règle appliquée à la mise à prix (`rateRead` : le taux est celui de l'annonce ;
 * `overriddenEur` : le montant publié que la règle légale écarte, absent quand il vaut le minimum et
 * qu'un texte de l'annonce énonce la règle en pourcentage ; `publishedEur` : le même montant, absent
 * quand il vaut le minimum ; seul ce champ fait écrire « écart » aux autres lecteurs : tête de
 * fiche, étapes, panneau, plafond, rapport).
 */
export type SaleGuarantee =
  | ReadGuarantee
  | (RuleGuarantee & {
      origin: "calculated";
      rateRead: boolean;
      overriddenEur?: number;
      publishedEur?: number;
    });

export type AuctionCostAnalysis = {
  available: boolean;
  status: "costed_with_consignation" | "costed" | "source_signals" | "missing";
  confidence: "high" | "medium" | "low";
  confidenceLabel: string;
  startingPriceEur: number | null;
  estimatedFeesEur: number | null;
  estimatedFeesPct: number | null;
  totalCostAtStartingPriceEur: number | null;
  totalCostAtSimulatedPriceEur: number | null;
  emolumentsTtcEur: number | null;
  registrationDutiesEur: number | null;
  forfaitFraisPoursuiteEur: number | null;
  consignation: ReadGuarantee | null;
  paymentTerms: string[];
  sourceFeeSignals: string[];
  summary: string;
  nextActions: string[];
  limitations: string[];
};

const COST_KEY =
  /frais|consignation|caution|garantie|cheque|chèque|sequestre|séquestre|paiement|surenchere|surenchère|emolument|émolument|taxe|droit/i;
const PAYMENT_KEY = /paiement|payer|delai|délai|surenchere|surenchère|consignation/i;
const COST_CONTEXT =
  /frais|consignation|caution|garantie|ch[eè]que|s[ée]questre|paiement|surench[eè]re|[ée]molument|taxe|droits?\s+(?:d[’']enregistrement|de\s+mutation)/i;

export function buildAuctionCostAnalysis({
  sale,
  acquisition,
}: {
  sale: AuctionSale;
  /** `null` : frais inconnus pour ce type de vente, aucun montant simulé. */
  acquisition: AcquisitionCostResult | null;
}): AuctionCostAnalysis {
  const startingPriceEur =
    positiveNumber(sale.starting_price_eur) ?? positiveNumber(acquisition?.price);
  const priced = startingPriceEur ? acquisition : null;
  const estimatedFeesEur = priced ? Math.round(priced.acquisitionFeesTotal) : null;
  const totalCostAtSimulatedPriceEur =
    acquisition && positiveNumber(acquisition.price) ? Math.round(acquisition.totalCost) : null;
  const totalCostAtStartingPriceEur =
    acquisition?.price === startingPriceEur ? totalCostAtSimulatedPriceEur : null;
  const consignation = findConsignation(sale);
  const guarantee = saleGuarantee(sale);
  const paymentTerms = collectPaymentTerms(sale);
  const sourceFeeSignals = collectSourceFeeSignals(sale);
  // Un montant publié que la règle légale écarte n'est pas une garantie confirmée.
  const state = auctionCostState({
    estimatedFeesEur,
    consignation: guarantee?.origin === "calculated" ? null : consignation,
    sourceFeeSignals,
    paymentTerms,
  });

  return {
    ...state,
    startingPriceEur,
    estimatedFeesEur,
    estimatedFeesPct: roundOne(acquisition?.acquisitionFeesPct),
    totalCostAtStartingPriceEur,
    totalCostAtSimulatedPriceEur,
    emolumentsTtcEur: priced ? Math.round(priced.emolumentsTTC) : null,
    registrationDutiesEur: priced ? Math.round(priced.registrationDuties) : null,
    forfaitFraisPoursuiteEur: priced ? Math.round(priced.fpt) : null,
    consignation,
    paymentTerms,
    sourceFeeSignals,
    summary: summary({
      estimatedFeesEur,
      totalCostAtSimulatedPriceEur,
      guarantee,
    }),
    nextActions: nextActions({ consignation, paymentTerms, sourceFeeSignals }),
    limitations: limitations(state.status),
  };
}

type CostFacts = {
  estimatedFeesEur: number | null;
  /** La garantie lue ; `null` : aucune. */
  consignation: object | null;
  sourceFeeSignals: unknown[];
  paymentTerms: unknown[];
};

/** Ce que l'analyse des frais dit d'elle-même, d'après ce qu'elle connaît. */
export function auctionCostState(
  facts: CostFacts,
): Pick<AuctionCostAnalysis, "available" | "status" | "confidence" | "confidenceLabel"> {
  const status = resolveStatus(facts);
  return {
    available: status !== "missing",
    status,
    confidence: resolveConfidence(status),
    confidenceLabel: confidenceLabel(status),
  };
}

function resolveStatus({
  estimatedFeesEur,
  consignation,
  sourceFeeSignals,
  paymentTerms,
}: CostFacts): AuctionCostAnalysis["status"] {
  if (estimatedFeesEur != null && consignation) return "costed_with_consignation";
  if (estimatedFeesEur != null) return "costed";
  if (consignation || sourceFeeSignals.length || paymentTerms.length) return "source_signals";
  return "missing";
}

function resolveConfidence(
  status: AuctionCostAnalysis["status"],
): AuctionCostAnalysis["confidence"] {
  if (status === "costed_with_consignation") return "high";
  if (status === "costed") return "medium";
  return "low";
}

function confidenceLabel(status: AuctionCostAnalysis["status"]): string {
  if (status === "costed_with_consignation") {
    return "Simulation frais + garantie source";
  }
  if (status === "costed") return "Simulation des frais";
  if (status === "source_signals") return "Signaux de frais à chiffrer";
  return "Frais non qualifiés";
}

function summary({
  estimatedFeesEur,
  totalCostAtSimulatedPriceEur,
  guarantee,
}: {
  estimatedFeesEur: number | null;
  totalCostAtSimulatedPriceEur: number | null;
  guarantee: SaleGuarantee | null;
}): string {
  const parts: string[] = [];
  if (estimatedFeesEur != null) parts.push(`frais simulés ${formatMoney(estimatedFeesEur)}`);
  if (totalCostAtSimulatedPriceEur != null) {
    parts.push(`coût complet au prix simulé ${formatMoney(totalCostAtSimulatedPriceEur)}`);
  }
  if (guarantee?.origin !== "calculated") {
    if (guarantee) parts.push(`garantie repérée ${formatMoney(guarantee.amountEur)}`);
  } else if (guarantee.publishedEur != null) {
    parts.push(
      `garantie calculée ${formatMoney(guarantee.amountEur)} (l’annonce indique ${formatMoney(guarantee.publishedEur)} : ${GUARANTEE_GAP_CHECK})`,
    );
  }
  return parts.length ? `${parts.join(" · ")}.` : NO_COST_SUMMARY;
}

const NO_COST_SUMMARY = "Frais et garantie à confirmer.";

/** Le résumé enregistré, sans ses montants simulés ; la garantie reste. */
export function summaryWithoutSimulatedFees(saved: string): string {
  return (
    saved.replace(/^(?:(?:frais simulés|coût complet au prix simulé) [^·]*(?: · |\.?$))+/, "") ||
    NO_COST_SUMMARY
  );
}

function nextActions({
  consignation,
  paymentTerms,
  sourceFeeSignals,
}: {
  consignation: ReadGuarantee | null;
  paymentTerms: string[];
  sourceFeeSignals: string[];
}): string[] {
  const actions = [
    "Relire le cahier des conditions pour confirmer frais taxés, frais préalables et frais particuliers.",
  ];
  if (consignation) {
    actions.push("Vérifier le montant, le bénéficiaire et la forme exacte de la garantie.");
  } else {
    actions.push("Identifier le montant de la garantie exigée avant l'audience.");
  }
  if (paymentTerms.length) {
    actions.push("Reporter les délais de paiement et de surenchère dans le dossier de suivi.");
  } else {
    actions.push(
      "Faire confirmer délai de paiement, délai de surenchère et modalités de règlement.",
    );
  }
  if (sourceFeeSignals.length) {
    actions.push(
      "Ajouter les frais spécifiques trouvés dans les sources à la simulation de plafond.",
    );
  }
  return actions.slice(0, 4);
}

function limitations(status: AuctionCostAnalysis["status"]): string[] {
  const items = [
    "La simulation de frais ne remplace pas le décompte exact du cahier des conditions ou de votre avocat.",
    "Les frais particuliers, frais taxés, travaux et impayés éventuels peuvent modifier le coût complet.",
  ];
  if (status !== "costed_with_consignation") {
    items.unshift(
      "Le montant de la garantie ou certains frais source ne sont pas encore confirmés.",
    );
  }
  return items;
}

/**
 * La garantie pour enchérir d'une vente, seule règle de la fiche, du rapport et du plafond : le
 * montant lu pour la vente, sinon celui que l'annonce publie, sinon le montant calculé sur la mise à
 * prix ; `null` quand rien n'est connu. Seule la règle légale (tribunal) écarte un montant publié
 * (`ruleOverPublished`), pas un taux lu dans l'annonce.
 */
export function saleGuarantee(sale: AuctionSale): SaleGuarantee | null {
  const { read, ruleStated } = readGuarantee(sale);
  const calculated = calculatedGuarantee(sale);
  const overridden =
    read?.origin === "published" && !calculated?.rateRead
      ? ruleOverPublished(read.amountEur, calculated, ruleStated)
      : null;
  return overridden ?? read ?? calculated;
}

/**
 * Au tribunal, un montant publié inférieur à la règle légale ne la remplace pas : `null` quand le
 * montant publié s'affiche ; sinon la règle et le montant écarté (`overriddenEur`), à vérifier
 * (`publishedEur`) sauf quand l'annonce ne publie que le minimum de la règle : elle la rappelle,
 * sans écart. Ce minimum n'est pas un montant écarté quand un texte de l'annonce énonce la règle en
 * pourcentage (`ruleStated`).
 */
export function ruleOverPublished<R extends RuleGuarantee>(
  publishedEur: number,
  rule: R | null,
  ruleStated = false,
): (R & { overriddenEur?: number; publishedEur?: number }) | null {
  if (!rule || publishedEur >= rule.amountEur) return null;
  if (publishedEur !== rule.minimumEur) {
    return { ...rule, overriddenEur: publishedEur, publishedEur };
  }
  return ruleStated ? rule : { ...rule, overriddenEur: publishedEur };
}

/** D'où vient le montant, écrit à côté de lui en tête de fiche et dans les étapes. */
export function guaranteeOrigin(guarantee: SaleGuarantee): string {
  if (guarantee.origin !== "calculated") {
    return guarantee.origin === "sale"
      ? "montant indiqué pour cette vente"
      : "montant indiqué dans l’annonce";
  }
  const published =
    guarantee.publishedEur != null
      ? ` ; l’annonce indique ${formatPrice(guarantee.publishedEur)}`
      : "";
  return `${guaranteeRuleText(guarantee.ratePct, guarantee.minimumEur)}${published}`;
}

/** Le montant publié que la règle légale écarte, seul écart à signaler ; `null` sans écart. */
export function guaranteeGapEur(guarantee: SaleGuarantee | null): number | null {
  return guarantee?.origin === "calculated" ? (guarantee.publishedEur ?? null) : null;
}

/**
 * Le montant publié que la règle légale écarte, minimum de la règle compris ; `null` sinon. Les
 * Caractéristiques, qui recopient ce montant tel que l'annonce le publie, le signalent sous lui.
 */
export function guaranteeOverriddenEur(guarantee: SaleGuarantee | null): number | null {
  return guarantee?.origin === "calculated" ? (guarantee.overriddenEur ?? null) : null;
}

/** Ce qu'il reste à faire du montant dans le cahier, à la suite de `guaranteeOrigin`. */
export function guaranteeCheck(guarantee: SaleGuarantee): string {
  return guaranteeGapEur(guarantee) != null ? GUARANTEE_GAP_TO_CHECK : "à confirmer";
}

/** La règle de la garantie en mots : « 10 % de la mise à prix, 3 000 € minimum ». */
function guaranteeRuleText(ratePct: number, minimumEur?: number | null): string {
  return `${formatPercent(ratePct, 1)} de la mise à prix${
    minimumEur ? `, ${formatPrice(minimumEur)} minimum` : ""
  }`;
}

/**
 * Le montant de la garantie, avec son taux et son minimum seulement quand il est calculé avec eux :
 * jamais un taux de repli à côté d'un montant lu ou publié. Sans montant, la règle de la procédure.
 */
export function guaranteeLabel(
  procedure: Pick<SaleProcedurePresentation, "guaranteeRatePct" | "guaranteeMinimumEur">,
  guarantee: SaleGuarantee | null,
): string {
  if (guarantee) {
    const suffix =
      guarantee.origin === "calculated"
        ? ` · ${guaranteeRuleText(guarantee.ratePct, guarantee.minimumEur)}`
        : "";
    return `${formatPrice(guarantee.amountEur)}${suffix}`;
  }
  const rate = procedure.guaranteeRatePct;
  return rate != null
    ? guaranteeRuleText(rate, procedure.guaranteeMinimumEur)
    : "Montant à confirmer";
}

/**
 * Garantie calculée sur la mise à prix : au tribunal, la règle légale pour une vente confirmée ;
 * ailleurs, le taux que l'annonce indique. Sans mise à prix, aucun montant.
 */
function calculatedGuarantee(
  sale: AuctionSale,
): Extract<SaleGuarantee, { origin: "calculated" }> | null {
  const procedure = getSaleProcedure(sale);
  const tribunal = procedure.venueType === "tribunal";
  const rule = tribunal
    ? saleProcedureIsConfirmed(procedure)
      ? ruleGuarantee(TRIBUNAL_CONSIGNATION_RULE, sale.starting_price_eur)
      : null
    : ruleGuarantee(null, sale.starting_price_eur, guaranteeReadForSale(procedure)?.rate_pct);
  return rule && { ...rule, origin: "calculated", rateRead: !tribunal };
}

/**
 * La garantie de la procédure lue pour cette vente (statut `case_verified`), ou `null`. Pour un
 * tribunal, le pipeline écrit aussi le minimum légal calculé sur la mise à prix (statut
 * `regulatory_verified`) : il n'est pas lu.
 */
function guaranteeReadForSale(procedure: SaleProcedurePresentation) {
  const guarantee = procedure.procedure?.rules.guarantee;
  return guarantee?.status === "case_verified" ? guarantee : null;
}

/**
 * Garantie exigée pour enchérir, lue pour la vente ou publiée par l'annonce. On lit d'abord les
 * faits typés (montant vérifié dans la procédure de la vente, puis `deposit_eur` lu par le pipeline
 * dans les conditions de la vente), puis le texte, les blocs et les caractéristiques de la source :
 * ceux-ci ne donnent un montant que s'il est sans ambiguïté.
 *
 * Les identifiants gardent le nom historique « consignation » (certains sont enregistrés dans les
 * rapports) ; le texte affiché dit « garantie ».
 */
export function findConsignation(sale: AuctionSale): ReadGuarantee | null {
  return readGuarantee(sale).read;
}

/** Les textes publiés de la garantie : mentions des caractéristiques et description de l'annonce. */
type PublishedGuaranteeTexts = {
  published: ReturnType<typeof characteristicsGuarantee>;
  descriptions: TextCandidate[];
};

/**
 * La garantie lue (`findConsignation`), et `ruleStated` : un texte publié (mention de la garantie ou
 * description) donne un pourcentage (« 10 % de la mise à prix, minimum 3 000 € »). Il énonce la
 * règle sans donner le montant : le seul montant qu'il cite, que l'extracteur a pu écrire dans
 * `deposit_eur`, est le minimum.
 */
function readGuarantee(sale: AuctionSale): { read: ReadGuarantee | null; ruleStated: boolean } {
  const texts: PublishedGuaranteeTexts = {
    published: characteristicsGuarantee(sale),
    descriptions: collectSaleTextCandidates(sale, { descriptions: "one" }),
  };
  const ruleStated =
    texts.published.texts.some((text) => /\d\s*%/.test(text)) ||
    texts.descriptions.some(({ text }) => /(?:consignation|garantie)[^.;]{0,40}\d\s*%/i.test(text));
  return {
    read: structuredConsignation(sale) ?? consignationFromSourceText(sale, texts, ruleStated),
    ruleStated,
  };
}

/**
 * Source d'un montant lu pour la vente : un rapport enregistré avant le champ `origin` ne le
 * reconnaît qu'à elle (`reportGuarantee`).
 */
export const SALE_GUARANTEE_SOURCE = "Procédure de vente vérifiée";

function structuredConsignation(sale: AuctionSale): ReadGuarantee | null {
  const procedure = getSaleProcedure(sale);
  const amount = positiveNumber(guaranteeReadForSale(procedure)?.amount_eur);
  if (amount != null) {
    return guaranteeFound(Math.round(amount), SALE_GUARANTEE_SOURCE, "sale");
  }
  const deposit = positiveNumber(saleConditions(sale)?.deposit_eur);
  if (deposit != null) {
    return guaranteeFound(
      Math.round(deposit),
      procedure.venueType === "notary" ? "Annonce notariale" : "Annonce de la vente",
    );
  }
  return null;
}

function guaranteeFound(
  amountEur: number,
  source: string,
  origin: ReadGuarantee["origin"] = "published",
): ReadGuarantee {
  return { amountEur, label: "Garantie", source, origin };
}

/**
 * `sale_conditions` lues par le pipeline dans l'annonce notariale. Trois emplacements :
 *  - `sale.sale_conditions` : la projection de la base servie au compte Analyse et au compte qui a
 *    débloqué la vente (`app_private.public_sale_conditions`, liste blanche de champs) : c'est ce
 *    qui donne à un compte qui a débloqué la vente la même consignation qu'au compte Analyse ;
 *  - `raw_payload.source_property_features.sale_conditions` : forme certaine (écrite par le
 *    pipeline), mais `raw_payload` n'est pas exposé au navigateur ni à la vue des ventes débloquées :
 *    cette branche ne sert aujourd'hui que côté serveur ;
 *  - `source_blocks.listing_completeness.source_property_features.sale_conditions` : forme projetée
 *    lue par `property-characteristics.ts`, où chaque fait est un `claim` (`{ state, value }`). Aucune
 *    migration ni code du dépôt n'écrit ce fait : la forme n'est pas vérifiée, on accepte donc le
 *    dictionnaire direct ou un `claim` observé dont la valeur est ce dictionnaire.
 */
function saleConditions(sale: AuctionSale): Record<string, unknown> | null {
  const fromView = asRecordOrNull(sale.sale_conditions);
  if (fromView) return fromView;
  const fromPayload = asRecordOrNull(
    asRecordOrNull(asRecordOrNull(sale.raw_payload)?.source_property_features)?.sale_conditions,
  );
  if (fromPayload) return fromPayload;
  const projected = asRecordOrNull(
    asRecordOrNull(
      asRecordOrNull(sale.source_blocks?.listing_completeness)?.source_property_features,
    )?.sale_conditions,
  );
  if (!projected) return null;
  if (projected.state === undefined) return projected;
  return projected.state === "observed" ? asRecordOrNull(projected.value) : null;
}

function consignationFromSourceText(
  sale: AuctionSale,
  { published, descriptions }: PublishedGuaranteeTexts,
  ruleStated: boolean,
): ReadGuarantee | null {
  const amounts = new Map<number, ReadGuarantee>();
  const add = (amount: number | null, source: string) => {
    if (amount != null) amounts.set(amount, guaranteeFound(amount, source));
  };
  const sources = dedicatedFeeSources(sale);
  for (const item of sources) {
    const key = item.path.split(".").at(-1) ?? "";
    if (/^(?:montant_)?(?:consignation|caution|garantie)(?:_eur|_amount)?$/i.test(key)) {
      add(moneyValue(item.value), item.source);
    }
  }
  // Un texte publié qui énonce la règle (`ruleStated`) ne donne pas le montant des caractéristiques.
  if (!ruleStated) {
    for (const value of [published.depositEur, ...published.texts]) {
      add(moneyValue(value), CHARACTERISTICS_SOURCE);
    }
  }
  const texts = [
    ...sources.map((item) => ({ text: cleanText(item.value), source: item.source })),
    ...published.texts.map((text) => ({ text, source: CHARACTERISTICS_SOURCE })),
    ...descriptions,
  ];
  for (const { text, source } of texts) {
    if (!text) continue;
    // Do not take the first number in a paragraph mentioning a deposit. In
    // particular, a starting price, a percentage or a lease deposit is not a deposit amount.
    const pattern =
      /\b(?:consignation|caution|garantie)(?:\s+(?:de|d['’]un|d['’]une|est|fixée|fixe|à|bancaire|irrévocable|montant)){0,6}\s*[:=]?\s*([0-9][0-9\s.,]*?)\s*(?:EUR\b|€|euros?\b)/gi;
    for (const match of text.matchAll(pattern)) {
      if (!leaseDeposit(text, match.index)) add(moneyValue(match[1]), source);
    }
  }
  return amounts.size === 1 ? [...amounts.values()][0] : null;
}

/**
 * Le « dépôt de garantie » d'un bail (bien loué) n'est pas la garantie pour enchérir : vrai quand la
 * mention trouvée à `index` suit « dépôt de » dans une phrase qui parle de bail, de loyer ou de
 * locataire.
 */
function leaseDeposit(text: string, index: number): boolean {
  const before = text.slice(0, index);
  if (!/d[ée]p[ôo]t\s+de\s+$/i.test(before)) return false;
  const start = Math.max(
    before.lastIndexOf(". "),
    before.lastIndexOf("; "),
    before.lastIndexOf("\n"),
  );
  const end = text.slice(index).search(/[.;](?:\s|$)|\n/);
  const sentence = text.slice(start + 1, end < 0 ? undefined : index + end);
  return /\b(?:bail|baux|loyers?|locataires?)\b/i.test(sentence);
}

const CHARACTERISTICS_SOURCE = "Caractéristiques de l’annonce";

/**
 * La garantie que publient les caractéristiques de l'annonce (`caracteristiques_bien`, affichées par
 * `property-characteristics.ts`) : le prix `deposit_eur` (Licitor, Vench, Avoventes, Info-Enchères),
 * et le texte des mentions que `consignationMention` reconnaît comme la garantie (tuile Licitor de
 * clé `deposit`, notes « Consignation » de Vench et Avoventes). Le prix `deposit_eur`, extrait du
 * même texte, ne compte pas quand une mention « Consignation » vise la consignation du prix.
 */
function characteristicsGuarantee(sale: AuctionSale): { depositEur: unknown; texts: string[] } {
  const block = asRecordOrNull(sale.source_blocks?.caracteristiques_bien);
  const procedure = asRecordOrNull(block?.procedure);
  const mentions = [block?.items, procedure?.notes].flatMap((value) =>
    (Array.isArray(value) ? value : []).flatMap((entry) => {
      const record = asRecordOrNull(entry);
      return record ? [{ ...record, value: cleanText(record.value) }] : [];
    }),
  );
  const kinds = mentions.map(consignationMention);
  return {
    depositEur: kinds.includes("price") ? null : asRecordOrNull(procedure?.prices)?.deposit_eur,
    texts: mentions.flatMap((mention, index) =>
      kinds[index] === "guarantee" && mention.value ? [mention.value] : [],
    ),
  };
}

function collectPaymentTerms(sale: AuctionSale): string[] {
  const signals = [
    ...dedicatedFeeSources(sale)
      .filter(
        (item) => PAYMENT_KEY.test(item.path) || PAYMENT_KEY.test(cleanText(item.value) ?? ""),
      )
      .map((item) => fieldSignal(item, PAYMENT_KEY)),
    ...collectTextCandidates(sale)
      .filter((candidate) => PAYMENT_KEY.test(candidate.text))
      .map((candidate) => textSignal(candidate, PAYMENT_KEY)),
  ];
  return readableSignals(signals, 6);
}

function collectSourceFeeSignals(sale: AuctionSale): string[] {
  const signals = [
    ...dedicatedFeeSources(sale)
      .filter((item) => COST_KEY.test(item.path) || COST_CONTEXT.test(cleanText(item.value) ?? ""))
      .map((item) => fieldSignal(item, COST_CONTEXT)),
    ...collectTextCandidates(sale)
      .filter((candidate) => COST_CONTEXT.test(candidate.text))
      .map((candidate) => textSignal(candidate, COST_CONTEXT)),
  ];
  return readableSignals(signals, 8);
}

/**
 * Les signaux à afficher. Un signal dont la valeur ne se lit pas (`null`) n'est pas recopié ; s'il n'y a
 * que ceux-là, une phrase le dit : le statut, les actions et les points à vérifier comptent toujours
 * la mention.
 */
function readableSignals(signals: Array<string | null>, limit: number): string[] {
  const readable = dedupeStrings(signals.filter((signal) => signal !== null)).slice(0, limit);
  return signals.length && !readable.length
    ? ["Mention de frais ou de paiement à lire dans l’annonce."]
    : readable;
}

function dedicatedFeeSources(sale: AuctionSale) {
  return flattenSaleSources(sale).filter(
    ({ path }) =>
      !/(?:^|\.)(?:page_text|description|titre|titre_detail|related|similar|autres_annonces)(?:$|\.|\[)/i.test(
        path,
      ) &&
      (COST_KEY.test(path) || /conditions|payment_terms/i.test(path)),
  );
}

function flattenSaleSources(sale: AuctionSale): Array<FlattenedValue & { source: string }> {
  return [
    ...flattenKeyValues(sale.source_blocks ?? {}).map((item) => ({
      ...item,
      source: "Données source",
    })),
    ...Object.entries(sale.source_blocks_by_source ?? {}).flatMap(([sourceName, blocks]) =>
      flattenKeyValues(blocks).map((item) => ({
        ...item,
        source: `Données source ${sourceName}`,
      })),
    ),
  ];
}

function collectTextCandidates(sale: AuctionSale): SaleTextCandidate[] {
  // Sans blocs source : `dedicatedFeeSources` les lit à part, champ par champ.
  return collectSaleTextCandidates(sale, {
    descriptions: "one",
    documents: sale.documents_rich,
    risks: sale.risks,
    riskOptions: { excerptsOnly: true },
  });
}

function moneyValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.round(value);
  const text = cleanText(value);
  if (!text) return null;
  const match = text.match(/^(?:EUR|€)?\s*([0-9][0-9\s.,]*)(?:\s*(?:EUR|€|euros?))?$/i);
  if (!match) return null;
  const compact = match[1].replace(/\s/g, "");
  const normalized = compact.includes(",")
    ? compact.replace(/\./g, "").replace(",", ".")
    : /^\d{1,3}(?:\.\d{3})+$/.test(compact)
      ? compact.replace(/\./g, "")
      : compact;
  const number = Number.parseFloat(normalized);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
}

function positiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function roundOne(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}

function fieldSignal(item: FlattenedValue & { source: string }, pattern: RegExp): string | null {
  const shown = readableSourceField(item, (text) => clauseAround(text, pattern));
  return shown && `${shownSourceName(item.source)} · ${shown}`;
}

function textSignal(candidate: SaleTextCandidate, pattern: RegExp): string {
  const text = candidate.displayText ?? candidate.text;
  return `${shownSourceName(candidate.source)} · ${clauseAround(text, pattern)}`;
}

/** La partie du texte où se lit le frais, même quand le texte commence par un long titre. */
function clauseAround(text: string, pattern: RegExp): string {
  const index = pattern.exec(text)?.index ?? 0;
  if (index <= 45) return excerpt(text);
  const boundary = text.indexOf(" ", index - 45);
  return `… ${excerpt(text.slice(boundary >= 0 && boundary < index ? boundary + 1 : index - 45))}`;
}

function formatMoney(value: number): string {
  return `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(value)} €`;
}
