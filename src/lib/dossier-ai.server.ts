import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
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
 * L'appel n'a rien rendu d'exploitable ; `reason` va aux journaux, jamais au navigateur. `withheld` :
 * la réponse a été lue, mais aucun de ses éléments ne passe les contrôles de ce qui s'affiche.
 */
export class DossierAiUnavailableError extends Error {
  constructor(
    public readonly reason:
      | "not_configured"
      | "refused"
      | "truncated"
      | "unparsed"
      | "rate_limited"
      | "provider_error"
      | "withheld",
    /**
     * Ce que le fournisseur a répondu quand il a refusé l'appel : code HTTP, type d'erreur et début
     * de son message (clé invalide, modèle inconnu, crédit épuisé, champ refusé…). Le message nomme
     * le champ en cause, pas son contenu : ni le texte des pièces ni la clé n'y figurent.
     */
    public readonly provider?: {
      status: number | undefined;
      type: string | undefined;
      message?: string;
    },
  ) {
    super(`Lecture par IA indisponible (${reason}).`);
    this.name = "DossierAiUnavailableError";
  }

  /** La ligne à écrire au journal du serveur : la raison, et la réponse du fournisseur s'il y en a une. */
  get logLine(): string {
    if (!this.provider) return this.reason;
    const line = `${this.reason} status=${this.provider.status ?? "aucun"} type=${this.provider.type ?? "inconnu"}`;
    return this.provider.message ? `${line} message=${this.provider.message}` : line;
  }
}

/** Le message du fournisseur, sur une ligne et borné : assez pour dire quel champ ou quel compte est en cause. */
function providerMessage(error: InstanceType<typeof Anthropic.APIError>): string | undefined {
  const body = error.error as { error?: { message?: unknown } } | undefined;
  const message = body?.error?.message;
  if (typeof message !== "string") return undefined;
  return message.replace(/\s+/g, " ").trim().slice(0, 300) || undefined;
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
    if (error instanceof DossierAiUnavailableError) throw error;
    if (error instanceof Anthropic.APIError) {
      throw new DossierAiUnavailableError(
        error instanceof Anthropic.RateLimitError ? "rate_limited" : "provider_error",
        {
          status: error.status,
          type: error.type ?? undefined,
          message: providerMessage(error),
        },
      );
    }
    // Réponse coupée, refus en texte libre ou sortie hors schéma : le SDK lève son erreur de base en
    // lisant la réponse.
    if (error instanceof Anthropic.AnthropicError) throw new DossierAiUnavailableError("unparsed");
    throw error;
  }
  if (response.stop_reason === "refusal") throw new DossierAiUnavailableError("refused");
  if (response.stop_reason === "max_tokens") throw new DossierAiUnavailableError("truncated");
  if (response.parsed_output == null) throw new DossierAiUnavailableError("unparsed");
  return response.parsed_output;
}
