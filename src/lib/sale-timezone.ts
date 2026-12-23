/**
 * Fuseau du lieu d'une vente d'outre-mer : son heure s'affiche comme sur place, pas à l'heure de Paris.
 * `undefined` veut dire Paris : la métropole, et les ventes enregistrées sans fuseau (elles gardent
 * l'heure de Paris jusqu'à leur relecture). Il n'est jamais déduit du département.
 *
 * Aucun import ici : `format/dates.ts` et `seo.ts` lisent ce module, et un import de plus alourdit le
 * JavaScript de toutes les pages.
 */

const knownZones = new Map<string, boolean>();

function isKnownZone(name: string): boolean {
  let known = knownZones.get(name);
  if (known === undefined) {
    try {
      new Intl.DateTimeFormat("fr-FR", { timeZone: name });
      known = true;
    } catch {
      known = false;
    }
    knownZones.set(name, known);
  }
  return known;
}

/** Un fuseau enregistré (`America/Cayenne`) ; `undefined` s'il manque, s'il est inconnu ou si c'est Paris. */
export function readTimeZone(value: unknown): string | undefined {
  return typeof value === "string" && value !== "Europe/Paris" && isKnownZone(value)
    ? value
    : undefined;
}

/** Ligne de vente qui peut porter son fuseau ; `withSaleTimeZones` le pose sur les lectures publiques. */
export type TimeZoneCarrier = { sale_procedure?: Record<string, unknown> | null };

/** Fuseau enregistré avec la vente (`sale_procedure.sale_timezone`). */
export function saleTimeZone(sale: TimeZoneCarrier | null | undefined): string | undefined {
  return readTimeZone(sale?.sale_procedure?.sale_timezone);
}

/** Un instant écrit avec le décalage d'un lieu (`2027-01-14T20:00:00-04:00`), donc avec une vraie heure. */
const LOCAL_OFFSET = /T.*[+-](?!00:?00$)\d{2}:?\d{2}$/;

/**
 * Date de vente sans heure : la base l'enregistre à minuit UTC. Une clôture d'outre-mer peut tomber
 * vraiment à cet instant (20 h en Martinique) : `saleEndDate` l'écrit alors avec le décalage du lieu.
 */
export function isDayOnly(value: Date | string): boolean {
  return (
    new Date(value).getTime() % 86_400_000 === 0 &&
    !(typeof value === "string" && LOCAL_OFFSET.test(value))
  );
}

const ZONED_TIME = /T.*(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * Deux dates de vente égales : même texte, ou même instant écrit avec deux décalages
 * (`2027-01-14T20:00:00-04:00` et `2027-01-15T00:00:00+00:00`). Un jour seul ou un texte illisible n'est
 * égal qu'à lui-même.
 */
export function isSameSaleDate(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || !ZONED_TIME.test(a) || !ZONED_TIME.test(b)) return false;
  return Date.parse(a) === Date.parse(b);
}

/**
 * Fuseau dans lequel écrire cette date : celui du lieu, sinon Paris. Un jour sans heure (`isDayOnly`) se
 * lit à Paris, où il reste ce jour ; lu aux Antilles il deviendrait la veille.
 */
export function clockZone(value: Date | string, timeZone: string | undefined): string {
  return timeZone && !isDayOnly(value) ? timeZone : "Europe/Paris";
}

/**
 * Ce qui suit l'heure d'une vente d'outre-mer à l'écran : elle est celle du lieu, pas celle de Paris. Vide
 * en métropole et pour un jour sans heure.
 */
export function localTimeNote(
  value: string | null | undefined,
  timeZone: string | undefined,
): string {
  const timed = value && Number.isFinite(Date.parse(value)) && !isDayOnly(value);
  return timed && timeZone ? " (heure locale)" : "";
}
