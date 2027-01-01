import { NOT_A_STREET_NUMBER_BEFORE } from "../building-position";
import { fullStreetWord } from "../street-types";
import { normaliseComparable } from "./helpers";

const LINKING_WORDS = new Set(["a", "au", "aux", "d", "de", "des", "du", "en", "l", "la", "le"]);
const isLinking = (word: string | undefined) => word != null && LINKING_WORDS.has(word);
/** Une virgule, une parenthèse ou un tiret entre espaces : ce qui suit n'est plus le nom de la voie. */
const BREAK = ",";
const NUMBER = /^(\d{1,4})([a-z]*)$/;
const NUMBER_SUFFIX = /^(?:bis|ter|quater|quinquies|[a-z])$/;
const SUFFIX_LETTER: Record<string, string> = { bis: "b", ter: "t", quater: "q" };
const NOT_A_STREET_NUMBER = new RegExp(`^(?:${NOT_A_STREET_NUMBER_BEFORE})$`);

function words(value: string | null): string[] {
  return (value ?? "")
    .replace(/œ/gi, "oe")
    .split(/[,;()\n]|\s[-–—]\s/)
    .map((part) => normaliseComparable(part).split(" ").filter(Boolean).map(fullStreetWord))
    .flatMap((part, index) => (index ? [BREAK, ...part] : part));
}

/** « 12 bis », « 12bis » et « 12B » (écriture de la Base Adresse Nationale) : « 12b ». */
function comparableNumber(number: string, suffix = ""): string {
  return `${Number(number)}${SUFFIX_LETTER[suffix] ?? suffix}`;
}

/** Index du mot qui suit `expected` lu à partir de `start`, mots de liaison ignorés ; -1 s'il n'y est pas. */
function endOf(expected: string[], address: string[], start: number): number {
  let index = start;
  for (const word of expected.filter((candidate) => !isLinking(candidate))) {
    while (isLinking(address[index])) index += 1;
    if (address[index] !== word) return -1;
    index += 1;
  }
  return index === start ? -1 : index;
}

/** Où commence la voie dans l'adresse ; `null` si elle n'y est pas en entier, suivie de rien d'autre. */
function streetStart(address: string[], street: string[], city: string[]): number | null {
  for (let start = 0; start < address.length; start += 1) {
    // Le nom commence à son premier mot, article compris s'il en a un (« Le Bourg »).
    if (address[start] !== street[0]) continue;
    const end = endOf(street, address, start);
    if (end < 0) continue;
    const next = address[end];
    const complete = next == null || next === BREAK || /^\d{5}$/.test(next);
    if (complete || endOf(city, address, end) > 0) return start;
  }
  return null;
}

/** Le numéro écrit juste avant la voie ; `null` sans numéro, ou quand plusieurs numéros sont reliés. */
function numberBefore(address: string[], street: number): string | null {
  let index = street - 1;
  if (address[index] === BREAK) index -= 1;
  let suffix = "";
  if (NUMBER_SUFFIX.test(address[index] ?? "") && NUMBER.test(address[index - 1] ?? "")) {
    suffix = address[index]!;
    index -= 1;
  }
  const number = NUMBER.exec(address[index] ?? "");
  if (!number || NOT_A_STREET_NUMBER.test(address[index - 1] ?? "")) return null;
  const severalNumbers =
    /^(?:a|et|ou)$/.test(address[index - 1] ?? "") && /^\d/.test(address[index - 2] ?? "");
  return severalNumbers ? null : comparableNumber(number[1]!, number[2] || suffix);
}

/**
 * Vrai si le résultat de géocodage est l'adresse demandée elle-même : même voie en entier et même numéro,
 * bis et ter compris. Le point d'une rue, d'un lieu-dit ou d'un autre numéro ne désigne pas le bien.
 */
export function isRequestedAddress(
  address: string | null | undefined,
  found: {
    kind: string | null;
    houseNumber: string | null;
    street: string | null;
    city: string | null;
  },
): boolean {
  if (found.kind !== "housenumber") return false;
  const number = /^(\d+)\s*([a-z]*)$/i.exec(found.houseNumber?.trim() ?? "");
  if (!number) return false;
  const requested = words(address ?? null);
  const street = streetStart(requested, words(found.street), words(found.city));
  return (
    street != null &&
    numberBefore(requested, street) === comparableNumber(number[1]!, number[2]!.toLowerCase())
  );
}
