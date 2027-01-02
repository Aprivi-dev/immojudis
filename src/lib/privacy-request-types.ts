/**
 * Types de demandes de droits et leurs libellés, partagés par le formulaire « Mes droits », la page
 * « Renoncer au contrat », le panneau de conformité et les emails de suivi. Module pur, importable côté
 * navigateur.
 */

import { isCalendarDay } from "@/lib/calendar-day";
import { formatDate, formatDateTime } from "@/lib/format/dates";
import { formatPriceWithCents } from "@/lib/format/numbers";
import { asRecord } from "@/lib/guards";

export const PRIVACY_REQUEST_TYPES = [
  "access",
  "portability",
  "rectification",
  "erasure",
  "restriction",
  "objection",
  "consent_withdrawal",
  "contract_withdrawal",
] as const;

export type PrivacyRequestType = (typeof PRIVACY_REQUEST_TYPES)[number];

/** Statuts d'une demande encore ouverte (ni traitée, ni rejetée). */
export const OPEN_PRIVACY_REQUEST_STATUSES = [
  "received",
  "identity_verification",
  "in_review",
] as const;

/** Libellé de chaque type, dans le suivi, les emails et Conformité. */
const PRIVACY_REQUEST_TYPE_LABELS: Record<PrivacyRequestType, string> = {
  access: "Accéder à mes données",
  portability: "Recevoir mes données dans un fichier",
  rectification: "Corriger mes données",
  erasure: "Supprimer mon compte et mes données",
  restriction: "Limiter l’usage de mes données",
  objection: "M’opposer à un usage de mes données",
  consent_withdrawal: "Retirer un consentement",
  contract_withdrawal: "Rétractation d’un contrat",
};

/** Types déposés par le formulaire Mes droits ; une rétractation se dépose sur la page « Renoncer au contrat ». */
export type RightsFormRequestType = Exclude<PrivacyRequestType, "contract_withdrawal">;

const RIGHTS_FORM_DETAILS: Record<RightsFormRequestType, string> = {
  access: "Obtenir une copie et les informations associées.",
  portability:
    "Obtenir les données que vous avez fournies dans un format réutilisable (portabilité).",
  rectification: "Corriger une information inexacte ou incomplète.",
  erasure: "Demander la suppression du compte et des données effaçables.",
  restriction: "Geler le temps de la vérification un usage que vous contestez.",
  objection: "Refuser un usage fondé sur l’intérêt légitime d’Immojudis.",
  consent_withdrawal: "Retirer un accord facultatif, notamment pour les alertes email.",
};

/** Paramètre d'adresse de Mes droits : la nature de la demande déjà choisie. */
export const RIGHTS_REQUEST_TYPE_PARAM = "demande";
/** Mes droits, ouvert sur la suppression du compte. */
export const ACCOUNT_REMOVAL_REQUEST_HREF = `/mes-droits?${RIGHTS_REQUEST_TYPE_PARAM}=${"erasure" satisfies RightsFormRequestType}`;

/** Choix du formulaire Mes droits. */
export const PRIVACY_REQUEST_TYPE_OPTIONS: ReadonlyArray<{
  value: RightsFormRequestType;
  label: string;
  detail: string;
}> = (Object.keys(RIGHTS_FORM_DETAILS) as RightsFormRequestType[]).map((value) => ({
  value,
  label: PRIVACY_REQUEST_TYPE_LABELS[value],
  detail: RIGHTS_FORM_DETAILS[value],
}));

export function privacyRequestTypeLabel(value: string): string {
  return Object.hasOwn(PRIVACY_REQUEST_TYPE_LABELS, value)
    ? PRIVACY_REQUEST_TYPE_LABELS[value as PrivacyRequestType]
    : value;
}

/** Achat à l'unité visé par une rétractation : date de paiement et prix payé, tels que choisis au dépôt. */
type WithdrawnPurchase = { paidAt: string; amountCents: number };

/**
 * Contrat visé par une rétractation, tel que la page « Renoncer au contrat » l'affiche et que l'accusé de
 * réception le reprend. Chaque donnée est nulle quand elle est inconnue (demande déposée avant qu'elle soit
 * inscrite, ou valeur illisible) : le contrat est alors désigné sans elle, jamais avec une valeur fausse.
 * - abonnement : date de souscription et prix mensuel affiché ;
 * - achat : date de paiement et prix payé, et la ligne de la vente (type de bien, ville, audience).
 */
