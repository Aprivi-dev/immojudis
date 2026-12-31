import { arrondissementNumber, communeLookupName } from "@/lib/commune-lookup-name";
import {
  ARRONDISSEMENT_CITIES,
  arrondissementPostalCode,
  type ArrondissementCity,
  cityKey,
} from "@/lib/department-code";
import { departmentFromPostalCode, normalizeCommuneName } from "@/lib/commune-names";
import {
  equivalentPostalCodes,
  normalizePostalCode,
  withoutPostalCodes,
  writtenPostalCodes,
} from "@/lib/postal-codes";
import { arrondissementCode } from "@/lib/sale-commune-code";

export type CommuneLabel = {
  /** Nom de recherche de la commune (`communeLookupName`). */
  name: string;
  /** Codes postaux écrits dans le libellé (« 69003 Lyon », « Paris (75011, 75012) »). */
  postalCodes: string[];
  /**
   * Numéros de tous les arrondissements que disent les codes postaux et le texte (« Paris (11e, 12e) »,
   * « 75012 Paris 11e ») ; aucun pour la commune entière et pour toutes les autres.
   */
  arrondissements: number[];
  /** Numéros écrits qui ne sont pas ceux d'un arrondissement de la ville (« Lyon 12 »). */
  unknownArrondissements: number[];
};

const ORDINAL = "(?: ?(?:er|ere|e|eme))";
const LISTED_ARRONDISSEMENTS = new RegExp(
  `\\b(\\d{1,2}${ORDINAL}?) (?:et|ou) (?=\\d{1,2}${ORDINAL}\\b)`,
  "gi",
);

/**
 * Les écritures que lit la collecte : « 2nd » devient « 2e », « Arrdt » disparaît, les accents aussi, les espaces
 * se réduisent, et « 11e et 12e » s'écrit « 11e, 12e ». Le second numéro doit porter son « e » : sans lui, ce peut
 * être le département (« Marseille 12e et 13 »).
 */
function collectedSpelling(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/(\d)\s?nde?\b/gi, "$1e")
    .replace(/\b(?:arrdt|ardt|arrond|arrondissement|arr)s?\b\.?/gi, " ")
    .replace(/\s+/g, " ")
    .replace(LISTED_ARRONDISSEMENTS, "$1, ")
    .trim();
}

const CEDEX_NUMBER = new RegExp(`\\bcedex (\\d{1,2})\\b(?!${ORDINAL}\\b)`);
/** Un quartier entre parenthèses (« Lyon 2e (Confluence) ») ; « (XIIe) » est un arrondissement. */
const QUARTER = /(?<=\S\s*)\((?!\s*[ivx]+(?:er|ere|e|eme)?\b)[^()\d]*\)/gi;
/** « (3) », ou « - 3 » en dernier ; pas « 11 - 12 », où rien ne dit lequel serait un lot. */
const LOT_NUMBER = /\(\s*\d{1,2}\s*\)|(?<![\d\s])\s+[-–—]\s*\d{1,2}\s*$/g;
const ARRONDISSEMENT = new RegExp(`\\b(?:\\d{1,2}|[ivx]{1,5})${ORDINAL}?\\b`, "g");

/**
 * Les numéros écrits après le nom d'une ville à arrondissements. Le département n'en est pas un quand il est seul
 * entre parenthèses (« Marseille (13) ») ou à côté d'un autre numéro (« Lyon 69 3e ») ; à Marseille, où le 13e
 * existe, seulement en dernier (« Marseille 8e 13 »). Un numéro de lot (`LOT_NUMBER`) ne compte qu'à défaut d'un
 * arrondissement (« Paris (12) »), écrit ou donné par le code postal (`located`). Le numéro d'un Cedex compte à
 * défaut d'un autre, et s'il existe : « Marseille Cedex 20 » est la commune entière.
 */
