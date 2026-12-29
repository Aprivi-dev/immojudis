import { arrondissementNumber, communeLookupName } from "@/lib/commune-lookup-name";
import {
  ARRONDISSEMENT_CITIES,
  arrondissementPostalCode,
  splitWrittenDepartment,
} from "@/lib/department-code";
import { labelFingerprint } from "@/lib/label-fingerprint";
import { normalizeCommuneName } from "@/lib/commune-names";
import { normalizePostalCode } from "@/lib/postal-codes";
import { arrondissementCode } from "@/lib/sale-commune-code";

export type CommuneLabel = {
  /** Nom de recherche de la commune (`communeLookupName`). */
  name: string;
  /** Code postal écrit dans le libellé (« 69003 Lyon », « Paris (75012) »). */
  postalCode: string | null;
  /**
   * Codes INSEE des arrondissements que disent le code postal, puis le numéro écrit : deux quand ils se
   * contredisent, aucun pour la commune entière et pour toutes les autres.
   */
  arrondissements: string[];
  /** Le libellé nomme un arrondissement qui n'existe pas (« Lyon 12 »). */
  unknownArrondissement: boolean;
};

function withoutPostalCode(label: string): string {
  return label.replace(/\(?\b\d{2} ?\d{3}\b\)?/g, " ");
}

/** Les écritures que lit la collecte : « 2nd » devient « 2e », « Arrdt » disparaît, les espaces se réduisent. */
function collectedSpelling(text: string): string {
  return text
    .replace(/(\d)\s?nde?\b/gi, "$1e")
    .replace(/\b(?:arrdt|ardt|arrond|arrondissement|arr)\b\.?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function communeName(label: string): string {
  return communeLookupName(collectedSpelling(withoutPostalCode(label)));
}

/**
 * Ce qui dit l'arrondissement dans un libellé : « Paris (12e) » se lit « Paris 12e ». Un département entre parenthèses
 * (« Marseille (13) ») y reste, et n'est donc pas pris pour un numéro.
 */
function arrondissementText(label: string): string {
  const text = withoutPostalCode(label);
  return collectedSpelling(
    splitWrittenDepartment(text).department ? text : text.replace(/\(([^()]*)\)\s*$/, " $1"),
  );
}

/**
 * « Paris (12e) » : la ville et le code postal de cet arrondissement ; `null` pour tout autre texte, dont ceux
 * qui en nomment plusieurs (« Paris (16e et 17e) ») ou disent autre chose (« Paris (2e étage) »).
 */
export function splitWrittenArrondissement(
  text: string,
): { city: string; postalCode: string } | null {
  const name = /^(.*)\([^()]*\)\s*$/.exec(text)?.[1].trim() ?? "";
  const key = labelFingerprint(name);
  const city = ARRONDISSEMENT_CITIES[key];
  if (!city || communeName(text) !== key || (text.match(/\d+/g) ?? []).length > 1) return null;
  const number = arrondissementNumber(arrondissementText(text));
  const postalCode = number === null ? null : arrondissementPostalCode(city, number);
  return postalCode ? { city: name, postalCode } : null;
}

/**
 * Ce que dit le libellé d'une ville. En plus des écritures que lit la collecte (`commune-lookup-name.ts`) :
 * un code postal dans le libellé, « Arrdt », « 2nd », « Paris (12) », et le numéro d'un Cedex (« Paris Cedex 12 »).
 */
export function readCommuneLabel(
  label: string | null | undefined,
  salePostalCode?: string | null,
): CommuneLabel {
  const written = normalizePostalCode(/\b\d{2} ?\d{3}\b/.exec(label ?? "")?.[0]) || null;
  const name = communeName(label ?? "");
  const city = ARRONDISSEMENT_CITIES[name];
  if (!city) {
    return { name, postalCode: written, arrondissements: [], unknownArrondissement: false };
  }
  const text = arrondissementText(label ?? "");
  const cedex = /\bcedex (\d{1,2})\b/i.exec(text);
  const number = arrondissementNumber(text);
  const named = number ?? (cedex ? Number(cedex[1]) : null);
  const namedPostalCode = named === null ? null : arrondissementPostalCode(city, named);
  const [namedCode, ...postalCodes] = [namedPostalCode, salePostalCode, written].map((code) => {
    const arrondissement = arrondissementCode(city.insee, normalizePostalCode(code));
    return arrondissement === city.insee ? null : arrondissement;
  });
  return {
    name,
    postalCode: written,
    arrondissements: [...new Set([...postalCodes, namedCode])].filter((code) => code !== null),
    // Un Cedex sans arrondissement de ce numéro (« Marseille Cedex 20 ») désigne la commune entière.
    unknownArrondissement: number !== null && namedCode === null,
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
    !wanted.unknownArrondissement &&
    (!wanted.arrondissements.length ||
      wanted.arrondissements.some((code) => actual.arrondissements.includes(code)))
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
