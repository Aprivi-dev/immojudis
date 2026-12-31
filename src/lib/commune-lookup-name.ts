import { normalizeCommuneName } from "@/lib/commune-names";

/**
 * Miroir de `commune_lookup_name` et de `arrondissement_number`
 * (`services/data-pipeline/src/reference_data/names.py`, repris en SQL par
 * `app_private.commune_lookup_name`). Les cas communs sont dans
 * `services/data-pipeline/tests/fixtures/commune_names_cases.json` : garder les deux côtés d'accord.
 */
const TRAILING_DEPARTMENT = /\s*\((?:\d{2}|2[AB]|97\d)\)\s*$/i;
const ORDINAL = "(?:er|ere|e|eme)";
const OVERSEAS_SUFFIX = /(?<=\S) (?:la reunion|reunion|guadeloupe|martinique|guyane|mayotte)$/;
const BIG_CITY_NUMBER = new RegExp(`^(paris|lyon|marseille) (?:\\d{1,2}|[ivx]{1,5}${ORDINAL}?)$`);

function normalizedLabel(label: string | null | undefined): string {
  return normalizeCommuneName((label ?? "").replace(TRAILING_DEPARTMENT, ""));
}

/**
 * Nom normalisé de la commune que désigne le libellé d'une vente, sans arrondissement, Cedex ni région
 * d'outre-mer : « Lyon 3e arrondissement » donne « lyon ». Un nom fait de ces seuls mots reste tel quel.
 */
export function communeLookupName(label: string | null | undefined): string {
  const name = normalizedLabel(label);
  const stripped = name
    .replace(/\bcedex(?: \d+)?\b/g, " ")
    .replace(new RegExp(`\\b\\d{1,2} ?${ORDINAL}\\b`, "g"), " ")
    .replace(/\b(?:arrondissement|arr)\b/g, " ")
    .trim()
    .replace(/ +/g, " ");
  if (!stripped) return name;
  const withoutRegion = stripped.replace(OVERSEAS_SUFFIX, "");
  // « La Réunion » seule n'est pas « la » suivi d'une région.
  const commune = ["la", "le", "les"].includes(withoutRegion) ? stripped : withoutRegion;
  return BIG_CITY_NUMBER.exec(commune)?.[1] ?? commune;
}

const LISTED_NUMBER = new RegExp(
  `\\b\\d{1,2}(?= ?${ORDINAL}\\b| (?:et|ou)\\b)|(?<=\\b(?:et|ou) )\\d{1,2}\\b`,
  "g",
);

/**
 * Numéro d'arrondissement écrit dans un libellé (« Marseille 8e », « Paris XVIème »), ou `null`. Un libellé qui en
 * nomme plusieurs (« Paris 11e et 12e ») n'en donne aucun.
 */
export function arrondissementNumber(label: string | null | undefined): number | null {
  const name = normalizedLabel(label);
  const listed = [...name.matchAll(LISTED_NUMBER)].map(Number);
  if (new Set(listed).size > 1) return null;
  const digits =
    new RegExp(`\\b(\\d{1,2}) ?${ORDINAL}\\b`).exec(name) ??
    /^(?:paris|lyon|marseille) (\d{1,2})$/.exec(name);
  if (digits) return Number(digits[1]);
  const roman = new RegExp(`^(?:paris|lyon|marseille) ([ivx]{1,5})${ORDINAL}?$`).exec(name);
  if (!roman) return null;
  const values = [...roman[1]].map((char) => ({ i: 1, v: 5, x: 10 })[char] ?? 0);
  const total = values.reduce(
    (sum, value, index) => sum + (value < (values[index + 1] ?? 0) ? -value : value),
    0,
  );
  return total || null;
}
