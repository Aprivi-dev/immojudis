import { asRecord } from "@/lib/guards";

/** Error text for logs only. Never place the result in a response body. */
export function errorDetailForLog(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

/** Code ou nom d'une erreur, quand son message peut citer une personne, une adresse ou un identifiant. */
export function errorCodeForLog(error: unknown): string {
  const { code, name } = asRecord(error);
  // Un mot seulement : ni adresse, ni UUID, ni phrase.
  const word = [code, name].find((value) => typeof value === "string" && /^\w{1,40}$/.test(value));
  return typeof word === "string" ? word : "unknown";
}