function writtenArrondissements(
  label: string,
  name: string,
  city: ArrondissementCity,
  located: boolean,
): number[] {
  const text = label.replace(`(${city.department})`, " ").replace(/\bcedex\s*\(/gi, "(");
  const mayBeArrondissement = arrondissementPostalCode(city, Number(city.department)) !== null;
  const numbersIn = (part: string) => {
    const words = normalizeCommuneName(collectedSpelling(part));
    const found = words.replace(CEDEX_NUMBER, " ").match(ARRONDISSEMENT) ?? [];
    return found
      .filter(
        (number, index) =>
          number !== city.department ||
          found.length === 1 ||
          (mayBeArrondissement && index < found.length - 1),
      )
      .map((number) => arrondissementNumber(`${name} ${number}`) ?? 0);
  };
  const outsideLot = numbersIn(text.replace(LOT_NUMBER, " "));
  const certain = located || outsideLot.some((number) => arrondissementPostalCode(city, number));
  const numbers = certain ? outsideLot : numbersIn(text);
  if (numbers.length) return numbers;
  const cedex = Number(CEDEX_NUMBER.exec(normalizeCommuneName(collectedSpelling(text)))?.[1]);
  return arrondissementPostalCode(city, cedex) ? [cedex] : [];
}

/** Le numéro de l'arrondissement que désigne un code postal ; aucun pour « 75000 » ou une autre ville. */
function arrondissementOfPostalCode(city: ArrondissementCity, postalCode: string): number[] {
  const known = arrondissementCode(city.insee, postalCode) !== city.insee;
  return known ? [Number(equivalentPostalCodes(postalCode)[0].slice(-2))] : [];
}

/**
 * Un code postal écrit convient à la commune : l'un des siens, ou le code général de son département
 * (« 75000 Paris »), que la liste officielle ne porte pas.
 */
export function postalCodeFits(postalCode: string, department: string, isOwn: boolean): boolean {
  return (
    isOwn || (postalCode.endsWith("000") && departmentFromPostalCode(postalCode) === department)
  );
}

/**
 * « Paris (12e) » : la ville et le code postal de cet arrondissement ; `null` pour tout autre texte, dont ceux
 * qui en nomment plusieurs (« Paris (16e et 17e) ») ou disent autre chose (« Paris (2e étage) »).
 */
export function splitWrittenArrondissement(
  text: string,
): { city: string; postalCode: string } | null {
  const place = /^(.*)\([^()]*\)\s*$/.exec(withoutPostalCodes(text))?.[1] ?? "";
  const { name, postalCodes, arrondissements, unknownArrondissements } = readCommuneLabel(text);
  const city = ARRONDISSEMENT_CITIES[name];
  if (!city || cityKey(place) !== name) return null;
  if (arrondissements.length !== 1 || unknownArrondissements.length) return null;
  const fits = (code: string) =>
    postalCodeFits(code, city.department, arrondissementOfPostalCode(city, code).length > 0);
  const postalCode = arrondissementPostalCode(city, arrondissements[0]);
  const [written] = new RegExp(name, "i").exec(place) ?? [];
  return written && postalCode && postalCodes.every(fits) ? { city: written, postalCode } : null;
}

/**
 * Ce que dit le libellé d'une ville. En plus des écritures que lit la collecte (`commune-lookup-name.ts`) :
 * un code postal dans le libellé, « Arrdt », « 2nd », « Paris (12) », et le numéro d'un Cedex (« Paris Cedex 12 »).
 * Un quartier et un numéro de lot, entre parenthèses ou entre crochets, ne font partie d'aucun nom de commune.
 */
export function readCommuneLabel(
  label: string | null | undefined,
  salePostalCode?: string | null,
): CommuneLabel {
  const written = (label ?? "").replaceAll("[", "(").replaceAll("]", ")");
  const postalCodes = writtenPostalCodes(written);
  const text = withoutPostalCodes(written).replace(QUARTER, " ");
  const name = communeLookupName(collectedSpelling(text.replace(LOT_NUMBER, " ")));
  const city = ARRONDISSEMENT_CITIES[name];
  if (!city) return { name, postalCodes, arrondissements: [], unknownArrondissements: [] };
  const fromPostalCodes = [normalizePostalCode(salePostalCode), ...postalCodes].flatMap((code) =>
    arrondissementOfPostalCode(city, code),
  );
  const numbers = writtenArrondissements(text, name, city, fromPostalCodes.length > 0);
  const exists = (number: number) => arrondissementPostalCode(city, number) !== null;
  return {
    name,
    postalCodes,
    arrondissements: [...new Set([...fromPostalCodes, ...numbers.filter(exists)])],
    unknownArrondissements: numbers.filter((number) => !exists(number)),
  };
}

/**
 * La vente est dans la commune demandée : « Lyon » couvre tous ses arrondissements, « Lyon 3e » celui-là
 * seul, et « St-Étienne » est « Saint-Étienne » (`normalizeCommuneName`). Les noms se comparent en
 * entier. Une vente dont l'arrondissement est inconnu n'est pas dans un arrondissement demandé ; si son code
 * postal et sa ville se contredisent, elle est dans les deux : l'alerte préfère en dire trop. Deux communes de
 * même nom se séparent par leur département, que l'appelant compare à part.
 */
export function isSaleInCommune(
  sale: { city: string | null; postal_code: string | null },
  wantedCity: string,
): boolean {
  if (sale.city && normalizeCommuneName(sale.city) === normalizeCommuneName(wantedCity))
    return true;
  const wanted = readCommuneLabel(wantedCity);
  const actual = readCommuneLabel(sale.city, sale.postal_code);
  return (
    wanted.name === actual.name &&
    !wanted.unknownArrondissements.length &&
    (!wanted.arrondissements.length ||
      wanted.arrondissements.some((number) => actual.arrondissements.includes(number)))
  );
}

/**
 * Le mot le plus long du nom d'une commune, hors « Saint » et « Sainte » : toutes les écritures que
 * `isSaleInCommune` accepte le contiennent. Sert à lire moins de ventes avant de comparer les noms.
 */
export function communeSearchWord(city: string): string {
  const words = readCommuneLabel(city).name.split(" ");
  const proper = words.filter((word) => !/^sainte?$/.test(word));
  return (proper.length ? proper : words).reduce((longest, word) =>
    word.length > longest.length ? word : longest,
  );
}
