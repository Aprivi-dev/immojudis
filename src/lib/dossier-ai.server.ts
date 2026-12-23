import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { ErrorDetails } from "@anthropic-ai/sdk/resources/shared";
import type { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { runAfterResponse } from "@/lib/after-response.server";
import { ServiceUnavailableError } from "@/lib/api-errors";
import { serverEnv } from "@/lib/env";
import { type DailyOperationCharge, refundDailyOperation } from "@/lib/rate-limit";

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
      // Fixé ici : sinon le SDK lit `ANTHROPIC_LOG`, et « debug » journalise le corps des requêtes, donc
      // le texte des pièces.
      logLevel: "warn",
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
 * - `timeout` : délai dépassé, de notre côté (`REQUEST_TIMEOUT_MS`) ou chez le fournisseur (408,
 *   504, `timeout_error`) ;
 * - `rate_limited` : limite du fournisseur (429) ;
 * - `provider_error` : le fournisseur a répondu une autre erreur, ou n'a pas pu être joint ;
 * - `unreadable` : réponse coupée, refusée par le modèle, vide ou hors du format demandé.
 *
 * Une réponse lue mais refusée par nos contrôles n'est pas un échec : c'est un résultat (`withheld`,
 * `dossierAiLogFields`).
 */
export type DossierAiFailure =
  | "not_configured"
  | "timeout"
  | "rate_limited"
  | "provider_error"
  | "unreadable";

/** Ce qui rend une réponse illisible : raison d'arrêt du modèle, réponse sans texte, texte hors format. */
type UnreadableCause = "refusal" | "max_tokens" | "empty" | "parse";

/** Types d'erreur du fournisseur gardés au journal ; tout autre type s'y écrit `other`. */
const PROVIDER_ERROR_TYPES = new Set([
  "invalid_request_error",
  "authentication_error",
  "billing_error",
  "permission_error",
  "not_found_error",
  "request_too_large",
  "rate_limit_error",
  "api_error",
  "overloaded_error",
  "timeout_error",
]);

/**
 * Codes d'erreur détaillés (`error.details.error_code`) gardés au journal : les codes généraux du
 * compte et de la requête que déclare le SDK (`@anthropic-ai/sdk/resources/shared`). Un autre code
 * n'est pas écrit.
 */
const PROVIDER_ERROR_CODES = new Set<string>([
  "claude_code_key_creator_not_member",
  "claude_code_version_too_old",
  "cmek_context_unavailable",
  "cmek_key_disabled",
  "cmek_key_network_blocked",
  "cmek_key_unreachable",
  "contract_spend_limit_reached",
  "enforced_spend_limit_reached",
  "linked_organization_billing_unavailable",
  "linked_organization_spend_limit_reached",
  "organization_on_hold",
  "organization_type_not_supported",
  "organization_url_fetch_disabled",
  "parent_organization_required",
  "ramp_limit_exceeded",
  "request_body_encoding_invalid",
  "request_body_encoding_unsupported",
  "request_body_too_large_after_decoding",
  "sandbox_egress_restricted",
  "storage_not_ready",
  "workspace_human_review_disabled",
] satisfies Extract<ErrorDetails, { error_code: string }>["error_code"][]);

/** Identifiant de requête du fournisseur, pour le retrouver chez lui ; jamais autre chose. */
const PROVIDER_REQUEST_ID = /^req_[A-Za-z0-9]{1,64}$/;

/** Ce que le fournisseur a répondu, réduit à des codes. */
type ProviderAnswer = {
  status?: number;
  type?: string | null;
  requestId?: string | null;
  errorCode?: string | null;
};

/**
 * Les champs de journal d'une lecture par IA qui n'a rien montré : un échec (`DossierAiFailure`) ou
 * une réponse refusée par nos contrôles (`withheld`). La seule forme de ces champs, pour les routes
 * et pour `DossierAiUnavailableError`.
 */
export function dossierAiLogFields(
  outcome: DossierAiFailure | "withheld",
  provider: ProviderAnswer = {},
  unreadable?: UnreadableCause,
): Record<string, string | number> {
  const fields: Record<string, string | number> = { aiFailure: outcome };
  if (provider.status !== undefined) fields.providerStatus = provider.status;
  if (provider.type) {
    fields.aiErrorType = PROVIDER_ERROR_TYPES.has(provider.type) ? provider.type : "other";
  }
  if (provider.requestId && PROVIDER_REQUEST_ID.test(provider.requestId)) {
    fields.providerRequestId = provider.requestId;
  }
  if (provider.errorCode && PROVIDER_ERROR_CODES.has(provider.errorCode)) {
    fields.providerErrorCode = provider.errorCode;
  }
  if (unreadable) fields.aiUnreadable = unreadable;
  return fields;
}

/**
 * L'appel n'a rien rendu d'exploitable ; une route le rend en 503, avec son message générique, et
 * `apiError` reprend `logFields` sur la ligne de journal. Jamais le message du fournisseur : il peut
 * reprendre le texte envoyé (annonce, pièces), donc des noms.
 */
export class DossierAiUnavailableError extends ServiceUnavailableError {
  constructor(
    public readonly reason: DossierAiFailure,
    private readonly provider: ProviderAnswer = {},
    private readonly unreadable?: UnreadableCause,
  ) {
    super(`Lecture par IA indisponible (${reason}).`);
    this.name = "DossierAiUnavailableError";
  }

  get logFields(): Record<string, string | number> {
    return dossierAiLogFields(this.reason, this.provider, this.unreadable);
  }

  /** Statut HTTP de la réponse d'erreur du fournisseur, quand il y en a une. */
  get providerStatus(): number | undefined {
    return this.provider.status;
  }

  /**
   * Rien n'est parti, ou le fournisseur a refusé l'appel par un statut HTTP qui ne dépend pas de ce
   * qu'on lui envoie : clé absente, clé refusée (401, 403), sa limite (429), sa panne ou sa surcharge
   * (5xx, dont 529). Restent comptés : un refus du contenu (400 `invalid_request_error`, 413
   * `request_too_large`), qu'une question peut provoquer ; une coupure sans statut HTTP, partie
   * peut-être et facturée ; un délai dépassé ou une réponse illisible, qui ont pu être produits.
   */
  get unspent(): boolean {
    if (this.reason === "not_configured") return true;
    if (this.reason !== "rate_limited" && this.reason !== "provider_error") return false;
    const status = this.provider.status;
    if (status === undefined) return false;
    return status === 401 || status === 403 || status === 429 || status >= 500;
  }
}

/**
 * Range une erreur levée par l'appel au fournisseur dans sa catégorie (`DossierAiFailure`). `null`
 * pour toute autre erreur, y compris une erreur du SDK qui n'est pas une réponse du fournisseur (un
 * bogue de notre côté) : l'appelant la relance telle quelle.
 */
export function dossierAiFailure(error: unknown): DossierAiUnavailableError | null {
  if (error instanceof DossierAiUnavailableError) return error;
  if (error instanceof Anthropic.CredentialsError) {
    return new DossierAiUnavailableError("not_configured");
  }
  if (!(error instanceof Anthropic.APIError)) return null;
  const provider = {
    status: error.status,
    type: error.type,
    requestId: error.requestID,
    errorCode: error.errorCode,
  };
  if (
    error instanceof Anthropic.APIConnectionTimeoutError ||
    error instanceof Anthropic.RequestTimeoutError ||
    error instanceof Anthropic.GatewayTimeoutError ||
    error.type === "timeout_error"
  ) {
    return new DossierAiUnavailableError("timeout", provider);
  }
  return new DossierAiUnavailableError(
    error instanceof Anthropic.RateLimitError ? "rate_limited" : "provider_error",
    provider,
  );
}

/**
 * Lance une lecture par IA dont l'opération a été décomptée du plafond journalier (`charge`), et rend
 * ce décompte quand le fournisseur n'a rien produit (`unspent`) : une panne du fournisseur ne vide pas
 * le plafond. Un appel qui aboutit, ou qui a pu être facturé, reste compté.
 */
export async function chargedDossierAiCall<T>(
  charge: DailyOperationCharge,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof DossierAiUnavailableError && error.unspent) {
      await refundDailyOperation(charge);
    }
    throw error;
  }
}

