import type { SaleUnlockStatus } from "@/lib/sale-unlocks";

/**
 * Déblocage automatique de la première vente ouverte (décision du propriétaire du 04/12/2026).
 *
 * Un compte qui n'utilise pas le déblocage compris dans l'offre gratuite ne voit jamais une analyse
 * complète. Pour un compte créé sous les conditions générales `AUTO_UNLOCK_MIN_TERMS_VERSION` ou une version plus récente, ce déblocage
 * s'applique de lui-même à la première vente débloquable dont le compte ouvre la fiche (article 2).
 *
 * Les comptes créés avant gardent le choix de la vente et la confirmation : c'est ce que leur
 * contrat prévoit. La version acceptée à l'inscription est lue dans les métadonnées du compte
 * (`terms_version`, écrite par le formulaire d'inscription) ; absente ou illisible, rien n'est
 * automatique. Ce n'est pas un contrôle d'accès : la base applique le quota du compte dans tous les
 * cas (`unlock_sale`), et ce module ne décide que du moment où le compte utilise son propre
 * déblocage.
 *
 * Module pur, sans import serveur.
 */
export const AUTO_UNLOCK_MIN_TERMS_VERSION = "2026-12-04.1";

/** « 2026-12-04.1 » : date de rédaction puis rang dans la journée. */
const TERMS_VERSION_PATTERN = /^(\d{4})-(\d{2})-(\d{2})\.(\d+)$/;

function termsVersionRank(version: unknown): readonly number[] | null {
  if (typeof version !== "string") return null;
  const match = TERMS_VERSION_PATTERN.exec(version);
  return match ? match.slice(1).map(Number) : null;
}

/**
 * Le compte a-t-il accepté, à l'inscription, des conditions générales qui prévoient le déblocage
 * automatique ? `termsVersion` : la valeur brute des métadonnées du compte.
 */
export function accountHasAutoUnlockTerms(termsVersion: unknown): boolean {
  const accepted = termsVersionRank(termsVersion);
  const minimum = termsVersionRank(AUTO_UNLOCK_MIN_TERMS_VERSION);
  if (!accepted || !minimum) return false;
  for (let index = 0; index < minimum.length; index += 1) {
    if (accepted[index] !== minimum[index]) return accepted[index] > minimum[index];
  }
  return true;
}

/**
 * Faut-il débloquer cette vente sans clic ? Oui pour un compte gratuit inscrit sous les nouvelles
 * conditions, dont le déblocage n'a jamais servi (`used` à zéro : un déblocage rendu après le retrait
 * d'une vente s'applique de la même façon à la fiche suivante), sur une vente débloquable et pas
 * encore débloquée.
 */
export function saleAutoUnlockDue({
  status,
  termsVersion,
}: {
  status: SaleUnlockStatus | null | undefined;
  termsVersion: unknown;
}): boolean {
  if (!status || status.analysisAccess || status.unlocked || !status.unlockable) return false;
  if (status.used !== 0 || (status.remaining ?? 0) <= 0) return false;
  return accountHasAutoUnlockTerms(termsVersion);
}

/** Bandeau de la fiche juste après le déblocage automatique : ce qui s'est passé et pourquoi. */
export const AUTO_UNLOCK_NOTICE_TITLE = "L’analyse complète de cette vente est ouverte";
export const AUTO_UNLOCK_NOTICE_TEXT =
  "Votre compte gratuit comprend le déblocage d’une vente : il s’est appliqué à celle-ci, la première dont vous ouvrez la fiche. Il vous est rendu si la vente est retirée avant d’avoir lieu (conditions générales, article 2). Le déblocage est enregistré sur votre compte (vente et date).";
