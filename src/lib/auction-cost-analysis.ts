import type { AcquisitionCostResult } from "@/lib/profitability";
import { excerpt, flattenKeyValues } from "@/lib/analysis-text";
import {
  publishedBelowRule,
  ruleGuarantee,
  TRIBUNAL_CONSIGNATION_RULE,
} from "@/lib/fee-regime-definitions";
import { formatPrice } from "@/lib/format";
import { asRecordOrNull } from "@/lib/guards";
import { getSaleProcedure, type SaleGuarantee, type SaleProcedure } from "@/lib/sale-procedure";
import {
  consignationMention,
  guaranteeRuleText,
  saleProcedureIsConfirmed,
} from "@/lib/sale-procedure-labels";
import type { AuctionSale } from "@/lib/types";
import { cleanText, type TextCandidate } from "@/lib/clean-text";
import { dedupeNormalizedStrings as dedupeStrings } from "@/lib/analysis-text";
import { collectSaleTextCandidates } from "@/lib/sale-text-candidates";

export type AuctionCostSourceAmount = {
  amountEur: number;
  label: string;
  source: string;
  /**
   * `sale` : montant lu pour cette vente (procédure vérifiée) ; `published` : montant indiqué dans
   * l'annonce. Absent des rapports enregistrés avant ce champ.
   */
  origin?: "sale" | "published";
};

/** Le montant lu pour la vente ou publié par l'annonce (`findConsignation`). */
type ReadGuarantee = Extract<SaleGuarantee, { origin: "sale" | "published" }>;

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
  consignation: AuctionCostSourceAmount | null;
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
  acquisition: AcquisitionCostResult;
}): AuctionCostAnalysis {
  const startingPriceEur =
    positiveNumber(sale.starting_price_eur) ?? positiveNumber(acquisition.price);
  const estimatedFeesEur = startingPriceEur ? Math.round(acquisition.acquisitionFeesTotal) : null;
  const totalCostAtSimulatedPriceEur = positiveNumber(acquisition.price)
    ? Math.round(acquisition.totalCost)
    : null;
  const totalCostAtStartingPriceEur =
    acquisition.price === startingPriceEur ? totalCostAtSimulatedPriceEur : null;
  const consignation = findConsignation(sale);
  const guarantee = saleGuarantee(sale);
  const paymentTerms = collectPaymentTerms(sale);
  const sourceFeeSignals = collectSourceFeeSignals(sale);
  // Un montant publié que la règle légale écarte (`saleGuarantee`) n'est pas une garantie confirmée.
  const status = resolveStatus({
    estimatedFeesEur,
    consignation: guarantee?.origin === "calculated" ? null : consignation,
    sourceFeeSignals,
    paymentTerms,
  });
  const confidence = resolveConfidence(status);

  return {
    available: status !== "missing",
    status,
    confidence,
    confidenceLabel: confidenceLabel(status),
    startingPriceEur,
    estimatedFeesEur,
    estimatedFeesPct: roundOne(acquisition.acquisitionFeesPct),
    totalCostAtStartingPriceEur,
    totalCostAtSimulatedPriceEur,
    emolumentsTtcEur: startingPriceEur ? Math.round(acquisition.emolumentsTTC) : null,
    registrationDutiesEur: startingPriceEur ? Math.round(acquisition.registrationDuties) : null,
    forfaitFraisPoursuiteEur: startingPriceEur ? Math.round(acquisition.fpt) : null,
    consignation,
    paymentTerms,
    sourceFeeSignals,
    summary: summary({
      estimatedFeesEur,
      totalCostAtSimulatedPriceEur,
      guarantee,
    }),
    nextActions: nextActions({ consignation, paymentTerms, sourceFeeSignals }),
    limitations: limitations(status),
  };
}

function resolveStatus({
  estimatedFeesEur,
  consignation,
  sourceFeeSignals,
  paymentTerms,
}: {
  estimatedFeesEur: number | null;
  consignation: AuctionCostSourceAmount | null;
  sourceFeeSignals: string[];
  paymentTerms: string[];
}): AuctionCostAnalysis["status"] {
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

/**
 * La synthèse suit la garantie de la fiche (`saleGuarantee`) : le montant repéré dans les sources,
 * sauf s'il est inférieur à la règle légale du tribunal (montant calculé, écart en note).
 */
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
      `garantie calculée ${formatMoney(guarantee.amountEur)} (l’annonce indique ${formatMoney(guarantee.publishedEur)} : écart à vérifier dans le cahier)`,
    );
  }
  return parts.length ? `${parts.join(" · ")}.` : "Frais et garantie à confirmer.";
}

