/**
 * Lien de confirmation refusé, relevé à l'arrivée sur n'importe quelle page. Module à part, sans
 * dépendance : il se charge sans la lecture des liens (`auth-confirmation.ts`).
 */

/** Page de confirmation des liens d'email : jamais une destination de retour (boucle). */
export const AUTH_CONFIRMATION_PATH = "/auth/confirmer";
/** Page de saisie du nouveau mot de passe : `PasswordRecovery` y retrouve la session ouverte. */
export const PASSWORD_RESET_PATH = "/reinitialiser-mot-de-passe";
/** Écrit aussi en toutes lettres dans `AuthProvider`, qui ne charge ce module que s'il le trouve. */
export const EXPIRED_LINK_ERROR = "otp_expired";

/**
 * Un lien vérifié par Supabase lui-même (`…/auth/v1/verify`) et refusé ramène à la page demandée, avec
 * l'erreur dans le fragment. Renvoie la page qui l'explique et propose un nouvel email, ou `null` s'il
 * n'y a rien à expliquer ici (la page du mot de passe a son propre message).
 */
export function expiredConfirmationPath({
  origin,
  pathname,
  search,
  hash,
}: Pick<Location, "origin" | "pathname" | "search" | "hash">): string | null {
  if (new URLSearchParams(hash.slice(1)).get("error_code") !== EXPIRED_LINK_ERROR) return null;
  if (pathname === PASSWORD_RESET_PATH || pathname === AUTH_CONFIRMATION_PATH) return null;
  const back = encodeURIComponent(`${origin}${pathname}${search}`);
  return `${AUTH_CONFIRMATION_PATH}?error=${EXPIRED_LINK_ERROR}&redirect_to=${back}`;
}
