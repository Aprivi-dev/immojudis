import "server-only";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { KeyObject } from "node:crypto";
import { z } from "zod";
import { seal, unseal } from "@/lib/dossier-ai-evaluation/sealing";

/**
 * Enregistreur de l'essai payant : les lectures du site tournent telles quelles, et leur appel réseau passe
 * par ici. Avant chaque appel, son coût maximal est calculé sur la requête exacte et comparé au plafond ;
 * l'appel est inscrit au registre avant de partir, sa réponse et ses jetons après. Le registre (un fichier
 * JSON) sert à la reprise, qui ne repaie pas une réponse obtenue, et au calcul gratuit du rapport.
 *
 * Les montants sont en microdollars : un nombre de jetons multiplié par un prix par million de jetons.
 */

const MICRO = 1_000_000;

/** Plafond de tout l'essai : pilotes, reprises et versions successives du jeu. */
export const TRIAL_CAP_MICRO_USD = 18 * MICRO;
/** Bornes du pilote : rien de plus tant que ses cas n'ont pas tous un résultat. */
export const PILOT_CAP_MICRO_USD = 1 * MICRO;
export const PILOT_CASES = 6;

/**
 * Prix en dollars par million de jetons, relevés le 24/12/2026 sur
 * https://platform.claude.com/docs/en/about-claude/pricing (écriture de cache de 5 minutes, celle de nos appels).
 * La sortie comprend la réflexion du modèle. Un modèle absent d'ici n'a pas de coût maximal : l'essai refuse
 * de partir.
 */
export const PRICES: Record<
  string,
  { input: number; cacheWrite: number; cacheRead: number; output: number }
