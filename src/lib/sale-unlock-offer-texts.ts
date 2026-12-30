/**
 * Textes de l'achat à l'unité que /offres affiche (achat ouvert), à part du reste des textes de
 * l'achat (`sale-unlock-purchase-texts.ts`, bloc d'achat de la fiche) : /offres ne charge que ceux-ci.
 */

/** Un montant en centimes, écrit comme un prix : « 40 € », « 40,50 € ». */
export function formatEuroCents(cents: number): string {
  return new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

/**
 * Le plus petit nombre de ventes à l'unité dont le total dépasse le prix d'un mois d'abonnement
 * (12 € et 24 € : 3, car deux ventes coûtent autant que le mois). `null` quand un montant manque ou n'est pas un prix positif : aucune comparaison n'est dite.
 */
export function subscriptionCheaperFrom({
  unitCents,
  subscriptionCents,
}: {
  unitCents: number;
  subscriptionCents: number | null;
}): number | null {
  if (!Number.isFinite(unitCents) || unitCents <= 0) return null;
  if (subscriptionCents == null || !Number.isFinite(subscriptionCents) || subscriptionCents <= 0) {
    return null;
  }
  return Math.floor(subscriptionCents / unitCents) + 1;
}

const NUMBER_WORDS = ["deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix"];

/** « À partir de quatre ventes achetées » : de deux à dix en lettres, au-delà en chiffres. */
function fromSalesText(count: number): string {
  if (count === 1) return "À partir d’une vente achetée";
  return `À partir de ${NUMBER_WORDS[count - 2] ?? String(count)} ventes achetées`;
}

/** La phrase de comparaison, ou `null` quand le seuil ne se calcule pas. */
function cheaperFromSentence(prices: {
  unitCents: number;
  subscriptionCents: number | null;
}): string | null {
  const count = subscriptionCheaperFrom(prices);
  return count == null
    ? null
    : `${fromSalesText(count)} à l’unité dans le même mois, l’abonnement revient moins cher.`;
}

/**
 * Sous la carte Découverte de /offres et dans le comparatif, seulement quand l'achat est ouvert.
 */
export function salePurchaseOfferLine(label: string): string {
  return `Vente supplémentaire à l’unité : ${label}`;
}

/**
 * Sous les cartes de /offres, achat ouvert. La seconde phrase suit le même calcul que la fiche
 * (`subscriptionCheaperFrom`).
 */
export function salePurchaseOffersNote({
  unitCents,
  subscriptionCents,
}: {
  unitCents: number;
  subscriptionCents: number | null;
}): string {
  const first = "Vous n’avez besoin que d’une vente de plus ? Elle s’achète à l’unité.";
  const comparison = cheaperFromSentence({ unitCents, subscriptionCents });
  return comparison ? `${first} ${comparison}` : first;
}
