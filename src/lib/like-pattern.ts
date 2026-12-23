/**
 * Échappe `\`, `%` et `_` d'un texte cherché avec `like`/`ilike` : une adresse contient souvent `_`, qui
 * joindrait une autre adresse. PostgREST lit `*` comme `%`, sans échappement possible : il devient `_` (un
 * seul caractère). Le motif reste donc plus large que le texte : un appelant qui veut l'égalité la vérifie
 * sur les lignes rendues.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_*]/g, (char) => (char === "*" ? "_" : `\\${char}`));
}
