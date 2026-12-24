import { saleDetailPath } from "@/lib/navigation";
import { UUID_SOURCE } from "@/lib/uuid";

const SALE_DETAIL_PATH = new RegExp(`^/sales/(${UUID_SOURCE})$`, "i");
const RETURN_BASE = "http://immojudis.local";

/**
 * Adresse d'une fiche de vente (`/sales/<identifiant>`, avec au plus une origine `?from=` valide),
 * ou `undefined`. Une adresse reconstruite est rendue, jamais la chaîne reçue : `/bienvenue` ne
 * ramène que sur une fiche du site.
 */
export function saleDetailReturnPath(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("/sales/") || value.startsWith("//")) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value, RETURN_BASE);
  } catch {
    return undefined;
  }
  if (url.origin !== RETURN_BASE || url.hash) return undefined;
  const match = SALE_DETAIL_PATH.exec(url.pathname);
  if (!match) return undefined;
  if ([...url.searchParams.keys()].some((key) => key !== "from")) return undefined;
  return saleDetailPath(match[1], url.searchParams.get("from") ?? undefined);
}

/**
 * La même fiche pour le retour du paiement : sans son origine `?from=`, qui porte la recherche de la
 * personne et n'a pas à être confiée à Stripe.
 */
export function salePaymentReturnPath(value: unknown): string | undefined {
  return saleDetailReturnPath(value)?.split("?")[0];
}
