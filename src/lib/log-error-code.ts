/**
 * Le code d'une erreur (SQLSTATE, PostgREST, Resend), ou, à défaut, son nom, pour les journaux : jamais son message,
 * qui peut citer une personne ou le texte d'un prestataire. Un mot seulement : ni adresse, ni UUID, ni phrase.
 */
export function errorCode(error: unknown): string {
  if (error === null || typeof error !== "object") return "unknown";
  const { code, name } = error as { code?: unknown; name?: unknown };
  const word = [code, name].find((value) => typeof value === "string" && /^\w{1,40}$/.test(value));
  return typeof word === "string" ? word : "unknown";
}

/**
 * Champs de journal d'une réponse Supabase en erreur. Le statut HTTP dit la cause quand l'erreur n'a pas de code :
 * 0 pour une base injoignable, 5xx pour une passerelle.
 */
export function databaseErrorFields({ error, status }: { error: unknown; status: number }) {
  return { code: errorCode(error), status };
}
