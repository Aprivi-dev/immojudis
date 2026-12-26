/**
 * « Maître Jeanne Exemple, Avocat » (nom imprimé par l'annonce) → « Maître Jeanne Exemple » : la
 * fonction après la virgule donnerait « Bonjour Maître Jeanne Exemple, Avocat, ». Null si vide.
 */
export function withoutProfessionSuffix(name: string): string | null {
  const cleaned = name
    .replace(/\s+/g, " ")
    .replace(
      /\s*[,–—-]\s*(?:avocate?s?|notaires?|commissaires?\s+de\s+justice|huissiers?(?:\s+de\s+justice)?|administrateurs?\s+judiciaires?|mandataires?\s+judiciaires?)(?:\s+(?:associ[ée]e?s?|au\s+barreau\s+d[eu']\s*.+|à\s+.+))?\s*$/iu,
      "",
    )
    .trim();
  return cleaned || null;
}
