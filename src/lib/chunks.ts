/** Taille d'un paquet (sûre pour un filtre `in`). */
export const IN_CHUNK = 100;

/** Découpe une liste en paquets (`IN_CHUNK` par défaut). */
export function chunks<T>(values: readonly T[], size = IN_CHUNK): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < values.length; start += size) {
    result.push(values.slice(start, start + size));
  }
  return result;
}