export type WithdrawalTarget =
  | { kind: "subscription"; subscribedAt: string | null; priceLabel: string | null }
  | { kind: "sale_unlock_purchase"; purchase: WithdrawnPurchase | null; saleLine: string | null };

/** Nom du contrat, commun à la page « Renoncer au contrat » et à l'accusé de réception. */
export const WITHDRAWAL_TARGET_NAMES = {
  subscription: "Abonnement Analyse",
  sale_unlock_purchase: "Achat d’une vente à l’unité",
} as const;

/** Intitulés communs à l'écran de confirmation et à l'accusé de réception d'une rétractation. */
export const WITHDRAWAL_RECEIPT_LABELS = {
  contract: "Contrat concerné",
  declarant: "Prénom et nom",
  sentAt: "Envoyée le",
  message: "Vos précisions",
} as const;

/** Longueur maximale des précisions d'une rétractation : le champ de la page et la validation du dépôt. */
export const WITHDRAWAL_MESSAGE_MAX_LENGTH = 4000;

/** « 21 décembre 2026 à 14 h 32 (heure de Paris) » : l'heure d'envoi d'une rétractation. */
export function withdrawalSentAt(submittedAt: string): string {
  return `${formatDateTime(submittedAt)} (heure de Paris)`;
}

function withdrawnPurchaseOf(target: WithdrawalTarget): WithdrawnPurchase | null {
  return target.kind === "sale_unlock_purchase" ? target.purchase : null;
}

/** « Achat d’une vente à l’unité payé le 12 décembre 2026 » : le contrat, sans le prix. */
export function withdrawalTargetDescription(target: WithdrawalTarget): string {
  const purchase = withdrawnPurchaseOf(target);
  const name = WITHDRAWAL_TARGET_NAMES[target.kind];
  return purchase ? `${name} payé le ${formatDate(purchase.paidAt)}` : name;
}

/**
 * « Achat d’une vente à l’unité payé le 12 décembre 2026 (9,00 €) » : le contrat tel que la personne le
 * choisit sur la page « Renoncer au contrat » et le retrouve dans l'accusé de réception.
 */
export function withdrawalTargetLabel(target: WithdrawalTarget): string {
  const purchase = withdrawnPurchaseOf(target);
  const description = withdrawalTargetDescription(target);
  return purchase
    ? `${description} (${formatPriceWithCents(purchase.amountCents / 100)})`
    : description;
}

/**
 * Seconde ligne du contrat : « Souscrit le 9 décembre 2026 · 18 € TTC / mois » pour l'abonnement, la ligne
 * de la vente pour un achat ; `null` quand rien n'est connu.
 */
export function withdrawalTargetDetail(target: WithdrawalTarget): string | null {
  if (target.kind === "sale_unlock_purchase") return target.saleLine;
  const parts = [
    target.subscribedAt ? `Souscrit le ${formatDate(target.subscribedAt)}` : null,
    target.priceLabel,
  ].filter((part): part is string => Boolean(part));
  return parts.length ? parts.join(" · ") : null;
}

/** Le contrat sur une ligne (accusé de réception) : son nom, puis sa seconde ligne s'il en a une. */
export function withdrawalTargetSummary(target: WithdrawalTarget): string {
  const detail = withdrawalTargetDetail(target);
  return detail ? `${withdrawalTargetLabel(target)} — ${detail}` : withdrawalTargetLabel(target);
}

/** Prénom et nom déclarés sur la page, enregistrés avec la rétractation (le profil n'est pas modifié). */
type WithdrawalDeclarant = { firstName: string; lastName: string };

/**
 * Caractères de contrôle (hors tabulation et retour à la ligne) et de mise en forme bidirectionnelle : ni
 * un nom, ni une ligne de contrat, ni des précisions n'en gardent.
 */
const CONTROL_CHARACTERS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** Précisions saisies : retours à la ligne normalisés en `\n`, caractères de contrôle retirés. */
export function cleanDeclarationText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(CONTROL_CHARACTERS, "").trim();
}

/** Texte sur une ligne : caractères de contrôle retirés, espaces (retours à la ligne compris) réduits. */
function singleLine(text: string): string {
  return text.replace(CONTROL_CHARACTERS, "").replace(/\s+/g, " ").trim();
}

/** Prénom ou nom saisi : une ligne de texte (la règle d'un nom peut évoluer seule). */
export function cleanDeclarantName(name: string): string {
  return singleLine(name);
}

/** Longueur maximale d'une ligne figée dans la demande (ligne de la vente, prix affiché, nom). */
const MAX_FROZEN_TEXT_LENGTH = 200;

