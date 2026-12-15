// Textes et règles d'affichage d'une procédure déjà lue par `getSaleProcedure`. Aucun schéma ici : un
// composant du navigateur qui reçoit la procédure déjà validée par le serveur (fiche publique) les
// importe sans charger zod (budget de JavaScript client, voir `check-build-budgets.mjs`).
import { formatPercent, formatPrice } from "@/lib/format";
import type { SaleGuarantee, SaleProcedurePresentation } from "@/lib/sale-procedure";
import type { SaleLegalFramework, SaleVenueType, SaleVerificationStatus } from "@/lib/types";

export function saleVenueLabel(venueType: SaleVenueType): string {
  return {
    tribunal: "Vente au tribunal",
    notary: "Vente notariale",
    state: "Vente domaniale",
    online: "Organisateur à confirmer",
    unknown: "Type de vente à confirmer",
  }[venueType];
}

export function saleVerificationLabel(status: SaleVerificationStatus): string {
  return {
    verified: "Vérifié",
    cross_checked: "Recoupé",
    pending: "En cours de vérification",
    conflict: "Contrôle requis",
  }[status];
}

/** Ce que signifie chaque niveau de vérification : une phrase différente par badge. */
export function saleVerificationExplanation(status: SaleVerificationStatus): string {
  return {
    verified:
      "Vérifié : le type de vente et l’organisateur sont mentionnés explicitement par une source de la vente.",
    cross_checked:
      "Recoupé : l’annonce ou la pièce de la vente l’indique, et une seconde référence officielle le confirme.",
    pending:
      "En cours de vérification : l’information est partielle, par exemple un tribunal déduit seulement de l’adresse. Les règles à suivre restent à confirmer.",
    conflict:
      "Contrôle requis : des indices incompatibles ont été relevés. Vérifiez auprès du tribunal ou de l’organisateur avant toute démarche.",
  }[status];
}

export function saleProcedureIsConfirmed(
  procedure: Pick<SaleProcedurePresentation, "verificationStatus">,
): boolean {
  return (
    procedure.verificationStatus === "verified" || procedure.verificationStatus === "cross_checked"
  );
}

/**
 * Où se consulte le cahier des conditions de vente d'une saisie immobilière (art. R. 322-11 CPCE). Seule copie :
 * guide des ventes judiciaires, section « Pièces et vérifications » de la fiche publique, section « Pièces du
 * dossier » de la fiche des comptes.
 */
export const SEIZURE_CAHIER_CONSULTATION_PLACE =
  "au greffe du juge de l’exécution du tribunal judiciaire ou au cabinet de l’avocat du créancier poursuivant";

/**
 * Ligne « Cahier des conditions de vente » des fiches (relecture juridique-rgpd du 14/11/2026) : saisie
 * immobilière confirmée, autre vente au tribunal confirmée, type de vente non confirmé. Nulle pour une vente
 * confirmée hors tribunal (notaire, État : le cahier des charges est demandé à l'organisateur).
 */
export function cahierConsultationLine(
  procedure: Pick<SaleProcedurePresentation, "venueType" | "legalFramework" | "verificationStatus">,
): string | null {
  if (!saleProcedureIsConfirmed(procedure))
    return "Le lieu de consultation figure dans l’avis de vente.";
  if (procedure.venueType !== "tribunal") return null;
  return procedure.legalFramework === "judicial_seizure"
    ? `Consultable ${SEIZURE_CAHIER_CONSULTATION_PLACE}`
    : "Consultable au greffe du tribunal judiciaire ou auprès de l’avocat poursuivant ; l’avis de vente indique où.";
}

export function stateSaleMethodLabel(
  procedure: Pick<SaleProcedurePresentation, "stateSaleMethod">,
): string {
  return {
    adjudication: "Adjudication",
    appel_offres: "Appel d’offres",
    cession_amiable: "Cession amiable",
    unknown: "Mode de cession à confirmer",
  }[procedure.stateSaleMethod];
}

export function saleLegalFrameworkLabel(framework: SaleLegalFramework): string {
  return {
    judicial_seizure: "Saisie immobilière",
    judicial_partition: "Licitation ou partage judiciaire",
    insolvency: "Liquidation ou procédure collective",
    voluntary_notarial: "Vente notariale volontaire",
    state_sale: "Vente domaniale",
    unknown: "Cadre juridique à confirmer",
  }[framework];
}

export function participationModeLabel(
  value: SaleProcedurePresentation["participationMode"],
): string {
  return {
    in_person: "Sur place",
    online: "En ligne",
    hybrid: "Sur place et en ligne",
    unknown: "À confirmer",
  }[value];
}

export function lawyerRequirementLabel(
  procedure: Pick<SaleProcedurePresentation, "lawyerRequired">,
): string {
  if (procedure.lawyerRequired === true) return "Avocat obligatoire pour enchérir";
  if (procedure.lawyerRequired === false) return "Avocat non obligatoire en principe";
  return "Représentation à confirmer";
}

