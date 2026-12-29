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
