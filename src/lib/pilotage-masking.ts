/**
 * Masquage des petits nombres de la page admin « Pilotage ». Avec peu de comptes, un nombre de 0 à 4
 * désigne des personnes : la page ne l'affiche pas, et la carte « Paiements et accès payants » ne le
 * reçoit même pas (le serveur le remplace par `MASKED_COUNT`, `src/lib/admin-billing-pilotage.ts`).
 */
export const PILOTAGE_MASK_BELOW = 5;

/** Valeur retenue par le serveur : de 0 à 4, ou qui permettrait d'en retrouver une par différence. */
export const MASKED_COUNT = "masked";
export type MaskedCount = number | typeof MASKED_COUNT;

/**
 * Des valeurs liées : `total` est la somme de `parts` (`exact`), ou les contient sans s'y réduire
 * (`exact: false` : une part du total n'est pas renvoyée, ou les parts se recouvrent). `total: null` : le
 * total est renvoyé exact par une autre carte, il ne peut pas être masqué ici.
 */
export type LinkedGroup<K extends string> = {
  total: K | null;
  parts: readonly K[];
  exact: boolean;
};

/**
 * Masque toute valeur de 0 à 4, puis, jusqu'à ce que plus rien ne change, ce qui permettrait de retrouver
 * une valeur masquée par addition ou soustraction des valeurs renvoyées (masquage secondaire) :
 *
 * 1. dans une somme exacte, une valeur masquée seule se retrouve par différence : on masque aussi la plus
 *    petite valeur encore visible du groupe (une part plutôt que le total à valeur égale) ;
 * 2. quand le total est visible, le total moins les parts visibles donne la somme des parts masquées (plus,
 *    pour une inclusion, ce qui n'est pas renvoyé) : si cet écart est inférieur à 5, il les désigne, et
 *    on masque le total.
 *
 * Les valeurs masquées en second ont 5 ou plus : la réponse ne dit pas lesquelles.
 */
export function maskLinkedCounts<K extends string>(
  values: Readonly<Record<K, number>>,
  groups: readonly LinkedGroup<K>[],
): Record<K, MaskedCount> {
  const keys = Object.keys(values) as K[];
  const masked = new Set(keys.filter((key) => values[key] < PILOTAGE_MASK_BELOW));
  let changed = true;
  while (changed) {
    changed = false;
    for (const group of groups) {
      const next = nextToMask(values, masked, group);
      if (next != null) {
        masked.add(next);
        changed = true;
      }
    }
  }
  return Object.fromEntries(
    keys.map((key) => [key, masked.has(key) ? MASKED_COUNT : values[key]]),
  ) as Record<K, MaskedCount>;
}

function nextToMask<K extends string>(
  values: Readonly<Record<K, number>>,
  masked: ReadonlySet<K>,
  { total, parts, exact }: LinkedGroup<K>,
): K | null {
  const members = total == null ? [...parts] : [...parts, total];
  if (!members.some((key) => masked.has(key))) return null;
  if (exact && members.filter((key) => masked.has(key)).length === 1) {
    // Parts d'abord, puis le total : le tri stable garde cet ordre à valeur égale.
    const visible = members.filter((key) => !masked.has(key));
    return visible.sort((left, right) => values[left] - values[right])[0] ?? null;
  }
  if (total != null && !masked.has(total)) {
    const visibleParts = parts.filter((key) => !masked.has(key));
    const gap = values[total] - visibleParts.reduce((sum, key) => sum + values[key], 0);
    if (gap < PILOTAGE_MASK_BELOW) return total;
  }
  return null;
}
