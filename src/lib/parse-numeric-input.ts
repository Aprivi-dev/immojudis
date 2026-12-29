/**
 * Lecture unique des nombres saisis au clavier. Les espaces (insécables compris) et l'unité du champ
 * sont ignorés ; toute autre unité est refusée. Un point ou une virgule suivi de trois chiffres ne se
 * lit pas partout pareil :
 *
 * - `amount` (euros) : un montant n'a pas plus de deux décimales, « 1.500 » est donc mille cinq cents ;
 * - `rate` (taux, durée, note) : ces nombres n'atteignent pas le millier, « 5.807 » est donc une décimale ;
 * - `surface` : « 1.500 m² » peut être un terrain ou une faute de frappe, il est refusé ; la virgule y
 *   reste décimale (« 62,125 ») ;
 * - `quantity` : lue comme une surface, avec son propre message.
 */
export type NumericKind = "amount" | "rate" | "surface" | "quantity";

const AREA_UNIT = /(m[²2]?|M[²2])$/;
/** Pour chaque type : son unité, puis le début et l'exemple du message « illisible ». */
const KINDS: Record<NumericKind, [unit: RegExp, unreadable: string, example: string]> = {
  amount: [/(€|euros?|eur)(\/(m[²2]|mois|an))?$/i, "Montant illisible : écrivez-le", "150 000"],
  rate: [/(%(\/an)?|mois|ans?|km)$/i, "Nombre illisible : écrivez-le", "4,5"],
  surface: [AREA_UNIT, "Surface illisible : écrivez-la", "62,5 ou 1 500"],
  quantity: [AREA_UNIT, "Quantité illisible : écrivez-la", "12,5 ou 1 500"],
};

/** Des milliers séparés (« 1.250.000 »), puis au plus une partie décimale écrite avec l'autre signe. */
const THOUSANDS = /^[1-9]\d{0,2}([.,])\d{3}(\1\d{3})*((?!\1)[.,]\d+)?$/;

/** Le nombre saisi (négatif compris) ; `null` si le champ est vide, `undefined` si la saisie est illisible. */
export function readNumericInput(raw: string, kind: NumericKind): number | null | undefined {
  const compact = raw.replace(/\s/g, "").replace(/^[−–]/, "-");
  if (!compact) return null;
  // « k » et « M » multiplient un montant ; « m » minuscule reste un mètre, donc refusé.
  const [, sign, digits, suffix] =
    /^(-?)(\d*(?:[.,]\d+)*)[.,]?([kKM]?)$/.exec(compact.replace(KINDS[kind][0], "")) ?? [];
  if (!digits || (suffix && kind !== "amount")) return undefined;
  const euros = kind === "amount" && !suffix;
  const groups = THOUSANDS.exec(digits);
  const oneSeparator = groups && !groups[2] && !groups[3];
  if (oneSeparator && groups[1] === "." && !euros && kind !== "rate") return undefined;
  const plain = groups && (euros || !oneSeparator) ? digits.replaceAll(groups[1], "") : digits;
  if (euros && /[.,]\d{3}/.test(plain)) return undefined;
  let value = Number(plain.replace(",", "."));
  // Au centime : « 2,3 M » ne doit pas valoir 2 299 999,9999…
  if (suffix) value = Math.round(value * (suffix === "M" ? 1e8 : 1e5)) / 100;
  if (!Number.isFinite(value)) return undefined;
  return sign ? -value : value;
}

/** Nombre saisi ; `null` si le champ est vide ou la saisie illisible, pour qui a déjà affiché l'erreur. */
export function parseNumericInput(raw: string, kind: NumericKind = "amount"): number | null {
  return readNumericInput(raw, kind) ?? null;
}

/**
 * Plus grand montant qu'un champ accepte, sauf limite propre au champ : aucune vente n'en approche. Un montant
 * déjà enregistré au-dessus se lit toujours : seule une nouvelle saisie est refusée.
 */
export const MAX_AMOUNT_EUR = 1_000_000_000;

export type NumericLimits = { min?: number; max?: number; unit?: string };

/** Ce qu'il faut dire sous le champ, ou `null` quand la saisie est vide ou lisible et dans les limites. */
export function numericInputError(
  raw: string,
  kind: NumericKind,
  {
    min = 0,
    max = kind === "amount" ? MAX_AMOUNT_EUR : Infinity,
    unit = kind === "amount" ? "€" : undefined,
  }: NumericLimits = {},
): string | null {
  const value = readNumericInput(raw, kind);
  if (value === undefined) {
    const [, unreadable, example] = KINDS[kind];
    return `${unreadable} en chiffres, par exemple ${example}.`;
  }
  if (value === null || (value >= min && value <= max)) return null;
  const limit = (value < min ? min : max).toLocaleString("fr-FR");
  return `${limit}${unit ? `\u00a0${unit}` : ""} au ${value < min ? "minimum" : "maximum"}.`;
}

/** Un nombre à écrire dans un champ : virgule décimale, comme on le tape. */
export function formatNumericInput(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? "" : String(value).replace(".", ",");
}
