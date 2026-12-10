/**
 * Lecture d'une surface écrite dans un texte : le nombre (« 85 », « 1 250 », « 18,5 »), le cas où le
 * chiffre qui le précède est un numéro (lot, bâtiment, « n° », « T4 ») et non des milliers, et la
 * borne au-delà de laquelle un nombre n'est pas une surface bâtie. Seul analyseur partagé par
 * l'extraction des faits d'un message (`information-agent-inbound/fact-extraction.ts`) et par le
 * contrôle de vraisemblance de la fiche (`sale-plausibility.ts`) ; chacun garde ses propres règles
 * de contexte (étiquette, annexe, titre).
 */

/**
 * Nombre d'une surface, bâtie ou de terrain : groupé par milliers (« 1 250 », avec toute espace séparatrice
 * `\p{Zs}` : ordinaire, fine, insécable) ou non, avec deux décimales au plus. Le groupement est essayé
 * d'abord : sans lui, « 1 250 m² » était lu à partir de l'espace des milliers, soit 250.
 */
export const SURFACE_NUMBER = String.raw`\d{1,3}(?:\p{Zs}\d{3})+(?:[.,]\d{1,2})?|\d{1,10}(?:[.,]\d{1,2})?`;

/** Surface bâtie la plus grande admise dans un texte : au-delà, le nombre n'est pas une surface. */
const MAX_BUILT_SURFACE_IN_TEXT_M2 = 1_000_000;

function parseSurfaceNumber(raw: string): number {
  return Number(raw.replace(/\p{Zs}/gu, "").replace(",", "."));
}

/**
 * Mot qui annonce un numéro, écrit juste avant le nombre, sans ponctuation : lot, bâtiment, parcelle, étage, section
 * cadastrale (lettres en capitales, sensibles à la casse). Suivi d'un nombre groupé par milliers (« bâtiment 1 250 m² »,
 * « parcelle 2 500 m² »), il ne permet pas de choisir entre le numéro et les milliers.
 */
const NUMBER_WORDS_BEFORE = [
  /(?<![\p{L}\p{N}])(?:lots?|b[âa]t(?:iment)?s?|parcelles?|[ée]tages?)\.?\p{Zs}*$/iu,
  /(?<![\p{L}\p{N}])[Ss]ection\p{Zs}+[A-Z]{1,2}\p{Zs}*$/u,
];
/** « n° » ou « numéro » : le premier groupe est le numéro annoncé, la surface est la suite. */
const NUMBER_SIGN_BEFORE = /(?<![\p{L}\p{N}])(?:n°|num[ée]ro)\.?\p{Zs}*$/iu;

/**
 * Surface lue d'un nombre `raw` (lu par `SURFACE_NUMBER`) qui commence à `start` dans `text`, ou nulle quand la
 * lecture est incertaine. Un nombre groupé par milliers (« 1 250 m² ») se lit en entier, sauf :
 *  - premier groupe collé à une lettre (« T4 105 m² ») ou annoncé par « n° » (« lot n° 3 105 m² ») : ce groupe est un
 *    numéro, la surface est la suite (105) ;
 *  - nombre précédé d'un mot qui annonce un numéro (« bâtiment 1 250 m² ») : aucune lecture, plutôt que choisir.
 */
export function surfaceNumberAt(text: string, start: number, raw: string): number | null {
  const groups = raw.split(/\p{Zs}+/u);
  if (groups.length === 1) return parseSurfaceNumber(raw);
  const before = text.slice(Math.max(0, start - 30), start);
  if (/\p{L}$/u.test(before) || NUMBER_SIGN_BEFORE.test(before)) {
    return parseSurfaceNumber(groups.slice(1).join(" "));
  }
  return NUMBER_WORDS_BEFORE.some((marker) => marker.test(before)) ? null : parseSurfaceNumber(raw);
}

/** Une surface bâtie lue dans un texte est retenue : nombre fini, strictement positif, sous la borne. */
export function isBuiltSurfaceInBounds(value: number | null): value is number {
  return (
    value !== null && Number.isFinite(value) && value > 0 && value <= MAX_BUILT_SURFACE_IN_TEXT_M2
  );
}