/** Au tribunal, la somme remise à l’avocat avant d’enchérir est une garantie, pas une consignation. */
export function guaranteeFactLabel(venueType: SaleVenueType): string {
  return {
    tribunal: "Garantie pour enchérir",
    notary: "Consignation",
    state: "Dépôt ou garantie",
    online: "Consignation",
    unknown: "Consignation",
  }[venueType];
}

/**
 * Une mention des caractéristiques de l'annonce (`caracteristiques_bien`) est-elle la garantie pour
 * enchérir ? `"guarantee"` : la tuile Licitor de clé `deposit` ou une mention « Consignation » (prix
 * `deposit_eur`, notes Vench et Avoventes) ; `"price"` : une mention « Consignation » dont la valeur
 * vise la consignation du prix, versée après la vente (« du prix… ») ; `null` : toute autre mention
 * (« Consignation du prix »…). Seule règle des Caractéristiques et de la garantie publiée
 * (`auction-cost-analysis.ts`).
 */
export function consignationMention(mention: { key?: unknown; label?: unknown; value?: unknown }) {
  if (mention.key !== "deposit" && !/^\s*consignation\s*$/i.test(String(mention.label)))
    return null;
  return /^\s*du\s+prix\b/i.test(String(mention.value)) ? "price" : "guarantee";
}

/** La règle de la garantie en mots : « 10 % de la mise à prix, 3 000 € minimum ». */
export function guaranteeRuleText(ratePct: number, minimumEur?: number | null): string {
  return `${formatPercent(ratePct, 1)} de la mise à prix${
    minimumEur ? `, ${formatPrice(minimumEur)} minimum` : ""
  }`;
}

/**
 * Le montant de la garantie (`saleGuarantee`), avec son taux et son minimum seulement quand il est
 * calculé avec eux : jamais un taux de repli à côté d'un montant lu ou publié. Sans montant, la
 * règle de la procédure.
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

/** Délai de paiement de la saisie immobilière : deux mois après l'adjudication définitive. */
const SEIZURE_PAYMENT_DAYS = 60;

/** Le délai de paiement en mots : « 2 mois » pour celui de la saisie immobilière, sinon « N jours ». */
export function paymentDeadlineDelay(days: number): string {
  return days === SEIZURE_PAYMENT_DAYS ? "2 mois" : `${days} jours`;
}

export function paymentDeadlineLabel(days: number | null): string {
  if (days == null) return "À confirmer dans les conditions de vente";
  return days === SEIZURE_PAYMENT_DAYS
    ? `${paymentDeadlineDelay(days)} après l’adjudication définitive`
    : `${paymentDeadlineDelay(days)} après l’adjudication`;
}

export function overbidLabel(procedure: SaleProcedurePresentation): string {
  if (procedure.overbidAllowed === false) return "Non prévue";
  if (procedure.overbidAllowed !== true) return "À confirmer dans les conditions de vente";
  const parts = [
    procedure.overbidMinimumIncreasePct != null
      ? `+${formatPercent(procedure.overbidMinimumIncreasePct, 1)} minimum`
      : null,
    procedure.overbidWindowDays != null ? `dans les ${procedure.overbidWindowDays} jours` : null,
  ].filter(Boolean);
  return parts.join(" · ") || "Possible";
}

export function saleEventLabel(venueType: SaleVenueType): string {
  return venueType === "tribunal" ? "Audience" : "Vente";
}

/**
 * Le rendez-vous qui fait la vente selon son lieu : l'audience (tribunal), la séance (notaire),
 * l'échéance (cession domaniale) ; aucun pour une vente en ligne ou d'un lieu à confirmer. Règle
 * des libellés qui le nomment : sa date annoncée (`announcedSaleEventLabel`), l'étape
 * « L'audience » de la fiche (`stepLabel`) et le titre de la liste des étapes
 * (`preparationStepsTitle`).
 */
export function saleEventKind(venueType: SaleVenueType): "audience" | "seance" | "echeance" | null {
  return {
    tribunal: "audience" as const,
    notary: "seance" as const,
    state: "echeance" as const,
    online: null,
    unknown: null,
  }[venueType];
}

const ANNOUNCED_SALE_EVENT_LABELS = {
  audience: "Audience annoncée",
  seance: "Séance annoncée",
  echeance: "Échéance annoncée",
} as const;

/**
 * Le nom de la date annoncée de la vente : « Audience annoncée »… ; sans rendez-vous connu,
 * « Date annoncée ».
 */
export function announcedSaleEventLabel(venueType: SaleVenueType): string {
  const eventKind = saleEventKind(venueType);
  return eventKind ? ANNOUNCED_SALE_EVENT_LABELS[eventKind] : "Date annoncée";
}

const PREPARATION_STEPS_TITLES = {
  audience: "Préparer mon audience",
  seance: "Préparer ma séance",
  echeance: "Préparer mon échéance",
} as const;

/**
 * Le titre de la liste des étapes de la fiche : « Préparer mon audience »… ; sans rendez-vous
 * connu, « Vos prochaines étapes ».
 */
export function preparationStepsTitle(venueType: SaleVenueType): string {
  const eventKind = saleEventKind(venueType);
  return eventKind ? PREPARATION_STEPS_TITLES[eventKind] : "Vos prochaines étapes";
}
