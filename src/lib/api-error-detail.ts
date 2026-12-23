/**
 * What a server fault may say, and how it is raised: the messages that may reach a browser, the check of a
 * response against its own published schema, the reading of stored data. Nothing here may import server-only
 * code: modules shared with the browser (the tribunal statistics of a sale page) import `parseApiResponse`.
 * Their bundle keeps only that function and its error class; keep the rest free of side effects at load.
 */

import { ServiceUnavailableError } from "@/lib/api-errors";

// Markers of infrastructure or driver errors that must never reach a browser.
const TECHNICAL_MARKERS =
  /supabase|postgres|postgrest|pgrst|sqlstate|\bjwt\b|\brelation\b|violates|duplicate key|syntax error|permission denied|row-level|econn|enotfound|etimedout|fetch failed|undefined|\bnull\b|stack|\bat\s+\S+\s*\(|https?:\/\/|[{}[\]<>]|\\n|\bselect\b.*\bfrom\b|\bauth\.|\bpublic\.|app_private|\bstorage\.|\.(?:ts|js|mjs)\b|service[_ ]role|secret|password|token|api[_ ]?key\s*[:=]|stripe|resend|replicate|mapbox|openai|anthropic/i;

// Application messages are written in French; driver and runtime messages are English.
const FRENCH_MARKERS =
  /[àâäçéèêëîïôöùûüœ]|\b(?:le|la|les|un|une|des|du|de|d'|l'|est|n'|pas|vous|votre|vos|cette|ce|ces|pour|sans|aucun|aucune)\b|introuvable|invalide|requis|requise|inconnu|impossible|expir|indisponible|incomplet/i;

const MAX_PUBLIC_MESSAGE_LENGTH = 240;

/**
 * True when `message` is a short French business message ("Vente introuvable.")
 * rather than a driver, database or runtime error. Errors raised by our own code
 * are in French; everything else defaults to a generic response.
 */
export function isPublicErrorMessage(message: string | null | undefined): message is string {
  if (!message) return false;
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > MAX_PUBLIC_MESSAGE_LENGTH) return false;
  if (TECHNICAL_MARKERS.test(trimmed)) return false;
  return FRENCH_MARKERS.test(trimmed);
}

/**
 * Raised when what the server built does not match its own published response schema. It is a
 * server fault, not a client mistake: it is deliberately NOT a zod error (which the API edge turns
 * into a 400 « Requête invalide »), so the route answers 503 and logs it at error level.
 */
export class ResponseSchemaViolationError extends Error {
  constructor(cause?: unknown) {
    super("response_schema_violation", { cause });
    this.name = "ResponseSchemaViolationError";
  }
}

type SafeSchema<T> = {
  safeParse(
    value: unknown,
  ):
    | { success: true; data: T }
    | { success: false; error: { issues: readonly { path: PropertyKey[]; code?: string }[] } };
};

/** Validates a response body against its schema; a failure is a 503, never a 400 (see above). */
export function parseApiResponse<T>(schema: SafeSchema<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ResponseSchemaViolationError(result.error);
  return result.data;
}

/**
 * Lit une donnée ENREGISTRÉE (ligne, réponse d'une fonction de la base, cache) selon son schéma. Une donnée hors
 * contrat est une panne de notre côté : 503 signalé au suivi d'erreurs, alors qu'une erreur de zod levée telle quelle
 * serait rendue comme une requête invalide (400). Le message dit au journal quelle lecture (`source`) et quels
 * champs, jamais leur valeur. `schema.parse` reste réservé à ce que le client envoie.
 */
export function parseStored<T>(schema: SafeSchema<T>, value: unknown, source: string): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const fields = result.error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.map(String).join(".") || "racine"} (${issue.code})`);
  throw new ServiceUnavailableError(
    `Donnée enregistrée illisible, ${source} : ${fields.join(", ")}`,
    {
      cause: result.error,
    },
  );
}
