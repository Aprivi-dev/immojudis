/** Petits calculs partagés par les scènes animées de l'accueil. */

export const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));

export const mix = (from: number, to: number, share: number) => from + (to - from) * share;

/** Départ et arrivée en douceur, entre 0 et 1. */
export const smooth = (share: number) => share * share * (3 - 2 * share);

/**
 * Rapproche `value` de `target` : `time` est la durée (ms) pour parcourir environ deux tiers de
 * l'écart. Le mouvement garde ainsi la même vitesse à 60 ou à 120 images par seconde. À moins de
 * `rest` de l'arrivée, il s'arrête.
 */
export function approach(
  value: number,
  target: number,
  elapsed: number,
  time: number,
  rest = 0.0008,
): number {
  const gap = target - value;
  return Math.abs(gap) < rest ? target : value + gap * (1 - Math.exp(-elapsed / time));
}