/**
 * Les deux lectures par IA de la fiche, sous le nom qu'elles portent dans `dossier_ai_call_outcomes`
 * et `dossier_ai_token_usage_daily` (contraintes des migrations 20261213100200 et 20270103150000 : les
 * listes vont ensemble).
 */
export type DossierAiOperation = "listing_gaps" | "dossier_question";

/**
 * Garde l'issue d'un appel au modèle par `record_dossier_ai_call` (migration 20270103150000) : une ligne dans
 * `dossier_ai_call_outcomes`, que lit l'alerte d'exploitation `dossier_ai.calls.failing`
 * (`evaluate_dossier_ai_health`), et les jetons ajoutés au cumul du jour. Rien de la personne ni du dossier :
 * l'opération, l'issue (`succeeded` ou la catégorie de panne, liste qui va avec la contrainte de la table),
 * le statut HTTP du fournisseur et, s'il a répondu (`message`), le modèle et les jetons facturés.
 *
 * L'écriture ne retarde ni ne fait échouer la réponse au compte : dans une requête, elle part une fois
 * la réponse envoyée (`after()`) ; ailleurs (scripts, tests), elle part aussitôt, sans être attendue.
 * Une écriture refusée, ou qui lève, va au journal (code de la base seulement) et s'arrête là :
 * l'alerte et la mesure perdent un appel, le compte garde sa réponse.
 */
