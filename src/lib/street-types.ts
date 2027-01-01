/**
 * Types de voie reconnus dans une adresse française : la seule liste côté application. Les sources
 * d'adresse (nettoyage d'affichage, identité d'actif, vue aérienne) s'y appuient au lieu de recopier
 * chacune la leur. Les morceaux sont des fragments d'expression régulière (accents facultatifs :
 * « allée » et « allee »), à utiliser avec le drapeau `i`.
 *
 * Le pipeline Python a ses propres copies (`normalize.py`, `listing_location.py`, `sources/*.py`…) :
 * elles ne sont pas reliées à cette liste.
 */
const STREET_TYPE_WORDS = [
  "rue",
  "avenue",
  "boulevard",
  "chemin",
  "route",
  "impasse",
  "all[ée]e",
  "place",
  "quai",
  "cours",
  "faubourg",
  "passage",
  "square",
  "voie",
  "sentier",
  "rond-point",
  "r[ée]sidence",
  "hameau",
  "lotissement",
  "cit[ée]",
  "villa",
  "mail",
  "esplanade",
  "promenade",
  "parvis",
  "mont[ée]e",
  "traverse",
  "clos",
  "lieu-dit",
  "chauss[ée]e",
  "ruelle",
  "venelle",
] as const;

/**
 * Abréviations des mots d'une adresse, écrites en toutes lettres par la Base Adresse Nationale. Celles qui
 * portent un `pattern` font aussi reconnaître une voie dans un texte libre (« 12 av. Foch ») ; les autres
 * (« r. », « sq. », « Gal ») y seraient trop ambiguës et ne servent qu'à comparer deux adresses.
 */
const STREET_WORD_ABBREVIATIONS: readonly { short: string; word: string; pattern?: string }[] = [
  { short: "av", word: "avenue", pattern: "av\\.?" },
  { short: "bd", word: "boulevard", pattern: "bd\\.?" },
  { short: "bld", word: "boulevard", pattern: "bld\\.?" },
  { short: "bvd", word: "boulevard", pattern: "bvd\\.?" },
  { short: "rte", word: "route", pattern: "rte\\.?" },
  { short: "imp", word: "impasse", pattern: "imp\\.?" },
  { short: "pl", word: "place", pattern: "pl\\.?" },
  { short: "fg", word: "faubourg", pattern: "fg\\.?" },
  { short: "ch", word: "chemin", pattern: "ch\\." },
  { short: "ave", word: "avenue" },
  { short: "blvd", word: "boulevard" },
  { short: "boul", word: "boulevard" },
  { short: "r", word: "rue" },
  { short: "all", word: "allee" },
  { short: "che", word: "chemin" },
  { short: "chem", word: "chemin" },
  { short: "crs", word: "cours" },
  { short: "fbg", word: "faubourg" },
  { short: "pas", word: "passage" },
  { short: "psg", word: "passage" },
  { short: "res", word: "residence" },
  { short: "sq", word: "square" },
  { short: "gd", word: "grand" },
  { short: "gde", word: "grande" },
  { short: "pte", word: "petite" },
  { short: "st", word: "saint" },
  { short: "ste", word: "sainte" },
  { short: "cap", word: "capitaine" },
  { short: "cdt", word: "commandant" },
  { short: "col", word: "colonel" },
  { short: "dr", word: "docteur" },
  { short: "gal", word: "general" },
  { short: "gen", word: "general" },
  { short: "lt", word: "lieutenant" },
  { short: "mal", word: "marechal" },
  { short: "pdt", word: "president" },
  { short: "pr", word: "professeur" },
  { short: "prof", word: "professeur" },
];
const WORD_BY_ABBREVIATION = new Map(
  STREET_WORD_ABBREVIATIONS.map(({ short, word }) => [short, word]),
);

/** Un mot d'adresse en toutes lettres (« bd » : « boulevard ») ; en minuscules, sans accent ni point. */
export function fullStreetWord(word: string): string {
  return WORD_BY_ABBREVIATION.get(word) ?? word;
}

/**
 * Alternance des types de voie, sans groupe capturant autour (à entourer par l'appelant). Sans les
 * abréviations, elle ne contient que des mots entiers : à préférer pour recoller du texte (« rueFoo »),
 * où « av » ou « pl » couperaient « avoir » ou « plage ».
 */
export function streetTypePattern({ abbreviations = true }: { abbreviations?: boolean } = {}) {
  return [
    ...STREET_TYPE_WORDS,
    ...(abbreviations ? STREET_WORD_ABBREVIATIONS.flatMap(({ pattern }) => pattern ?? []) : []),
  ].join("|");
}

/**
 * Fin d'un type de voie : un pluriel éventuel, puis pas de lettre. `\b` ne convient pas, car il ne
 * voit pas les lettres accentuées comme des lettres (« cité » n'y finit jamais un mot).
 */
export const STREET_TYPE_END = "s?(?![A-Za-zÀ-ÿ])";
