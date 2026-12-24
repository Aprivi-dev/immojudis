import { ANALYSIS_RECURRING_PRICE_CENTS } from "@/lib/analysis-offer";
import { formatDate } from "@/lib/format/dates";
import { formatEuroCents } from "@/lib/sale-unlock-offer-texts";

/** Un montant et sa mention, jamais coupés en fin de ligne. */
const withTax = (cents: number) => `${formatEuroCents(cents)}\u00a0TTC`;

/** « 59 € TTC » : le prix d'un mois, contrôlé contre le Price Stripe avant chaque paiement. */
export const ANALYSIS_MONTHLY_PRICE_TEXT = withTax(ANALYSIS_RECURRING_PRICE_CENTS);

/**
 * Date du deuxième prélèvement d'un abonnement souscrit à `start`, comme Stripe la calcule : le même
 * jour du mois suivant à la même heure, en UTC, ou le dernier jour d'un mois plus court (31 janvier,
 * puis 28 février). À afficher à l'heure de Paris, comme l'échéance que Stripe donne ensuite.
 */
export function nextMonthlyCharge(start: Date): Date {
  const next = new Date(start);
  next.setUTCMonth(start.getUTCMonth() + 1);
  // 31 janvier + 1 mois déborde sur mars : le jour 0 ramène au dernier jour de février.
  if (next.getUTCDate() !== start.getUTCDate()) next.setUTCDate(0);
  return next;
}

/** « 59 € moins 19 € d'achats déjà payés ». */
export function paidPurchasesDeductionText(priceCents: number, deductionCents: number): string {
  return `${formatEuroCents(priceCents)} moins ${formatEuroCents(deductionCents)} d’achats déjà payés`;
}

export type SubscriptionSchedule = {
  /** « 23 décembre 2026 ». */
  today: string;
  /** « 40 € TTC » ; `null` quand la déduction n'est pas connue : aucun montant n'est annoncé. */
  todayAmount: string | null;
  /** « 59 € moins 19 € d'achats déjà payés » ; `null` sans achat déduit. */
  deduction: string | null;
  /** Date du prélèvement suivant, « 23 janvier 2027 ». */
  next: string;
};

/**
 * L'échéancier d'un abonnement payé à `now`. `deductionCents` : la déduction du premier mois calculée
 * par le serveur (`firstMonthDeductionCents` de `/api/billing/offer`), `null` si elle est inconnue.
 */
export function subscriptionSchedule(
  now: Date,
  deductionCents: number | null,
): SubscriptionSchedule {
  const price = ANALYSIS_RECURRING_PRICE_CENTS;
  return {
    today: formatDate(now.toISOString()),
    todayAmount: deductionCents === null ? null : withTax(Math.max(0, price - deductionCents)),
    deduction: deductionCents ? paidPurchasesDeductionText(price, deductionCents) : null,
    next: formatDate(nextMonthlyCharge(now).toISOString()),
  };
}