function nextActions({
  consignation,
  paymentTerms,
  sourceFeeSignals,
}: {
  consignation: AuctionCostSourceAmount | null;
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
 * La garantie pour enchérir à afficher pour une vente, seule règle de la fiche, du rapport et du
 * plafond : le montant lu pour la vente, sinon celui que l'annonce publie (`findConsignation`), sinon
 * le montant calculé sur la mise à prix (`calculatedGuarantee`) ; `null` quand rien n'est connu. Au
 * tribunal, un montant publié inférieur à la règle légale ne la remplace pas (`publishedBelowRule`) :
 * le montant calculé s'affiche, avec le montant publié écarté (`publishedEur`) pour la note, sauf
 * quand l'annonce ne publie que le minimum de la règle.
 */
export function saleGuarantee(sale: AuctionSale): SaleGuarantee | null {
  const read = findConsignation(sale);
  const calculated = calculatedGuarantee(sale);
  const below =
    read?.origin === "published" && !calculated?.rateRead
      ? publishedBelowRule(read.amountEur, calculated)
      : undefined;
  return below ? { ...calculated!, ...below } : (read ?? calculated);
}

/**
 * D'où vient le montant de la garantie (`saleGuarantee`), écrit à côté de lui en tête de fiche et
 * dans les étapes : « montant indiqué dans l’annonce », « 10 % de la mise à prix, 3 000 € minimum »,
 * suivi du montant publié écarté (« ; l’annonce indique 3 000 € »).
 */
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

/**
 * Garantie calculée sur la mise à prix : au tribunal, la règle légale (10 %, 3 000 € minimum) pour
 * une vente confirmée ; ailleurs, le taux que l'annonce indique (`case_verified`). Sans mise à prix,
 * aucun montant.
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
    : ruleGuarantee(
        null,
        sale.starting_price_eur,
        guaranteeRateReadFromSale(procedure.procedure?.rules.guarantee),
      );
  if (!rule) return null;
  return {
    ...rule,
    label: "Garantie",
    source: tribunal
      ? `Règle légale (${TRIBUNAL_CONSIGNATION_RULE.reference})`
      : "Taux indiqué dans l’annonce",
    origin: "calculated",
    rateRead: !tribunal,
  };
}

type ProcedureGuarantee = SaleProcedure["rules"]["guarantee"] | undefined;

/**
 * Le montant de la garantie lu pour cette vente (statut `case_verified`, nombre fini et positif), ou
 * `null`. Pour un tribunal, le pipeline écrit aussi le minimum légal calculé sur la mise à prix
 * (statut `regulatory_verified`) : ce montant n'est pas lu.
 */
export function guaranteeAmountReadFromSale(guarantee: ProcedureGuarantee): number | null {
  return guarantee?.status === "case_verified" ? positiveNumber(guarantee.amount_eur) : null;
}

/** Le taux de la garantie lu pour cette vente (en % de la mise à prix), mêmes règles. */
export function guaranteeRateReadFromSale(guarantee: ProcedureGuarantee): number | null {
  return guarantee?.status === "case_verified" ? positiveNumber(guarantee.rate_pct) : null;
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
  return structuredConsignation(sale) ?? consignationFromSourceText(sale);
}

/**
 * Source d'un montant lu pour la vente : un rapport enregistré avant le champ `origin` ne le
 * reconnaît qu'à elle (`reportGuarantee`).
 */
export const SALE_GUARANTEE_SOURCE = "Procédure de vente vérifiée";

function structuredConsignation(sale: AuctionSale): ReadGuarantee | null {
  const procedure = getSaleProcedure(sale);
  const amount = guaranteeAmountReadFromSale(procedure.procedure?.rules.guarantee);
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

function consignationFromSourceText(sale: AuctionSale): ReadGuarantee | null {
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
  const published = characteristicsGuarantee(sale);
  const descriptions = collectSaleTextCandidates(sale, { descriptions: "one" });
  // Un texte publié qui donne un pourcentage (« 10 % de la mise à prix, minimum 3 000 € »), mention
  // de la garantie ou description, ne donne pas le montant : le seul montant qu'il cite, que
  // l'extracteur a pu écrire dans `deposit_eur`, est le minimum.
  if (
    !published.texts.some((text) => /\d\s*%/.test(text)) &&
    !descriptions.some(({ text }) => /(?:consignation|garantie)[^.;]{0,40}\d\s*%/i.test(text))
  ) {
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
  const terms = [
    ...dedicatedFeeSources(sale)
      .filter(
        (item) => PAYMENT_KEY.test(item.path) || PAYMENT_KEY.test(cleanText(item.value) ?? ""),
      )
      .map((item) => formatSignal(item.value, item.source, PAYMENT_KEY)),
    ...collectTextCandidates(sale)
      .filter((candidate) => PAYMENT_KEY.test(candidate.text))
      .map((candidate) => formatSignal(candidate.text, candidate.source, PAYMENT_KEY)),
  ];
  return dedupeStrings(terms).slice(0, 6);
}

function collectSourceFeeSignals(sale: AuctionSale): string[] {
  const signals = [
    ...dedicatedFeeSources(sale)
      .filter((item) => COST_KEY.test(item.path) || COST_CONTEXT.test(cleanText(item.value) ?? ""))
      .map((item) => formatSignal(item.value, item.source)),
    ...collectTextCandidates(sale)
      .filter((candidate) => COST_CONTEXT.test(candidate.text))
      .map((candidate) => formatSignal(candidate.text, candidate.source)),
  ];
  return dedupeStrings(signals).slice(0, 8);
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

function flattenSaleSources(
  sale: AuctionSale,
): Array<{ path: string; value: unknown; source: string }> {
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

function collectTextCandidates(sale: AuctionSale): TextCandidate[] {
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

function formatSignal(value: unknown, source: string, pattern = COST_CONTEXT): string {
  const text = cleanText(value) ?? "Signal frais";
  const match = pattern.exec(text);
  // Keep the cost clause visible even when the source starts with a long heading.
  const start = Math.max(0, (match?.index ?? 0) - 45);
  const boundary = start ? text.indexOf(" ", start) : 0;
  const offset = boundary >= 0 && boundary < (match?.index ?? 0) ? boundary + 1 : start;
  return `${source} · ${offset ? "… " : ""}${excerpt(text.slice(offset))}`;
}

function formatMoney(value: number): string {
  return `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(value)} €`;
}
