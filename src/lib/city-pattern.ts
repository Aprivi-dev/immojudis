/** Lettres accentuées trouvées par la lettre simple, majuscules comprises. */
const LETTER_VARIANTS: Readonly<Record<string, string>> = {
  a: "aàáâãäåÀÁÂÃÄÅ",
  c: "cçÇ",
  e: "eèéêëÈÉÊË",
  i: "iìíîïÌÍÎÏ",
  n: "nñÑ",
  o: "oòóôõöÒÓÔÕÖ",
  u: "uùúûüÙÚÛÜ",
  y: "yýÿÝŸ",
  "'": "'’",
};
const LIGATURES: Readonly<Record<string, string>> = { oe: "œŒ", ae: "æÆ" };

/**
 * Expression rationnelle PostgreSQL (`~*`) d'une ville tapée, sans tenir compte des accents : elle trouve
 * les villes qui contiennent ce texte, comme `unaccent` dans la recherche publique
 * (`search_auction_sales_preview_v3` et `_v4`). Les autres signes sont cherchés tels quels.
 */
export function cityContainsPattern(city: string): string {
  const plain = city
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replaceAll("œ", "oe")
    .replaceAll("æ", "ae")
    .replaceAll("’", "'");
  const letter = (char: string) =>
    LETTER_VARIANTS[char]
      ? `[${LETTER_VARIANTS[char]}]`
      : char.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  return plain.replace(/oe|ae|[\s\S]/g, (part) =>
    LIGATURES[part]
      ? `(?:${letter(part[0])}${letter(part[1])}|[${LIGATURES[part]}])`
      : letter(part),
  );
}