function recordDossierAiCall(
  operation: DossierAiOperation,
  outcome: "succeeded" | DossierAiFailure,
  { providerStatus, message }: { providerStatus?: number; message?: Anthropic.Message },
): void {
  const model = message?.model;
  const usage = message?.usage;
  const write = async () => {
    let failure: { reason: "rpc_error" | "exception"; code: string | null };
    try {
      const { error } = await supabaseAdmin.rpc("record_dossier_ai_call", {
        p_operation: operation,
        p_outcome: outcome,
        p_provider_status: providerStatus,
        p_model: model,
        p_input_tokens: usage?.input_tokens,
        p_output_tokens: usage?.output_tokens,
        p_cache_read_tokens: usage?.cache_read_input_tokens ?? undefined,
        p_cache_write_tokens: usage?.cache_creation_input_tokens ?? undefined,
      });
      if (!error) return;
      failure = { reason: "rpc_error", code: error.code || null };
    } catch {
      failure = { reason: "exception", code: null };
    }
    console.warn(
      JSON.stringify({
        scope: "dossier-ai",
        event: "call_outcome_write_failed",
        operation,
        outcome,
        ...failure,
      }),
    );
  };
  runAfterResponse(write);
}

/**
 * Une demande, une réponse au format `schema`. `stable` est la partie de la demande qui ne change
 * pas d'une question à l'autre sur le même dossier (consigne, puis texte des pièces) : elle est mise
 * en cache chez le fournisseur, une deuxième question sur le même dossier coûte une fraction de la
 * première. `question` vient après.
 *
 * L'issue de l'appel (réponse lue, ou panne rangée) et ses jetons sont gardés sous `operation`
 * (`recordDossierAiCall`) ; une erreur de notre code ne l'est pas.
 */
export async function askDossierAi<Schema extends z.ZodType>({
  operation,
  instructions,
  stable,
  question,
  schema,
  maxTokens = 6_000,
}: {
  operation: DossierAiOperation;
  instructions: string;
  stable: string;
  question: string;
  schema: Schema;
  maxTokens?: number;
}): Promise<z.infer<Schema>> {
  // Hors du `try` : un schéma que le SDK ne sait pas traduire est un bogue (500), pas une panne.
  const format = zodOutputFormat(schema);
  // Gardée hors du `try` : une réponse coupée ou illisible est facturée, ses jetons se comptent aussi.
  let message: Anthropic.Message | undefined;
  try {
    message = await requestDossierAiMessage({
      model: dossierAiModel(),
      max_tokens: maxTokens,
      system: [
        { type: "text", text: instructions },
        { type: "text", text: stable, cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: question }],
      output_config: { format },
    });
    const answer = readDossierAiAnswer(format, message);
    recordDossierAiCall(operation, "succeeded", { message });
    return answer;
  } catch (error) {
    if (error instanceof DossierAiUnavailableError) {
      recordDossierAiCall(operation, error.reason, {
        providerStatus: error.providerStatus,
        message,
      });
    }
    throw error;
  }
}

/** L'appel au fournisseur ; une panne est levée rangée (`DossierAiUnavailableError`). */
async function requestDossierAiMessage(
  request: Anthropic.MessageCreateParamsNonStreaming,
): Promise<Anthropic.Message> {
  try {
    return await anthropicClient().messages.create(request);
  } catch (error) {
    throw dossierAiFailure(error) ?? error;
  }
}

/**
 * La lecture de la réponse ; une réponse illisible est levée rangée. Elle est lue ici, pas par
 * `messages.parse` (qui envoie la même requête, puis l'analyse avant de rendre la raison d'arrêt) : une
 * réponse coupée ou refusée est rangée sous sa vraie cause.
 */
function readDossierAiAnswer<Schema extends z.ZodType>(
  format: ReturnType<typeof zodOutputFormat<Schema>>,
  response: Anthropic.Message,
): z.infer<Schema> {
  if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") {
    throw new DossierAiUnavailableError("unreadable", {}, response.stop_reason);
  }
  const text = response.content.find((block) => block.type === "text")?.text;
  if (text === undefined) throw new DossierAiUnavailableError("unreadable", {}, "empty");
  try {
    return format.parse(text);
  } catch (error) {
    // Texte hors du format demandé : le message du SDK cite la sortie du modèle, il n'est pas gardé.
    if (error instanceof Anthropic.AnthropicError) {
      throw new DossierAiUnavailableError("unreadable", {}, "parse");
    }
    throw error;
  }
}