> = {
  "claude-opus-5-5": { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
};

function pricesOf(model: string) {
  const prices = Object.hasOwn(PRICES, model) ? PRICES[model] : undefined;
  if (!prices) {
    throw new Error("Essai refusé : modèle sans prix connu, son coût maximal ne se calcule pas.");
  }
  return prices;
}

/** Jetons que le fournisseur peut ajouter à la requête (gabarit de conversation, format de sortie). */
const TEMPLATE_TOKENS = 2_048;

function requestLimits(body: string) {
  return z
    .object({ model: z.string(), max_tokens: z.number().int().positive() })
    .parse(JSON.parse(body));
}

/** Coût maximal d'une requête : un octet compte pour un jeton, au prix d'entrée le plus haut, sortie au plafond. */
export function maximumCost(body: string): number {
  const { model, max_tokens } = requestLimits(body);
  const prices = pricesOf(model);
  const input = Buffer.byteLength(body, "utf8") + TEMPLATE_TOKENS;
  return Math.ceil(input * Math.max(prices.input, prices.cacheWrite) + max_tokens * prices.output);
}

const tokens = z.number().int().nonnegative();
const usageSchema = z.object({
  input_tokens: tokens,
  output_tokens: tokens,
  cache_creation_input_tokens: tokens.nullish(),
  cache_read_input_tokens: tokens.nullish(),
});
type Usage = z.infer<typeof usageSchema>;

/** Coût des jetons facturés pour la requête `body`. */
export function billedCost(body: string, usage: Usage): number {
  const prices = pricesOf(requestLimits(body).model);
  return Math.ceil(
    usage.input_tokens * prices.input +
      (usage.cache_creation_input_tokens ?? 0) * prices.cacheWrite +
      (usage.cache_read_input_tokens ?? 0) * prices.cacheRead +
      usage.output_tokens * prices.output,
  );
}

// --- Registre ---------------------------------------------------------------------------------------

const measureSchema = z.object({
  /**
   * `answered` et `timeout` sont des résultats, gardés à la reprise ; `failed` (erreur du fournisseur ou du
   * réseau, réponse sans la forme d'un message) et `in_flight` (essai interrompu) sont rejoués. Toutes les
   * tentatives comptent dans la dépense.
   */
  status: z.enum(["in_flight", "answered", "timeout", "failed"]),
  /** Le coût maximal tant que les jetons facturés ne sont pas connus. */
  charged: z.number().int().positive(),
  seconds: z.number().nonnegative().optional(),
  httpStatus: z.number().int().optional(),
  usage: usageSchema.optional(),
});
type Measure = z.infer<typeof measureSchema>;
const messageSchema = z.looseObject({
  model: z.string(),
  content: z.array(
    z
      .looseObject({ type: z.string(), text: z.string().optional() })
      .refine((block) => block.type !== "text" || block.text !== undefined),
  ),
  stop_reason: z.string().nullable(),
});
type Message = z.infer<typeof messageSchema>;

const callSchema = z.object({
  attempts: z.array(measureSchema.extend({ maximum: z.number().int().positive() })),
  /** Réponse du fournisseur. */
  response: messageSchema.optional(),
  /** Mesure et réponse chiffrées d'un cas lu à part ; sa tentative n'est comptée qu'au coût maximal. */
  sealed: z.string().optional(),
});
const sealedSchema = z.object({ measure: measureSchema, response: messageSchema.optional() });
const ledgerSchema = z.object({
  format: z.literal("dossier_ai_evaluation_v2"),
  /** Empreinte des requêtes du jeu : même modèle, mêmes consignes, mêmes cas, mêmes prix. */
  fingerprint: z.string().min(1),
  /** Dépense des versions précédentes, dont les réponses ne sont pas reprises. */
  previousCharged: z.number().int().nonnegative(),
  /** Un appel a coûté plus que son maximum : le plafond ne se calcule plus, rien ne repart. */
  overrun: z.boolean(),
  calls: z.record(z.string(), callSchema),
});
export type Ledger = z.infer<typeof ledgerSchema>;

export function readLedger(path: string): Ledger | null {
  if (!existsSync(path)) return null;
  try {
    return ledgerSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    throw new Error("Essai refusé : registre illisible, la dépense passée n'est pas connue.");
  }
}

export function newLedger(fingerprint: string, previousCharged = 0): Ledger {
  return {
    format: "dossier_ai_evaluation_v2",
    fingerprint,
    previousCharged,
    overrun: false,
    calls: {},
  };
}

/** Écriture en deux temps : un arrêt brutal laisse un registre lisible. */
export function writeLedger(path: string, ledger: Ledger): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(ledger, null, 1)}\n`);
  renameSync(`${path}.tmp`, path);
}

export function ledgerAttempts(ledger: Ledger) {
  return Object.values(ledger.calls).flatMap((call) => call.attempts);
}

export function ledgerSpending(ledger: Ledger): number {
  return ledgerAttempts(ledger).reduce(
    (sum, attempt) => sum + attempt.charged,
    ledger.previousCharged,
  );
}

/** Le registre avec les résultats lus à part, en clair : à n'appeler que sur le poste qui a la clé privée. */
export function unsealedLedger(ledger: Ledger, privateKey: KeyObject): Ledger {
  const calls = Object.entries(ledger.calls).map(([key, { sealed, ...call }]) => {
    if (sealed === undefined) return [key, call] as const;
    const { measure, response } = sealedSchema.parse(unseal(privateKey, key, sealed));
    const attempts = call.attempts.map((attempt, index) =>
      index === call.attempts.length - 1 ? { ...attempt, ...measure } : attempt,
    );
    return [key, { attempts, response }] as const;
  });
  return { ...ledger, calls: Object.fromEntries(calls) };
}

/** L'appel a-t-il déjà donné un résultat ? */
export function isSettled(ledger: Ledger, key: string): boolean {
  const last = ledger.calls[key]?.attempts.at(-1);
  return last?.status === "answered" || last?.status === "timeout";
}

// --- Interception des appels ------------------------------------------------------------------------

type ModelRequest = { body: string; signal: AbortSignal | null; send: () => Promise<Response> };
type RequestHandler = (request: ModelRequest) => Promise<Response>;

const MESSAGES_URL = "https://api.anthropic.com/v1/messages";
let currentHandler: RequestHandler | null = null;

/**
 * Remplace `fetch` pour tout le processus, à appeler avant la première lecture (le client du fournisseur le
 * garde à sa création). Seul l'appel au modèle passe, et seulement pendant `withRequestHandler`.
 */
export function interceptNetwork(network: typeof fetch = globalThis.fetch): void {
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = init?.body;
    if (url !== MESSAGES_URL || typeof body !== "string" || !currentHandler) {
      throw new Error("Appel réseau refusé pendant l'essai.");
    }
    return currentHandler({
      body,
      signal: init?.signal ?? null,
      send: () => network(url, { ...init, redirect: "error" }),
    });
  };
}

/** Un seul traitement à la fois : les lectures se font l'une après l'autre. */
export async function withRequestHandler<T>(
  handler: RequestHandler,
  task: () => Promise<T>,
): Promise<T> {
  currentHandler = handler;
  try {
    return await task();
  } finally {
    currentHandler = null;
  }
}

export class TrialStopped extends Error {}

/**
 * Traitement d'un appel payant, inscrit sous `key`. Lève `TrialStopped` sans rien envoyer si l'appel
 * pouvait dépasser `cap`, ou si un appel précédent a coûté plus que son maximum. `save` écrit le registre sur
 * le disque. Avec `sealingKey`, la mesure et la réponse ne sont écrites que chiffrées.
 */
export function paidRequest(
  ledger: Ledger,
  key: string,
  { cap, save, sealingKey }: { cap: number; save: () => void; sealingKey: KeyObject | null },
): RequestHandler {
  return async ({ body, signal, send }) => {
    const maximum = maximumCost(body);
    if (ledger.overrun) {
      throw new TrialStopped("un appel a coûté plus que son maximum calculé : vérifier les prix");
    }
    if (ledgerSpending(ledger) + maximum > cap) {
      throw new TrialStopped(
        `plafond de ${(cap / MICRO).toFixed(2)} $ : l'appel suivant pourrait le dépasser`,
      );
    }
    const call = (ledger.calls[key] ??= { attempts: [] });
    const index = call.attempts.push({ status: "in_flight", maximum, charged: maximum }) - 1;
    save();

    const measure: Measure = { status: "failed", charged: maximum };
    let response: Message | undefined;
    const started = performance.now();
    try {
      const received = await send();
      const text = await received.text();
      measure.httpStatus = received.status;
      if (received.ok) response = readMessage(text);
      if (response) {
        measure.status = "answered";
        measure.usage = usageSchema.safeParse(response.usage).data;
        if (measure.usage) measure.charged = Math.max(1, billedCost(body, measure.usage));
      }
      return new Response(text, { status: received.status, headers: received.headers });
    } catch (error) {
      if (signal?.aborted) measure.status = "timeout";
      throw error;
    } finally {
      measure.seconds = Math.round(performance.now() - started) / 1_000;
      ledger.overrun ||= measure.charged > maximum;
      if (!sealingKey || measure.status === "failed") {
        call.attempts[index] = { maximum, ...measure };
        call.response = response;
      } else {
        // Au-delà du maximum, un montant arrondi au dollar : la dépense reste couverte sans dire les jetons.
        const charged =
          measure.charged > maximum ? Math.ceil(measure.charged / MICRO) * MICRO : maximum;
        call.attempts[index] = { maximum, status: "answered", charged };
        call.sealed = seal(sealingKey, key, {
          measure,
          response: response && withoutThinking(response),
        });
      }
      save();
    }
  };
}

function readMessage(text: string): Message | undefined {
  try {
    return messageSchema.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** Les blocs de réflexion ne servent pas au rapport : sans eux, une réponse tient dans la taille fixe. */
function withoutThinking(message: Message): Message {
  return { ...message, content: message.content.filter(({ type }) => type === "text") };
}

/** Rejeu gratuit d'une réponse enregistrée. */
export function recordedRequest(response: unknown): RequestHandler {
  return async () => Response.json(response);
}

/** Rien ne part : la requête est relevée, et la lecture s'arrête là. */
export async function captureRequest(task: () => Promise<unknown>): Promise<string> {
  let captured: string | undefined;
  await withRequestHandler(async ({ body }) => {
    captured = body;
    throw new Error("Requête relevée sans envoi.");
  }, task).catch(() => undefined);
  if (captured === undefined) throw new Error("La lecture n'a envoyé aucune requête au modèle.");
  return captured;
}