/** Texte figé lisible : chaîne non vide, bornée, sans retour à la ligne ni caractère de contrôle. */
function frozenText(value: unknown): string | null {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_FROZEN_TEXT_LENGTH &&
    value.trim() === value &&
    !/[\r\n]/.test(value) &&
    value.replace(CONTROL_CHARACTERS, "") === value
    ? value
    : null;
}

/**
 * Ligne à figer dans une demande (ligne de la vente) : caractères de contrôle retirés, espaces réduits,
 * longueur bornée (coupée par « … ») ; `null` si rien ne reste. Elle passe donc toujours `frozenText` à la
 * relecture : la page et l'accusé de réception affichent la même ligne.
 */
export function frozenLine(text: string): string | null {
  const line = singleLine(text);
  if (!line) return null;
  if (line.length <= MAX_FROZEN_TEXT_LENGTH) return line;
  return `${line
    .slice(0, MAX_FROZEN_TEXT_LENGTH - 1)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd()}…`;
}

/**
 * Clé de `metadata` qui désigne l'objet d'une rétractation (absente : l'abonnement Analyse, demande
 * ancienne). Écrite au dépôt avec ce que la personne a vu en choisissant le contrat.
 */
const WITHDRAWAL_TARGET_KEY = "withdrawal_target";
/** Clé de `metadata` qui garde le prénom et le nom déclarés. */
const WITHDRAWAL_DECLARANT_KEY = "withdrawal_declarant";

/**
 * `metadata` d'une rétractation : le contrat (pour un achat, son identifiant), et le prénom et le nom
 * déclarés. Relu par `withdrawalPurchaseIdOf`, `withdrawalTargetOf` et `withdrawalDeclarantOf`.
 */
export function withdrawalMetadata(
  contract: { target: WithdrawalTarget; purchaseId: string | null },
  declarant: WithdrawalDeclarant,
) {
  const { target, purchaseId } = contract;
  return {
    [WITHDRAWAL_TARGET_KEY]:
      target.kind === "subscription"
        ? {
            kind: "subscription",
            subscribed_at: target.subscribedAt,
            price_label: target.priceLabel,
          }
        : {
            kind: "sale_unlock_purchase",
            purchase_id: purchaseId,
            paid_at: target.purchase?.paidAt ?? null,
            amount_cents: target.purchase?.amountCents ?? null,
            sale_line: target.saleLine,
          },
    [WITHDRAWAL_DECLARANT_KEY]: { first_name: declarant.firstName, last_name: declarant.lastName },
  };
}

function targetRecordOf(metadata: unknown): Record<string, unknown> {
  return asRecord(asRecord(metadata)[WITHDRAWAL_TARGET_KEY]);
}

function saleUnlockTargetOf(
  metadata: unknown,
): (Record<string, unknown> & { purchase_id: string }) | null {
  const target = targetRecordOf(metadata);
  return target.kind === "sale_unlock_purchase" && typeof target.purchase_id === "string"
    ? { ...target, purchase_id: target.purchase_id }
    : null;
}

/** L'achat à l'unité visé par une rétractation, ou `null` pour l'abonnement. */
export function withdrawalPurchaseIdOf(metadata: unknown): string | null {
  return saleUnlockTargetOf(metadata)?.purchase_id ?? null;
}

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d/;
/** Plus grand montant que la colonne `integer` de la base peut tenir. */
const MAX_AMOUNT_CENTS = 2_147_483_647;

/**
 * Horodatage figé lisible : forme ISO, jour qui existe au calendrier (« 30 février » et « mois 13 » ne
 * survivent pas à l'aller-retour) et instant que `Date` sait lire.
 */
function frozenInstant(value: unknown): string | null {
  return typeof value === "string" &&
    ISO_DATE_TIME.test(value) &&
    isCalendarDay(value.slice(0, 10)) &&
    !Number.isNaN(Date.parse(value))
    ? value
    : null;
}

/**
 * Conclusion du contrat visé, point de départ de son délai de rétractation : la souscription de
 * l'abonnement, ou le paiement de l'achat ; `null` si inconnue.
 */
export function withdrawalConclusionOf(target: WithdrawalTarget): string | null {
  return target.kind === "subscription" ? target.subscribedAt : (target.purchase?.paidAt ?? null);
}

/**
 * Contrat visé par une rétractation, lu dans `metadata` pour l'accusé de réception et le suivi. Chaque
 * donnée n'est reprise que si elle est lisible (date réelle, montant entier positif tenant dans la base,
 * texte sans caractère de contrôle) : sinon le contrat est désigné sans elle.
 */
