import type { AuctionSale } from "@/lib/types";

/**
 * Famille de bien, seule règle de classement d'un type de bien : le code du pipeline
 * (`auction_sales.property_type` : apartment, house, building, land, commercial, parking, mixed,
 * other, unknown), un libellé français (« Maison avec terrain », « Local commercial »), un libellé
 * DVF (« Local industriel. commercial ou assimilé », « BATI MIXTE - LOGEMENT/ACTIVITE ») ou un
 * titre. Chaque module garde sa propre découpe (segment d'estimation, classe des statistiques de
 * tribunal, segment de loyer…), mais la tire de cette famille.
 *
 * - `unknown` : rien de lisible (absent, vide, « unknown », « inconnu », « non précisé »).
 * - `other` : un type écrit qu'aucune famille ne reconnaît (« other », « Dépendance », « Cave »).
 *
 * Les familles sont essayées dans l'ordre de `FAMILY_PATTERNS` : le logement avant l'immeuble, le
 * terrain, le parking et le local (« Maison avec terrain » est une maison, « Appartement avec
 * parking » un appartement) ; l'immeuble avant le mixte (« Immeuble mixte » est un immeuble).
 */
export type PropertyFamily =
  | "apartment"
  | "house"
  | "building"
  | "mixed"
  | "land"
  | "parking"
  | "commercial"
  | "other"
  | "unknown";

/**
 * Chaque motif se lit sur le texte sans accents, sauf ceux marqués `accented`, lus sur le texte
 * accentué.
 */
const FAMILY_PATTERNS: ReadonlyArray<readonly [PropertyFamily, RegExp, "accented"?]> = [
  [
    "apartment",
    /appartement|apartment|\bappart|\bapt\b|studio|studette|duplex|triplex|loft|\bflat\b|\bt[1-9]\b/,
  ],
  ["house", /maison|house|villa|pavillon|chalet|\blongere\b|\bchateau\b|\bmas\b|bastide/],
  // Une ferme est une maison, un box ou un garage « fermé » n'en est pas une : seul l'accent
  // distingue les deux mots. Un texte en capitales sans accent (« BOX FERME ») reste une ferme.
  ["house", /\bferme\b/, "accented"],
  ["building", /immeuble|batiment|building/],
  ["mixed", /mixte|mixed/],
  ["land", /terrain|\bland\b|parcelle|\bpre\b|\bbois\b|agricole/],
  ["parking", /parking|garage|\bbox\b/],
  ["commercial", /commerc|\blocal\b|\blocaux\b|bureau|retail|entrepot|hangar|atelier|usine/],
  // « Propriété » (un domaine) est une maison, mais en dernier : « Local en pleine propriété » est un
  // local, « Terrain en pleine propriété » un terrain.
  ["house", /\bpropriete\b/],
];

const UNKNOWN_TYPE = /^(?:unknown|inconnu|non precise?e?)$/;

export function propertyFamily(value: string | null | undefined): PropertyFamily {
  const accented = (value ?? "").trim().normalize("NFC").toLocaleLowerCase("fr-FR");
  const text = accented.normalize("NFD").replace(/\p{Diacritic}/gu, "");
  if (!text || UNKNOWN_TYPE.test(text)) return "unknown";
  return (
    FAMILY_PATTERNS.find(([, pattern, on]) =>
      pattern.test(on === "accented" ? accented : text),
    )?.[0] ?? "other"
  );
}

/**
 * Filtre « Type de bien » de la recherche et des alertes : une vente le passe quand son type est de la
 * famille du filtre. Chaque code de la base est le nom de sa propre famille : la recherche serveur,
 * qui compare la colonne au code du filtre (`queries.ts`, recherche publique), suit la même règle.
 */
export function matchesPropertyTypeFilter(
  propertyType: string | null | undefined,
  filter: string,
): boolean {
  return propertyFamily(propertyType) === propertyFamily(filter);
}

/**
 * Un bien de type `candidate` est-il comparable à un bien de type `subject` (même famille) ? Un
 * sujet de type inconnu accepte tout ; un sujet « autre » n'accepte rien : deux types qu'aucune
 * famille ne reconnaît (une dépendance, une cave) ne se ressemblent pas pour autant.
 */
export function matchesPropertyFamily(
  candidate: string | null | undefined,
  subject: string | null | undefined,
): boolean {
  const subjectFamily = propertyFamily(subject);
  if (subjectFamily === "unknown") return true;
  return subjectFamily !== "other" && propertyFamily(candidate) === subjectFamily;
}

/**
 * Maison ou immeuble avec un terrain ou un jardin connu (critère `require_house_with_land`, que la
 * colonne décrit ainsi). Le titre ne sert que si le type de bien n'est pas qualifié.
 */
export function isHouseWithLand(
  sale: Pick<AuctionSale, "property_type" | "title" | "has_garden" | "land_surface_m2">,
): boolean {
  const typed = propertyFamily(sale.property_type);
  const family = typed === "unknown" || typed === "other" ? propertyFamily(sale.title) : typed;
  const houseLike = family === "house" || family === "building";
  return houseLike && (Boolean(sale.has_garden) || (sale.land_surface_m2 ?? 0) > 0);
}
