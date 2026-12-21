/**
 * Types de demandes de droits et leurs libellés, partagés par le formulaire « Mes droits », le panneau
 * de conformité et les emails de suivi. Module pur, importable côté navigateur.
 */

import { formatDate } from "@/lib/format/dates";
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

export const PRIVACY_REQUEST_TYPE_OPTIONS: ReadonlyArray<{
  value: PrivacyRequestType;
  label: string;
  detail: string;
}> = [
  {
    value: "access",
    label: "Accéder à mes données",
    detail: "Obtenir une copie et les informations associées.",
  },
  {
    value: "portability",
    label: "Portabilité",
    detail: "Recevoir les données fournies dans un format exploitable.",
  },
  {
    value: "rectification",
    label: "Rectification",
    detail: "Corriger une information inexacte ou incomplète.",
  },
  {
    value: "erasure",
    label: "Effacement / compte",
    detail: "Demander la suppression du compte et des données effaçables.",
  },
  {
    value: "restriction",
    label: "Limitation",
    detail: "Demander le gel temporaire d’un traitement contesté.",
  },
  {
    value: "objection",
    label: "Opposition",
    detail: "Contester un traitement fondé sur l’intérêt légitime.",
  },
  {
    value: "consent_withdrawal",
    label: "Retirer un consentement",
    detail: "Retirer un accord facultatif, notamment pour les alertes email.",
  },
  {
    value: "contract_withdrawal",
    label: "Rétractation d’une commande",
    detail: "Notifier une rétractation : abonnement Analyse ou achat d’une vente à l’unité.",
  },
];

export function privacyRequestTypeLabel(value: string): string {
  return PRIVACY_REQUEST_TYPE_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

/** Achat à l'unité visé par une rétractation : date de paiement et prix payé, tels que choisis au dépôt. */
export type WithdrawnPurchase = { paidAt: string; amountCents: number };

/**
 * Contrat visé par une rétractation. `purchase` nul : date et prix inconnus (demande déposée avant qu'ils
 * soient inscrits, ou valeur illisible), l'achat est désigné sans eux.
 */
export type WithdrawalTarget =
  | { kind: "subscription" }
  | { kind: "sale_unlock_purchase"; purchase: WithdrawnPurchase | null };

/** Nom du contrat, commun au formulaire « Mes droits » et à l'accusé de réception. */
export const WITHDRAWAL_TARGET_NAMES = {
  subscription: "Abonnement Analyse",
  sale_unlock_purchase: "Achat d’une vente à l’unité",
} as const;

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
 * « Achat d’une vente à l’unité payé le 12 décembre 2026 (19,00 €) » : le contrat tel que la personne le
 * choisit dans Mes droits et le retrouve dans l'accusé de réception (ligne « Contrat visé »).
 */
export function withdrawalTargetLabel(target: WithdrawalTarget): string {
  const purchase = withdrawnPurchaseOf(target);
  const description = withdrawalTargetDescription(target);
  return purchase
    ? `${description} (${formatPriceWithCents(purchase.amountCents / 100)})`
    : description;
}

/**
 * Clé de `metadata` qui désigne l'objet d'une rétractation (absente : l'abonnement Analyse). Pour un achat :
 * son identifiant, et sa date de paiement et son prix tels que la personne les a vus en le choisissant.
 */
const WITHDRAWAL_TARGET_KEY = "withdrawal_target";

/**
 * `metadata` d'une rétractation qui vise un achat à l'unité, lue par `withdrawalPurchaseIdOf` et
 * `withdrawalTargetOf`.
 */
export function withdrawalTargetMetadata(purchase: {
  id: string;
  paidAt: string;
  amountCents: number;
}) {
  return {
    [WITHDRAWAL_TARGET_KEY]: {
      kind: "sale_unlock_purchase",
      purchase_id: purchase.id,
      paid_at: purchase.paidAt,
      amount_cents: purchase.amountCents,
    },
  };
}

function saleUnlockTargetOf(
  metadata: unknown,
): (Record<string, unknown> & { purchase_id: string }) | null {
  const target = asRecord(asRecord(metadata)[WITHDRAWAL_TARGET_KEY]);
  return target.kind === "sale_unlock_purchase" && typeof target.purchase_id === "string"
    ? { ...target, purchase_id: target.purchase_id }
    : null;
}

/** L'achat à l'unité visé par une rétractation, ou `null` pour l'abonnement. */
export function withdrawalPurchaseIdOf(metadata: unknown): string | null {
  return saleUnlockTargetOf(metadata)?.purchase_id ?? null;
}

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * Contrat visé par une rétractation, lu dans `metadata` pour l'accusé de réception. Date et prix ne sont
 * repris que s'ils sont lisibles (date ISO, montant entier positif) : sinon l'achat est désigné sans eux,
 * jamais avec une valeur fausse.
 */
export function withdrawalTargetOf(metadata: unknown): WithdrawalTarget {
  const target = saleUnlockTargetOf(metadata);
  if (!target) return { kind: "subscription" };
  const { paid_at: paidAt, amount_cents: amountCents } = target;
  const readable =
    typeof paidAt === "string" &&
    ISO_DATE_TIME.test(paidAt) &&
    !Number.isNaN(Date.parse(paidAt)) &&
    Number.isSafeInteger(amountCents) &&
    (amountCents as number) > 0;
  return {
    kind: "sale_unlock_purchase",
    purchase: readable ? { paidAt, amountCents: amountCents as number } : null,
  };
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