export function withdrawalTargetOf(metadata: unknown): WithdrawalTarget {
  const purchaseTarget = saleUnlockTargetOf(metadata);
  if (!purchaseTarget) {
    const target = targetRecordOf(metadata);
    return {
      kind: "subscription",
      subscribedAt: frozenInstant(target.subscribed_at),
      priceLabel: frozenText(target.price_label),
    };
  }
  const paidAt = frozenInstant(purchaseTarget.paid_at);
  const amountCents = purchaseTarget.amount_cents;
  const readableAmount =
    Number.isSafeInteger(amountCents) &&
    (amountCents as number) > 0 &&
    (amountCents as number) <= MAX_AMOUNT_CENTS;
  return {
    kind: "sale_unlock_purchase",
    purchase: paidAt && readableAmount ? { paidAt, amountCents: amountCents as number } : null,
    saleLine: frozenText(purchaseTarget.sale_line),
  };
}

/** « Claire Martin » : le prénom et le nom déclarés, ou `null` (demande ancienne, valeur illisible). */
export function withdrawalDeclarantOf(metadata: unknown): string | null {
  const declarant = asRecord(asRecord(metadata)[WITHDRAWAL_DECLARANT_KEY]);
  const firstName = frozenText(declarant.first_name);
  const lastName = frozenText(declarant.last_name);
  return firstName && lastName ? `${firstName} ${lastName}` : null;
}

/** `metadata.source` d'une demande déposée par un professionnel sans compte (lien signé de l'agent). */
export const PROFESSIONAL_PRIVACY_SOURCE = "information_agent_professional_link";

/**
 * `account` : titulaire d'un compte, ou ancien titulaire (compte effacé : `user_id` nul). Seule une demande
 * déposée par le lien signé d'un professionnel, sans compte, est `information_agent_professional`.
 */
export function privacyRequestSubjectKind(row: {
  user_id: string | null;
  metadata: unknown;
}): "account" | "information_agent_professional" {
  return !row.user_id && asRecord(row.metadata).source === PROFESSIONAL_PRIVACY_SOURCE
    ? "information_agent_professional"
    : "account";
}

/**
 * `metadata.origin` d'une demande déposée par la base : réponse à l'agent d'information, peut-être une opposition ou
 * une demande de droits, que personne n'avait relue quand sa vente a été supprimée. Même valeur que dans la migration
 * 20270107000200 (comparée par `privacy-request-types.test.ts`).
 */
export const UNREVIEWED_REPLY_ORIGIN = "unreviewed_reply_at_sale_purge";

/**
 * Demande de cette origine. L'adresse est enregistrée comme opposée et la personne n'a rien déposé sur le site : aucun
 * email automatique ne lui est envoyé, ni accusé de réception ni email de clôture. L'exploitation est prévenue comme
 * pour toute demande, et répond elle-même si le texte demande quelque chose.
 */
export function isUnreviewedReplyRequest(metadata: unknown): boolean {
  return asRecord(metadata).origin === UNREVIEWED_REPLY_ORIGIN;
}

/**
 * Codes de clôture d'une demande d'effacement. Une demande `erasure` ne passe à « Traitée » que par
 * l'exécution (codes `ERASURE_EXECUTED_CODES`, posés par `executePrivacyErasure`), ou avec un code
 * explicite de clôture sans exécution (effacement sans objet, ou refusé).
 */
export const ERASURE_EXECUTED_CODES = [
  "erasure_executed",
  "information_agent_professional_erasure_executed",
] as const;
export const ERASURE_CLOSED_WITHOUT_EXECUTION_CODES = [
  "erasure_not_applicable",
  "erasure_refused",
] as const;

/** Issue d'une demande, dite au demandeur. */
const RESOLUTION_TEXTS = new Map<string, string>([
  ...ERASURE_EXECUTED_CODES.map((code) => [code, "L’effacement a été effectué."] as const),
  ["erasure_not_applicable", "Demande close : il n’y avait rien à effacer."],
  ["erasure_refused", "L’effacement a été refusé."],
  ["withdrawal_executed", "Votre rétractation a été traitée."],
  ["withdrawal_executed_manually", "Votre rétractation a été traitée."],
  ["access_copy_delivered", "La copie de vos données vous a été transmise."],
]);

/** `null` pour un code inconnu : l'opérateur peut saisir un code libre, qui reste interne. */
export function privacyResolutionText(code: string | null): string | null {
  return RESOLUTION_TEXTS.get(code ?? "") ?? null;
}
