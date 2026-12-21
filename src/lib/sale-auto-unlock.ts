import { isFreeUnlockAvailable } from "@/lib/free-unlock-available";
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

/** « 2026-12-04.1 » : date de rédaction, puis rang dans la journée. */
const TERMS_VERSION_PATTERN = /^(\d{4}-\d{2}-\d{2})\.(\d+)$/;
const [, MINIMUM_DATE, MINIMUM_RANK] = TERMS_VERSION_PATTERN.exec(AUTO_UNLOCK_MIN_TERMS_VERSION)!;

/**
 * Le compte a-t-il accepté, à l'inscription, des conditions générales qui prévoient le déblocage
 * automatique ? `termsVersion` : la valeur brute des métadonnées du compte. Les dates s'écrivent
 * année, mois, jour : elles se comparent comme du texte ; le rang, comme un nombre.
 */
export function accountHasAutoUnlockTerms(termsVersion: unknown): boolean {
  const accepted =
    typeof termsVersion === "string" ? TERMS_VERSION_PATTERN.exec(termsVersion) : null;
  if (!accepted) return false;
  return (
    accepted[1] > MINIMUM_DATE ||
    (accepted[1] === MINIMUM_DATE && Number(accepted[2]) >= Number(MINIMUM_RANK))
  );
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
  if (status.used !== 0 || !isFreeUnlockAvailable(status)) return false;
  return accountHasAutoUnlockTerms(termsVersion);
}
