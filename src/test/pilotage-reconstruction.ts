import { MASKED_COUNT, PILOTAGE_MASK_BELOW, type LinkedGroup } from "@/lib/pilotage-masking";

/**
 * Tentative de reconstitution. L'attaquant connaît les liens entre les valeurs (sommes exactes, inclusions
 * dont le reste, non renvoyé, est positif ou nul, ligne exacte d'une autre carte) et les valeurs renvoyées.
 * Il sait qu'une valeur masquée en premier vaut de 0 à 4 et qu'une valeur masquée en second vaut 5 ou plus,
 * sans savoir laquelle est laquelle : il essaie les deux pour chacune, sauf les combinaisons impossibles
 * (une valeur n'est masquée en second que si une autre du même groupe l'a été en premier, ou, pour le
 * total d'une inclusion, à cause du reste non renvoyé), resserre les bornes des inconnues par les
 * équations et garde l'union de ce qui reste possible. Deux groupes partagent au plus une valeur et ne
 * forment pas de cycle : ce resserrement donne alors exactement les valeurs possibles. Une fuite est une
 * valeur masquée, ou un reste, dont la seule valeur possible va de 1 à 4.
 */
type Returned = Record<string, number | typeof MASKED_COUNT | null>;
type Equation = { terms: Array<[string, 1 | -1]>; constant: number };
type Bounds = Map<string, [number, number]>;

/** Une équation par groupe : total - parts (- reste) = 0, ou parts = la ligne exacte d'une autre carte. */
function equations<K extends string>(
  groups: readonly LinkedGroup<K>[],
  returned: Returned,
  external: number | null,
): Equation[] {
  return groups.map((group) => {
    if (group.total == null && external == null) throw new Error("external line missing");
    const all: Array<[string, 1 | -1]> = [
      ...group.parts.map((part): [string, 1 | -1] => [part, -1]),
      ...(group.exact ? [] : [[`rest:${group.total}`, -1] as [string, 1 | -1]]),
      ...(group.total == null ? [] : [[group.total, 1] as [string, 1 | -1]]),
    ];
    let constant = group.total == null ? -external! : 0;
    const terms: Array<[string, 1 | -1]> = [];
    for (const [key, coefficient] of all) {
      const value = returned[key];
      if (typeof value === "number") constant -= coefficient * value;
      else terms.push([key, coefficient]);
    }
    return { terms, constant };
  });
}

/** Resserre les bornes jusqu'à ce que plus rien ne change ; `null` si elles se contredisent. */
function tighten(system: Equation[], start: Bounds): Bounds | null {
  const bounds = new Map(start);
  for (let pass = 0; pass < 1_000; pass += 1) {
    let changed = false;
    for (const { terms, constant } of system) {
      if (terms.length === 0 && constant !== 0) return null;
      for (const [key, coefficient] of terms) {
        // coefficient × key = constant - les autres termes.
        let low = constant;
        let high = constant;
        for (const [other, sign] of terms) {
          if (other === key) continue;
          const [otherLow, otherHigh] = bounds.get(other)!;
          low -= sign > 0 ? otherHigh : -otherLow;
          high -= sign > 0 ? otherLow : -otherHigh;
        }
        const [keyLow, keyHigh] = bounds.get(key)!;
        const next: [number, number] =
          coefficient > 0
            ? [Math.max(keyLow, low), Math.min(keyHigh, high)]
            : [Math.max(keyLow, -high), Math.min(keyHigh, -low)];
        if (next[0] > next[1]) return null;
        if (next[0] !== keyLow || next[1] !== keyHigh) {
          bounds.set(key, next);
          changed = true;
        }
      }
    }
    if (!changed) return bounds;
  }
  throw new Error("bounds did not settle");
}

/** Les équations regroupées par inconnues partagées : chaque paquet s'essaie à part. */
function components(system: Equation[]): Equation[][] {
  const packs: Array<{ keys: Set<string>; system: Equation[] }> = [];
  for (const equation of system) {
    const pack = { keys: new Set(equation.terms.map(([key]) => key)), system: [equation] };
    for (const other of [...packs]) {
      if (![...other.keys].some((key) => pack.keys.has(key))) continue;
      other.keys.forEach((key) => pack.keys.add(key));
      pack.system.push(...other.system);
      packs.splice(packs.indexOf(other), 1);
    }
    packs.push(pack);
  }
  return packs.map((pack) => pack.system);
}

export function leaks<K extends string>(
  groups: readonly LinkedGroup<K>[],
  returned: Returned,
  external: number | null,
): string[] {
  const possible: Bounds = new Map();
  for (const system of components(equations(groups, returned, external))) {
    const keys = [...new Set(system.flatMap((equation) => equation.terms.map(([key]) => key)))];
    const masked = keys.filter((key) => !key.startsWith("rest:"));
    let feasible = 0;
    for (let classes = 0; classes < 2 ** masked.length; classes += 1) {
      const second = (key: string) => ((classes >> masked.indexOf(key)) & 1) === 1;
      const first = (key: string) => masked.includes(key) && !second(key);
      const possibleClasses = masked.every(
        (key) =>
          !second(key) ||
          groups.some((group) => {
            const members: readonly string[] =
              group.total == null ? group.parts : [...group.parts, group.total];
            if (!members.includes(key)) return false;
            if (!group.exact && group.total === key) return true;
            return members.some((other) => other !== key && first(other));
          }),
      );
      if (!possibleClasses) continue;
      const start: Bounds = new Map(
        keys.map((key): [string, [number, number]] => {
          if (key.startsWith("rest:")) return [key, [0, Infinity]];
          return [
            key,
            second(key) ? [PILOTAGE_MASK_BELOW, Infinity] : [0, PILOTAGE_MASK_BELOW - 1],
          ];
        }),
      );
      const bounds = tighten(system, start);
      if (!bounds) continue;
      feasible += 1;
      for (const [key, [low, high]] of bounds) {
        const seen = possible.get(key);
        possible.set(key, seen ? [Math.min(seen[0], low), Math.max(seen[1], high)] : [low, high]);
      }
    }
    // Les vraies valeurs sont toujours possibles : sinon, c'est le modèle de l'attaquant qui est faux.
    if (feasible === 0) throw new Error(`no possible values for ${keys.join(", ")}`);
  }
  return [...possible]
    .filter(([, [low, high]]) => low === high && low >= 1 && low < PILOTAGE_MASK_BELOW)
    .map(([key]) => key);
}

/** Générateur pseudo-aléatoire reproductible (mulberry32). */
export function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Beaucoup de petits nombres et de zéros, quelques grands : le cas des premiers mois. */
export function smallCount(next: () => number): number {
  const draw = next();
  if (draw < 0.3) return 0;
  if (draw < 0.6) return 1 + Math.floor(next() * 4);
  if (draw < 0.85) return 5 + Math.floor(next() * 8);
  return 13 + Math.floor(next() * 40);
}
