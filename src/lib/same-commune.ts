import { arrondissementNumber, communeLookupName } from "@/lib/commune-lookup-name";
import { splitWrittenDepartment } from "@/lib/department-code";
import { normalizeCommuneName } from "@/lib/commune-names";
import { normalizePostalCode } from "@/lib/postal-codes";
import { arrondissementCode } from "@/lib/sale-commune-code";

/**
 * Les trois communes à arrondissements : leur code INSEE, et le début du code postal de leurs
 * arrondissements (le numéro suit, sur deux chiffres : 75012, 69003, 13008).
 */
const ARRONDISSEMENT_CITIES: Readonly<Record<string, { insee: string; postalPrefix: string }>> = {
  paris: { insee: "75056", postalPrefix: "750" },
  lyon: { insee: "69123", postalPrefix: "690" },
  marseille: { insee: "13055", postalPrefix: "130" },
};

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

/**
 * Ce que dit le libellé d'une ville. En plus des écritures que lit la collecte (`commune-lookup-name.ts`) :
 * un code postal dans le libellé, « Arrdt », « 2nd », « Paris (12) », et le numéro d'un Cedex (« Paris Cedex 12 »).
 */
export function readCommuneLabel(
  label: string | null | undefined,
  salePostalCode?: string | null,
): CommuneLabel {
  const written = normalizePostalCode(/\b\d{2} ?\d{3}\b/.exec(label ?? "")?.[0]) || null;
  const text = (label ?? "")
    .replace(/\(?\b\d{2} ?\d{3}\b\)?/g, " ")
    .replace(/(\d)\s?nde?\b/gi, "$1e")
    .replace(/\b(?:arrdt|ardt|arrond|arrondissement|arr)\b\.?/gi, " ");
  const name = communeLookupName(text);
  const city = ARRONDISSEMENT_CITIES[name];
  if (!city) {
    return { name, postalCode: written, arrondissements: [], unknownArrondissement: false };
  }
  const cedex = /\bcedex (\d{1,2})\b/i.exec(text);
  // « Paris (12) » : le 12e, sauf si c'est le département de la ville (« Marseille (13) »).
  const inParentheses = splitWrittenDepartment(text).department
    ? null
    : /\((\d{1,2})\)\s*$/.exec(text);
  const number = arrondissementNumber(text) ?? (inParentheses ? Number(inParentheses[1]) : null);
  const named = number ?? (cedex ? Number(cedex[1]) : null);
  const namedPostalCode =
    named === null ? null : `${city.postalPrefix}${String(named).padStart(2, "0")}`;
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
