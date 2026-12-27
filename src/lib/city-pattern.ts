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

/** « Saint », « St », « Sainte » ou « Ste » (groupe 1 : le « e »), puis ce qui le sépare du nom (groupe 2) ; ou une séparation. */
const NAME_JOINTS = String.raw`\b(?:saint|st)(e?)(\.[\s-]*|[\s-]+)|[\s-]+`;

/**
 * Expression rationnelle PostgreSQL (`~*`) d'une ville tapée : elle trouve les villes qui contiennent ce texte,
 * sans tenir compte des accents, « St » valant « Saint » et l'espace le tiret. Les autres signes sont cherchés
 * tels quels. Même lecture que `cityLikePattern`, pour la recherche d'un compte connecté.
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
  return plain.replace(new RegExp(`${NAME_JOINTS}|oe|ae|[\\s\\S]`, "g"), (part, feminine) => {
    if (feminine !== undefined) return `s(?:ain)?t${feminine}(?:\\.[- ]*|[- ]+)`;
    if (/^[\s-]/.test(part)) return "[- ]+";
    return LIGATURES[part]
      ? `(?:${letter(part[0])}${letter(part[1])}|[${LIGATURES[part]}])`
      : letter(part);
  });
}

/**
 * La même lecture pour la recherche publique : `search_auction_sales_preview_v3` et `_v4` cherchent `p_city` avec
 * `like`, sans accents ni majuscules. « s%t_ » couvre « saint- », « saint », « st- » et « st » ; « st. » prend deux signes.
 */
export function cityLikePattern(city: string): string {
  return city
    .trim()
    .replace(new RegExp(NAME_JOINTS, "gi"), (joint, feminine?: string, separator?: string) =>
      separator === undefined
        ? "_".repeat(joint.length)
        : `s%t${feminine}${separator.length === 1 ? "_" : "%"}`,
    );
}
