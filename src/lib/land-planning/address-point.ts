import { normaliseComparable } from "./helpers";

/** Abréviations d'adresse, écrites en toutes lettres par la Base Adresse Nationale. */
const ABBREVIATIONS: Record<string, string> = {
  all: "allee",
  av: "avenue",
  bd: "boulevard",
  bld: "boulevard",
  bvd: "boulevard",
  ch: "chemin",
  dr: "docteur",
  fg: "faubourg",
  gal: "general",
  imp: "impasse",
  mal: "marechal",
  pl: "place",
  rte: "route",
  st: "saint",
  ste: "sainte",
};
const LINKING_WORDS = new Set(["a", "au", "aux", "d", "de", "des", "du", "en", "l", "la", "le"]);
const NUMBER = /^(\d{1,4})([a-z]*)$/;
const NUMBER_SUFFIX = /^(?:bis|ter|quater|quinquies|[a-z])$/;

function words(value: unknown): string[] {
  return normaliseComparable(value)
    .split(" ")
    .filter(Boolean)
    .map((word) => ABBREVIATIONS[word] ?? word);
}

/** « 12 bis », « 12bis » et « 12B » (écriture de la Base Adresse Nationale) : « 12b ». */
function comparableNumber(number: string, suffix = ""): string {
  return `${Number(number)}${suffix.charAt(0)}`;
}

/** Index du premier mot de la voie dans l'adresse, mots de liaison ignorés ; -1 si elle n'y est pas. */
function streetIndex(address: string[], street: string[]): number {
  const wanted = street.filter((word) => !LINKING_WORDS.has(word));
  if (!wanted.length) return -1;
  return address.findIndex((word, start) => {
    if (word !== wanted[0]) return false;
    const rest = address.slice(start).filter((candidate) => !LINKING_WORDS.has(candidate));
    return wanted.every((expected, index) => rest[index] === expected);
  });
}

/** Le numéro écrit juste avant la voie ; `null` sans numéro, ou quand plusieurs numéros sont reliés. */
function numberBefore(address: string[], street: number): string | null {
  let index = street - 1;
  while (LINKING_WORDS.has(address[index] ?? "") && address[index] !== "a" && index > 0) index -= 1;
  let suffix = "";
  if (NUMBER_SUFFIX.test(address[index] ?? "")) {
    suffix = address[index]!;
    index -= 1;
  }
  const number = NUMBER.exec(address[index] ?? "");
  if (!number) return null;
  const severalNumbers =
    /^(?:a|et|ou)$/.test(address[index - 1] ?? "") && /^\d/.test(address[index - 2] ?? "");
  return severalNumbers ? null : comparableNumber(number[1]!, number[2] || suffix);
}

/**
 * Vrai si le résultat de géocodage est l'adresse demandée elle-même : même voie et même numéro, bis et
 * ter compris. Le point d'une rue, d'un lieu-dit ou d'un autre numéro ne désigne pas le bien.
 */
export function isRequestedAddress(
  address: unknown,
  found: { kind: string | null; houseNumber: string | null; street: string | null },
): boolean {
  if (found.kind !== "housenumber") return false;
  const number = /^(\d+)\s*([a-z]*)$/i.exec(found.houseNumber?.trim() ?? "");
  if (!number) return false;
  const requested = words(address);
  const street = streetIndex(requested, words(found.street));
  return (
    street > 0 &&
    numberBefore(requested, street) === comparableNumber(number[1]!, number[2]!.toLowerCase())
  );
}
