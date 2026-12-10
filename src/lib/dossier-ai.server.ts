import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { ServiceUnavailableError } from "@/lib/api-errors";
import type { ApiRequestContext } from "@/lib/api-observability";
import { serverEnv } from "@/lib/env";

/**
 * Les lectures par IA que le site fait à la demande d'un compte, sur la fiche d'une vente. C'est le
 * seul endroit du site qui appelle un modèle (la collecte a son propre client, en Python) : la clé,
 * le modèle, les délais et la lecture de la réponse ne s'écrivent qu'ici.
 *
 * Sans clé (`ANTHROPIC_API_KEY`), `dossierAiConfigured()` est faux et les blocs qui en dépendent ne
 * s'affichent pas.
 */

/** Modèle par défaut ; `DOSSIER_AI_MODEL` le remplace sans changement de code. */
export const DOSSIER_AI_DEFAULT_MODEL = "claude-opus-5-5";

/**
 * Une route attend au plus 60 s (`maxDuration`) : l'appel abandonne avant, et n'est pas retenté (une
 * seconde tentative après un délai dépassé ferait couper la route sans réponse lisible).
 */
const REQUEST_TIMEOUT_MS = 45_000;

export function dossierAiConfigured(): boolean {
  return Boolean(serverEnv().dossierAi.apiKey?.trim());
}

export function dossierAiModel(): string {
  return serverEnv().dossierAi.model?.trim() || DOSSIER_AI_DEFAULT_MODEL;
}

let client: Anthropic | null = null;
let clientKey: string | null = null;
let clientWorkspace: string | undefined;

function anthropicClient(): Anthropic {
  const apiKey = serverEnv().dossierAi.apiKey?.trim();
  if (!apiKey) throw new DossierAiUnavailableError("not_configured");
  // Une clé qui n'est pas rattachée à un espace de travail est refusée (400) sans cet en-tête.
  const workspaceId = serverEnv().dossierAi.workspaceId?.trim() || undefined;
  if (!client || clientKey !== apiKey || clientWorkspace !== workspaceId) {
    client = new Anthropic({
      apiKey,
      timeout: REQUEST_TIMEOUT_MS,
      maxRetries: 0,
      ...(workspaceId ? { defaultHeaders: { "anthropic-workspace-id": workspaceId } } : {}),
    });
    clientKey = apiKey;
    clientWorkspace = workspaceId;
  }
  return client;
}

/**
 * Catégories fermées d'un échec de lecture par IA. Elles vont au journal du serveur, jamais au
 * navigateur : le compte voit le même message d'indisponibilité quelle que soit la cause.
 *
 * - `not_configured` : pas de clé (`ANTHROPIC_API_KEY`) ;
 * - `timeout` : délai dépassé, de notre côté (`REQUEST_TIMEOUT_MS`) ou chez le fournisseur ;
 * - `rate_limited` : limite du fournisseur (429) ;
 * - `provider_error` : le fournisseur a répondu une erreur, ou n'a pas pu être joint ;
 * - `unreadable` : réponse coupée, refusée par le modèle ou hors du format demandé ;
 * - `withheld` : réponse lue, mais aucun de ses éléments ne passe nos contrôles de ce qui s'affiche.
 */
export type DossierAiFailure =
  | "not_configured"
  | "timeout"
  | "rate_limited"
  | "provider_error"
  | "unreadable"
  | "withheld";

/** Un type d'erreur qui a la forme d'un code (`overloaded_error`), ou rien : jamais une phrase. */
function errorCode(value: string | undefined): string | undefined {
  return value && /^[a-z][a-z0-9_.-]{0,39}$/.test(value) ? value : undefined;
}

