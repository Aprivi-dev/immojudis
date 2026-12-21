/**
 * Le déblocage du compte gratuit reste disponible. Seule règle, pour la fiche, Mon compte et les
 * listes de ventes. `remaining` ne compte ni les achats ni les crédits, et vaut `null` pour un compte
 * qui n'a rien à débloquer. À part de `sale-unlocks.ts`, dont les textes pèsent sur chaque page qui
 * l'importe.
 */
export function isFreeUnlockAvailable(status: { remaining: number | null }): boolean {
  return (status.remaining ?? 0) > 0;
}
