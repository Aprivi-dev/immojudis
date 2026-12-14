/**
 * Le code d'une erreur (SQLSTATE, PostgREST), borné à 40 caractères sûrs, ou, à défaut, son nom : jamais son
 * message. De quoi journaliser une panne sans donnée venue d'un compte ou d'un fournisseur.
 */
export function errorCode(error: unknown): string {
  const code = error !== null && typeof error === "object" && "code" in error ? error.code : null;
  if (typeof code === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(code)) return code;
  return error instanceof Error ? error.name : "unknown";
}
