import { decodeURIComponentSafe as decodeOnce } from "@/lib/safe-decode-uri";
import {
  AUTH_CONFIRMATION_PATH,
  EXPIRED_LINK_ERROR,
  PASSWORD_RESET_PATH,
} from "@/lib/expired-confirmation-link";
import { sameSitePath } from "@/lib/same-site-path";
/**
 * Lien des emails d'authentification (`/auth/confirmer`), lu côté navigateur.
 *
 * Les gabarits de `supabase/templates/` ne renvoient plus vers le point de vérification de Supabase
 * (`…supabase.co/auth/v1/verify`, que les passerelles anti-hameçonnage ouvrent et qui consomme alors
 * le jeton) mais vers une page d'Immojudis qui ne vérifie qu'AU CLIC sur un bouton :
 *
 *   https://immojudis.com/auth/confirmer?token_hash={{ .TokenHash }}&type=signup&redirect_to={{ .RedirectTo }}
 *
 * `redirect_to` est le DERNIER paramètre et tout ce qui suit `redirect_to=` lui appartient. Deux formes
 * arrivent, toutes deux encodées par `html/template` de Go : le bouton (`href`, espace en `%20`, « + »
 * littéral en `%2B`) et le lien copié (`{{ .RedirectTo | urlquery }}`, espace en `+`, « + » littéral en
 * `%2B`). Aucune ne contient de « + » littéral : `+` se relit donc comme une espace, puis la valeur est
 * décodée UNE fois. Les liens reçus avant l'encodage du lien copié (adresse en clair, `?` ou `&` compris)
 * restent lisibles. Module pur, sans dépendance : il est testé sans navigateur.
 */

/** Types de lien admis (`EmailOtpType` de Supabase, moins `email` : aucun gabarit n'en émet). */
const AUTH_LINK_TYPES = ["signup", "recovery", "email_change", "magiclink", "invite"] as const;
export type AuthLinkType = (typeof AUTH_LINK_TYPES)[number];

export type AuthLink = {
  tokenHash: string;
  type: AuthLinkType;
  /** Adresse de retour demandée, brute (décodée) ; à valider avec `postConfirmationPath`. */
  redirectTo: string | null;
};

/** Page où la personne arrive quand `redirect_to` est absent ou n'est pas du site. */
const DEFAULT_AFTER_CONFIRMATION_PATH = "/bienvenue";

const TOKEN_HASH_PATTERN = /^[A-Za-z0-9._-]{8,512}$/;

function isAuthLinkType(value: string | null): value is AuthLinkType {
  return value !== null && (AUTH_LINK_TYPES as readonly string[]).includes(value);
}

/** Lit `?token_hash=…&type=…&redirect_to=…` ; `null` si le jeton ou le type manquent ou sont invalides. */
export function parseAuthLink(search: string): AuthLink | null {
  const { params, redirectTo } = splitRedirect(search);
  const tokenHash = params.get("token_hash");
  const type = params.get("type");
  if (!tokenHash || !TOKEN_HASH_PATTERN.test(tokenHash) || !isAuthLinkType(type)) return null;
  return { tokenHash, type, redirectTo };
}

/** `redirect_to` est le dernier paramètre : tout ce qui suit lui appartient, `&` et `?` compris. */
function splitRedirect(search: string): { params: URLSearchParams; redirectTo: string | null } {
  const query = search.startsWith("?") ? search.slice(1) : search;
  const marker = /(?:^|&)redirect_to=/.exec(query);
  const redirectRaw = marker ? query.slice(marker.index + marker[0].length) : "";
  return {
    params: new URLSearchParams(marker ? query.slice(0, marker.index) : query),
    // `+` = espace (forme `urlquery` du lien copié), puis un seul décodage.
    redirectTo: redirectRaw ? decodeOnce(redirectRaw.replace(/\+/g, "%20")) : null,
  };
}

/**
 * Où mener la personne une fois le lien vérifié :
 * - mot de passe oublié : la page de saisie du nouveau mot de passe, toujours ;
 * - sinon `redirect_to`, seulement s'il est de la même origine que le site (jamais une adresse
 *   étrangère, jamais la page de confirmation elle-même), réduit à son chemin, sa requête et son
 *   fragment ;
 * - sinon `/bienvenue`.
 */
export function postConfirmationPath(
  link: Pick<AuthLink, "type" | "redirectTo">,
  origin: string,
): string {
  if (link.type === "recovery") return PASSWORD_RESET_PATH;
  if (!link.redirectTo) return DEFAULT_AFTER_CONFIRMATION_PATH;
  return sameSiteDestination(link.redirectTo, origin) ?? DEFAULT_AFTER_CONFIRMATION_PATH;
}

/**
 * Chemin d'une adresse du site (voir `sameSitePath`), ou `null`. La page de confirmation elle-même
 * est refusée (boucle), sans tenir compte de la casse ni des `/` multiples.
 */
function sameSiteDestination(candidate: string, origin: string): string | null {
  const path = sameSitePath(candidate, origin);
  if (!path) return null;
  const flat = new URL(path, origin).pathname.toLowerCase().replace(/\/{2,}/g, "/");
  if (flat === AUTH_CONFIRMATION_PATH || flat.startsWith(`${AUTH_CONFIRMATION_PATH}/`)) {
    return null;
  }
  return path;
}

/** Relit l'adresse de `expiredConfirmationPath` : l'email à renvoyer, ou `null`. */
export function expiredConfirmationReturn(
  search: string,
): Pick<AuthLink, "type" | "redirectTo"> | null {
  const { params, redirectTo } = splitRedirect(search);
  return params.get("error") === EXPIRED_LINK_ERROR ? { type: "signup", redirectTo } : null;
}

/** Page d'échec d'un lien de mot de passe : celle que `PasswordRecovery` sait afficher. */
export const PASSWORD_RESET_EXPIRED_PATH = `${PASSWORD_RESET_PATH}?error=${EXPIRED_LINK_ERROR}`;
