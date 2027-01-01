/** Lecture des listes de parcelles (« n° 323 et 328 », « AB 12, 13 et 14 », « AM n°346 et AN n°12 »). */

/** Unités qui font d'un nombre une mesure ou un prix. */
export const UNIT =
  "(?:m[2²]?|metres?|km|ha|hectares?|ares?|ca|centiares?|€|eur|euros?|%|min(?:utes?)?)";
export const NUMBER_MARK = "n(?:(?:umero|o|°|º)s?)?\\.?\\s*";

export type ParcelReference = { prefix: string | null; section: string; number: string };

const LIST_ITEM = new RegExp(
  `\\s*(?<link>[,;&@-])?\\s*(?<and>et\\s+)?(?<word>sections?\\s+)?(?:(?<prefix>[0-9]{3})\\s+(?=[a-z]))?(?:(?<section>[a-z]{1,2})\\s*)??(?<mark>n(?:umero|o|°|º)s?\\.?\\s*)?(?<number>0[0-9]{3}|[1-9][0-9]{0,3})(?![a-z0-9])`,
  "iy",
);
/** Deux lettres et un nombre qui ne sont pas une section : mot de liaison ou nom de route. */
const NOT_A_SECTION = /^(?:au|de|du|en|et|la|le|no|ou|un|cd|rd|rn)$/i;
/** Plus longue suite « n° 12 à 45 » lue comme une plage de parcelles. */
const MAX_RANGE = 40;

const MEASURE = `\\d{1,3}(?:[ .]?\\d{3})*(?:[.,]\\d+)?\\s?(?:${UNIT}(?![a-z0-9])|a\\b)`;
/** Ce qui peut suivre directement le dernier numéro d'une liste. */
const AFTER_LIST =
  "pour|sise?s?|situee?s?|lieu-?\\s?dit|formant|soit|d.une? (?:contenance|superficie|surface)|de (?:la )?(?:contenance|superficie)|(?:de|du|sur) (?:la |ladite |cette |le )?(?:commune|cadastre)|et (?:une?|des|les?|la|du|l)";
/** Ce qui peut la suivre après une virgule. */
const AFTER_COMMA =
  "maison|appartement|terrain|immeuble|batiment|ensemble|propriete|comprenant|consistant|avec|dans|lots?|commune|[TF]\\d|(?:RD|RN|CD|D|N) ?\\d";
const LIST_END = new RegExp(
  `^\\s*(?:$|[;:)(]|\\.(?!\\d)|@\\s+[a-z]|(?:,\\s*|-\\s+)?(?:${AFTER_LIST})\\b|(?:,|-)\\s+(?:(?:${AFTER_COMMA})\\b|\\d{5}(?!\\d)|${MEASURE}))`,
  "i",
);
/** « n° 12 et 13, 10 rue Foch » : le « et » a déjà fermé la liste, la suite n'en fait pas partie. */
const AFTER_CLOSED_LIST = /^(?:,|\s-)\s+\d/;

type ListItem = { references: ParcelReference[]; end: number; closing: boolean };

/**
 * Les références qui continuent la liste ouverte par `first`, qui finit à `start`. Un nombre peut être une
 * contenance, un prix, un numéro de rue, un étage : il n'est gardé que si la suite du texte ferme bien la
 * liste. Dans le doute, la liste s'arrête avant lui.
 */
export function referencesListedAfter(
  text: string,
  start: number,
  first: ParcelReference,
): ParcelReference[] {
  const items: ListItem[] = [];
  let last = first;
  let position = start;
  let spacesOnly = true;
  while (true) {
    LIST_ITEM.lastIndex = position;
    const match = LIST_ITEM.exec(text);
    if (!match) break;
    const groups = match.groups as Record<string, string | undefined> & { number: string };
    const { link, and, mark, number } = groups;
    const linked = Boolean(link || and);
    spacesOnly &&= !linked;
    if (groups.section ? !continuesWithSection(groups, last) : groups.prefix || groups.word) break;
    if (!groups.section && !mark && !linked && !(spacesOnly && spacedNumbers(last.number, number)))
      break;
    // « - 2019 » : une année, sauf dans une liste de numéros de cette taille.
    if (!mark && /^(?:19|20)\d\d$/.test(number) && last.number.length < 4) break;

    const next: ParcelReference = groups.section
      ? { prefix: groups.prefix ?? null, section: groups.section.toUpperCase(), number }
      : { ...last, number };
    const references = link === "@" && !groups.section ? rangeBetween(last, next) : [next];
    if (!references) break;
    position = match.index + match[0].length;
    items.push({ references, end: position, closing: Boolean(and) || link === "&" });
    last = next;
  }
  while (items.length && !endsList(text, items.at(-1)!)) items.pop();
  return items.flatMap((item) => item.references);
}

function endsList(text: string, { end, closing }: ListItem): boolean {
  const rest = text.slice(end);
  return LIST_END.test(rest) || (closing && AFTER_CLOSED_LIST.test(rest));
}

function continuesWithSection(
  { link, and, word, section = "", mark, number = "" }: Record<string, string | undefined>,
  last: ParcelReference,
): boolean {
  if (mark || word) return true;
  if (section !== section.toUpperCase() || NOT_A_SECTION.test(section)) return false;
  if (section.length > 1) return true;
  // « T5 » : un logement ; « D 910 », « N 20 » : une route ; « 12 A 15 » : une plage ou une section, on ne
  // sait pas ; « AB 12, B 4 » : un bâtiment ou une section, on ne sait pas.
  if (/^[TF]$/.test(section) && number.length === 1) return false;
  if (/^[DN]$/.test(section) && section !== last.section) return false;
  return Boolean(link || and) && last.section.length === 1;
}

/** « 346 349 352 » est une liste ; « 1 250 » et « 12 450 » peuvent être un seul nombre. */
function spacedNumbers(previous: string, number: string): boolean {
  return previous.length > 1 && number.length > 1 && !(previous.length < 3 && number.length === 3);
}

function rangeBetween(from: ParcelReference, to: ParcelReference): ParcelReference[] | null {
  const first = Number.parseInt(from.number, 10);
  const count = Number(to.number) - first;
  if (count <= 0 || count > MAX_RANGE) return null;
  return Array.from({ length: count }, (_, index) =>
    index === count - 1 ? to : { ...to, number: String(first + index + 1) },
  );
}
