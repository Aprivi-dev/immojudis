import { serverEnv, type EnvSource } from "@/lib/env";
import { isSiteIndexable } from "@/lib/seo-indexing";
import { resolveSiteOrigin } from "@/lib/site-url";

/**
 * IndexNow (indexnow.org) : le site prévient les moteurs participants (Bing, et par lui les
 * assistants qui s'appuient sur son index) qu'une adresse a été ajoutée, modifiée ou retirée, au
 * lieu d'attendre leur passage. Bingbot ne faisait que 684 requêtes en 14 jours (décembre 2026).
 *
 * - La clé (`INDEXNOW_KEY`) n'est pas un secret : le protocole la publie dans un fichier du site,
 *   qui prouve que l'émetteur en est le propriétaire. Elle fait 8 à 128 caractères parmi a-z, A-Z,
 *   0-9 et le tiret ; toute autre valeur compte comme absente.
 * - Le fichier de clé est servi à la racine (`INDEXNOW_KEY_PATH`) et annoncé par `keyLocation` :
 *   un fichier à la racine vaut pour toutes les adresses du site.
 * - Rien n'est envoyé tant que la clé manque ou que le site est fermé à l'indexation
 *   (`isSiteIndexable`) : un aperçu Vercel n'annonce jamais rien.
 */
export const INDEXNOW_KEY_PATH = "/indexnow-key.txt";

/** Point d'entrée commun du protocole : il transmet aux moteurs participants. */
const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
/** Court exprès : prévenir un moteur est une politesse, jamais une attente. */
const INDEXNOW_TIMEOUT_MS = 5_000;
const INDEXNOW_KEY_PATTERN = /^[A-Za-z0-9-]{8,128}$/;

/** La clé IndexNow du déploiement, ou `null` si elle est absente ou mal formée. */
export function indexNowKey(env: EnvSource = process.env): string | null {
  const key = serverEnv(env).indexNowKey;
  return key && INDEXNOW_KEY_PATTERN.test(key) ? key : null;
}

export type IndexNowSummary = {
  submitted: number;
  /** Code HTTP de la réponse, quand il y en a une. */
  status?: number;
  skipped?: "no-url" | "key-not-configured" | "site-not-indexable" | "origin-not-configured";
  failed?: true;
};

type IndexNowOptions = {
  env?: EnvSource;
  fetchImpl?: typeof fetch;
  log?: (entry: Record<string, unknown>) => void;
  requestId?: string;
};

/**
 * Annonce des chemins publics du site (`/sales/<id>`…) à IndexNow, en une seule requête.
 *
 * - Ne lève jamais : un échec est journalisé, l'appelant continue. Aucune relance.
 * - À lancer après l'envoi de la réponse (`after()`), jamais pour la retarder.
 * - Une adresse retirée (404) ou en `noindex` s'annonce aussi : le protocole couvre les adresses
 *   supprimées, et le moteur lit l'état de la page à son passage.
 */
export async function submitToIndexNow(
  paths: readonly string[],
  options: IndexNowOptions = {},
): Promise<IndexNowSummary> {
  const env = options.env ?? process.env;
  const log = options.log ?? defaultLog;
  const unique = [...new Set(paths)];
  const skip = (skipped: NonNullable<IndexNowSummary["skipped"]>): IndexNowSummary => {
    if (skipped !== "no-url" && skipped !== "key-not-configured") {
      log({ event: "skipped", reason: skipped, requestId: options.requestId });
    }
    return { submitted: 0, skipped };
  };
  if (unique.length === 0) return skip("no-url");
  const key = indexNowKey(env);
  if (!key) return skip("key-not-configured");
  if (!isSiteIndexable(env)) return skip("site-not-indexable");
  let origin: string | null = null;
  try {
    origin = resolveSiteOrigin(env);
  } catch {
    origin = null;
  }
  if (!origin) return skip("origin-not-configured");

  try {
    const response = await (options.fetchImpl ?? fetch)(INDEXNOW_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        host: new URL(origin).host,
        key,
        keyLocation: `${origin}${INDEXNOW_KEY_PATH}`,
        urlList: unique.map((path) => `${origin}${path}`),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(INDEXNOW_TIMEOUT_MS),
    });
    // 200 : reçu. 202 : reçu, clé en cours de vérification. Le reste (400, 403, 422, 429) est un refus.
    const ok = response.status === 200 || response.status === 202;
    log({
      event: ok ? "submitted" : "failed",
      urls: unique.length,
      status: response.status,
      requestId: options.requestId,
    });
    return ok
      ? { submitted: unique.length, status: response.status }
      : { submitted: 0, status: response.status, failed: true };
  } catch (error) {
    log({
      event: "failed",
      urls: unique.length,
      error: error instanceof Error ? error.name : "unknown",
      requestId: options.requestId,
    });
    return { submitted: 0, failed: true };
  }
}

function defaultLog(entry: Record<string, unknown>) {
  const line = JSON.stringify({ scope: "indexnow", ...entry });
  if (entry.event === "failed" || entry.event === "skipped") console.warn(line);
  else console.info(line);
}
