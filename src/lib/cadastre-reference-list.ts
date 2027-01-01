/** Lecture des listes de parcelles (« n° 323 et 328 », « AB 12, 13 et 14 », « AM n°346 et AN n°12 »). */

/** Unités qui font d'un nombre une mesure ou un prix. */
export const UNIT =
  "(?:m[2²]?|metres?|km|ha|hectares?|ares?|ca|centiares?|€|eur|euros?|%|min(?:utes?)?)";
export const NUMBER_MARK = "n(?:(?:umero|o|°|º)s?)?\\.?\\s*";

export type ParcelReference = { prefix: string | null; section: string; number: string };

const LIST_ITEM = new RegExp(
  `\\s*(?<link>[,;&@-])?\\s*(?<and>et\\s+)?(?:(?:les?|la|du|des)\\s+(?:parcelles?\\s+)?(?=n(?:umero|o|°|º)))?(?<word>sections?\\s+)?(?:(?<prefix>[0-9]{3})\\s+(?=[a-z]))?(?:(?<section>[a-z]{1,2})\\s*)??(?<mark>n(?:umero|o|°|º)s?\\.?\\s*)?(?<number>0[0-9]{3}|[1-9][0-9]{0,3})(?![a-z0-9])`,
  "iy",
);
/** Deux lettres et un nombre qui ne sont pas une section : mot de liaison ou nom de route. */
const NOT_A_SECTION = /^(?:au|de|du|en|et|la|le|no|ou|un|cd|rd|rn)$/i;
/** Plus longue suite « n° 12 à 45 » lue comme une plage de parcelles. */
const MAX_RANGE = 40;

const MEASURE = `\\d{1,3}(?:[ .]?\\d{3})*(?:[.,]\\d+)?\\s?(?:${UNIT}(?![a-z0-9])|a\\b)`;
/** Ce qui peut suivre directement le dernier numéro d'une liste. */
const AFTER_LIST =
  "pour|sise?s?|situee?s?|formant|soit|le tout|l ensemble|d.une? (?:contenance|superficie|surface)|de (?:la )?(?:contenance|superficie)|(?:de|du|sur) (?:la |ladite |cette |le )?(?:commune|cadastre)|et (?:une?|des|les?|la|du|l)";
/** Ce qui peut la suivre après une virgule. */
const AFTER_COMMA =
  "maison|appartement|terrain|immeuble|batiment|ensemble|propriete|comprenant|consistant|avec|dans|lots?|commune|[TF]\\d|(?:RD|RN|CD|D|N) ?\\d";
const LIST_END = new RegExp(
  `^\\s*(?:$|;|:(?!\\s*\\d)|\\((?=\\s*(?:lots?\\b|(?:pour|contenance|superficie|surface)\\b|d.une?\\b|${MEASURE}))|@\\s+[a-z]|(?:,\\s*|-\\s+)?(?:${AFTER_LIST})\\b|(?:,|-)\\s+(?:(?:lieu-?\\s?dit|${AFTER_COMMA})\\b|\\d{5}(?!\\d)|${MEASURE}))`,
  "i",
);
/** « AB 12 - 3. Occupation » : le point d'un titre numéroté, pas celui d'une fin de phrase. */
const SENTENCE_END = /^\s*\.(?!\d)/;
/** « AB 12 et 13 lieudit Le Bourg », mais « AB 12, 10 lieudit Le Bourg » est peut-être une adresse. */
const PLACE_NAME = /^\s*lieu-?\s?dit\b/i;
/** « n° 12 et 13, 10 rue Foch » : le « et » a déjà fermé la liste, la suite n'en fait pas partie. */
const AFTER_CLOSED_LIST = /^(?:,|\s-)\s+\d/;

/**
 * La contenance écrite entre deux références : « AB 12 pour 5a 20ca, AB 13 », « n° 12 (520 m²) et n° 13 ».
 */
const AREA_BETWEEN = new RegExp(
  "\\s*,?\\s*\\(?\\s*(?:(?:pour|d.une|de|la|une|contenance|superficie|surface|cadastrale|environ)\\s+)*" +
    "(?:\\d[\\d .]*(?:,\\d+)?\\s?(?:hectares?|ha|ares?|a|centiares?|ca|m[2²]?)(?![a-z0-9])\\s*)+\\)?(?=\\s*(?:[,;&-]|et\\b))",
  "iy",
);

type ListItem = {
  references: ParcelReference[];
  end: number;
  /** « et 13 » : ce lien annonce le dernier élément. */
  closing: boolean;
  dash: boolean;
};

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
    AREA_BETWEEN.lastIndex = position;
    const area = AREA_BETWEEN.exec(text);
    LIST_ITEM.lastIndex = position + (area?.[0].length ?? 0);
    const match = LIST_ITEM.exec(text);
    if (!match) break;
    const groups = match.groups as Record<string, string | undefined> & { number: string };
    const { link, and, mark, number } = groups;
    // Après une contenance ou un point-virgule (« 1) … ; 2) … »), seule une référence écrite en entier continue.
    if ((area || link === ";") && !mark && !groups.section) break;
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
    items.push({
      references,
      end: position,
      closing: Boolean(and) || link === "&",
      dash: link === "-",
    });
    last = next;
  }
  while (items.length && !endsList(text, items.at(-1)!)) items.pop();
  return items.flatMap((item) => item.references);
}

function endsList(text: string, { end, closing, dash }: ListItem): boolean {
  const rest = text.slice(end);
  return (
    LIST_END.test(rest) ||
    closesParenthesis(text, end) ||
    (!dash && SENTENCE_END.test(rest)) ||
    (closing && (AFTER_CLOSED_LIST.test(rest) || PLACE_NAME.test(rest)))
  );
}

/** « (AB 12 et 13) avec jardin » ferme une parenthèse ; « ; 2) Terrain » numérote un paragraphe. */
function closesParenthesis(text: string, end: number): boolean {
  const before = text.slice(0, end);
  return /^\s*\)/.test(text.slice(end)) && before.lastIndexOf("(") > before.lastIndexOf(")");
}

function continuesWithSection(
  { link, and, word, section = "", mark, number = "" }: Record<string, string | undefined>,
  last: ParcelReference,
): boolean {
  if (word) return true;
  if (NOT_A_SECTION.test(section)) return false;
  if (mark) return true;
  if (section !== section.toUpperCase()) return false;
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