/** L'appel n'a rien rendu d'exploitable ; une route le rend en 503, avec son message générique. */
export class DossierAiUnavailableError extends ServiceUnavailableError {
  constructor(
    public readonly reason: DossierAiFailure,
    /**
     * Ce qui précise la catégorie au journal : code HTTP et type d'erreur du fournisseur
     * (`overloaded_error`…), ou raison d'arrêt d'une réponse illisible (`refusal`, `max_tokens`).
     * Jamais le message du fournisseur : il peut reprendre le texte envoyé (annonce, pièces), donc
     * des noms.
     */
    public readonly detail: { status?: number; type?: string } = {},
  ) {
    super(`Lecture par IA indisponible (${reason}).`);
    this.name = "DossierAiUnavailableError";
  }

  /** Les champs ajoutés à la ligne de journal de la requête. */
  get logFields(): Record<string, string | number> {
    const type = errorCode(this.detail.type);
    return {
      aiFailure: this.reason,
      ...(this.detail.status !== undefined ? { providerStatus: this.detail.status } : {}),
      ...(type ? { aiErrorType: type } : {}),
    };
  }
}

/**
 * Range un échec de lecture par IA dans sa catégorie (`DossierAiFailure`). `null` pour une erreur qui
 * ne vient pas de l'appel au modèle (base, bogue) : l'appelant la relance telle quelle.
 */
export function dossierAiFailure(error: unknown): DossierAiUnavailableError | null {
  if (error instanceof DossierAiUnavailableError) return error;
  if (error instanceof Anthropic.CredentialsError) {
    return new DossierAiUnavailableError("not_configured");
  }
  if (error instanceof Anthropic.APIError) {
    const detail = { status: error.status, type: error.type ?? undefined };
    // Délai dépassé : l'appel abandonné ici (erreur de connexion), ou la passerelle du fournisseur.
    if (error instanceof Anthropic.APIConnectionTimeoutError || error.type === "timeout_error") {
      return new DossierAiUnavailableError("timeout", detail);
    }
    return new DossierAiUnavailableError(
      error instanceof Anthropic.RateLimitError ? "rate_limited" : "provider_error",
      detail,
    );
  }
  // Réponse coupée, refus en texte libre ou sortie hors schéma : le SDK lève son erreur de base en
  // lisant la réponse (son message cite la sortie du modèle : il n'est pas gardé).
  if (error instanceof Anthropic.AnthropicError) {
    return new DossierAiUnavailableError("unreadable", { type: "parse" });
  }
  return null;
}

/**
 * Range l'erreur d'une route (`dossierAiFailure`) et, pour un échec de lecture par IA, note sa
 * catégorie sur la ligne de journal de la requête (`api-observability`). Rend l'erreur à relancer :
 * l'échec rangé (une route le rend en 503), ou l'erreur d'origine.
 */
export function noteDossierAiFailure(api: ApiRequestContext, error: unknown): unknown {
  const failure = dossierAiFailure(error);
  if (!failure) return error;
  api.logFields = { ...api.logFields, ...failure.logFields };
  return failure;
}

/**
 * Une demande, une réponse au format `schema`. `stable` est la partie de la demande qui ne change
 * pas d'une question à l'autre sur le même dossier (consigne, puis texte des pièces) : elle est mise
 * en cache chez le fournisseur, une deuxième question sur le même dossier coûte une fraction de la
 * première. `question` vient après.
 */
export async function askDossierAi<Schema extends z.ZodType>({
  instructions,
  stable,
  question,
  schema,
  maxTokens = 6_000,
}: {
  instructions: string;
  stable: string;
  question: string;
  schema: Schema;
  maxTokens?: number;
}): Promise<z.infer<Schema>> {
  let response;
  try {
    response = await anthropicClient().messages.parse({
      model: dossierAiModel(),
      max_tokens: maxTokens,
      system: [
        { type: "text", text: instructions },
        { type: "text", text: stable, cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: question }],
      output_config: { format: zodOutputFormat(schema) },
    });
  } catch (error) {
    throw dossierAiFailure(error) ?? error;
  }
  if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") {
    throw new DossierAiUnavailableError("unreadable", { type: response.stop_reason });
  }
  if (response.parsed_output == null) {
    throw new DossierAiUnavailableError("unreadable", { type: "empty" });
  }
  return response.parsed_output;
}
