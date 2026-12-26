import "server-only";
import { z } from "zod";
import { assertAdminAuth } from "@/lib/admin-auth.server";
import { parseStored } from "@/lib/api-error-detail";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { DossierAiOperation } from "@/lib/dossier-ai.server";
import { dossierAiCostMicroUsd, type DossierAiTokenCounts } from "@/lib/dossier-ai-prices";
import {
  DOSSIER_AI_REQUEST_OUTCOMES,
  type DossierAiRequestOutcome,
} from "@/lib/dossier-ai-request-outcomes.server";
import {
  MASKED_COUNT,
  maskLinkedCounts,
  PILOTAGE_MASK_BELOW,
  type MaskedCount,
} from "@/lib/pilotage-masking";

/**
 * Carte « Lecture par IA des dossiers » de la page admin « Pilotage » (audit n° 68, P3), lue par
 * `admin_pilotage_dossier_ai_requests` (migration 20261223100000) : les demandes aux deux lectures par IA
 * de la fiche sur les 30 derniers jours civils complets de Paris, hors aujourd'hui, par opération et issue.
 * Administrateurs exclus à l'écriture. Une seule fenêtre, comme la carte des paiements.
 *
 * Pour chaque opération : le total des demandes et une ligne par issue que sa route peut écrire
 * (`DOSSIER_AI_REQUEST_OUTCOMES`). Le total est la somme exacte des issues : le serveur masque toute valeur
 * de 0 à 4, puis celles qui la redonneraient par différence (`maskLinkedCounts`), avant de répondre. Une
 * issue qu'une route n'écrit jamais n'est pas renvoyée : toujours nulle, elle dirait au lecteur qu'un masque
 * cache un zéro et rendrait les autres retrouvables. Aucune part en pourcentage n'est calculée.
 *
 * Une lecture en échec, ou une réponse qui compte une issue que l'opération n'écrit pas, remonte ; la route
 * répond alors `unavailableDossierAiPilotage()`, tout « non mesuré », jamais zéro.
 */
export type DossierAiCount = MaskedCount | null;

type DossierAiOperationCounts<O extends DossierAiOperation> = Record<
  "total" | DossierAiRequestOutcome<O>,
  DossierAiCount
>;

export type AdminDossierAiPilotage = {
  last30Days: { [O in DossierAiOperation]: DossierAiOperationCounts<O> };
};

const operationSchema = z.enum(Object.keys(DOSSIER_AI_REQUEST_OUTCOMES) as DossierAiOperation[]);
const rowSchema = z.object({
  operation: operationSchema,
  outcome: z.string(),
  count: z.number().int().positive(),
});
const responseSchema = z.object({ last_30_days: z.array(rowSchema) });

/** Les comptes exacts d'une opération : chaque issue qu'elle écrit (zéro sans ligne), et leur total. */
function exactCounts<O extends DossierAiOperation>(
  operation: O,
  rows: readonly z.infer<typeof rowSchema>[],
): Record<"total" | DossierAiRequestOutcome<O>, number> {
  const outcomes: readonly string[] = DOSSIER_AI_REQUEST_OUTCOMES[operation];
  const counts = Object.fromEntries(outcomes.map((outcome) => [outcome, 0]));
  for (const row of rows) {
    if (row.operation !== operation) continue;
    if (!outcomes.includes(row.outcome)) {
      throw new Error(`Issue inattendue pour ${operation} : ${row.outcome}`);
    }
    counts[row.outcome] += row.count;
  }
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  return { total, ...counts } as Record<"total" | DossierAiRequestOutcome<O>, number>;
}

function maskedOperation<O extends DossierAiOperation>(
  operation: O,
  rows: readonly z.infer<typeof rowSchema>[],
): DossierAiOperationCounts<O> {
  const parts = DOSSIER_AI_REQUEST_OUTCOMES[operation];
  return maskLinkedCounts(exactCounts(operation, rows), [{ total: "total", parts, exact: true }]);
}

/**
 * Lit et masque la réponse JSON de `admin_pilotage_dossier_ai_requests`. Une opération inconnue, ou une
 * issue que l'opération n'écrit pas, rejette la réponse : la carte vaut alors « non mesuré » en entier.
 */
export function parseDossierAiPilotage(raw: unknown): AdminDossierAiPilotage {
  const rows = parseStored(responseSchema, raw, "lectures par IA du pilotage").last_30_days;
  return {
    last30Days: {
      dossier_question: maskedOperation("dossier_question", rows),
      listing_gaps: maskedOperation("listing_gaps", rows),
    },
  };
}

function unmeasured<O extends DossierAiOperation>(operation: O): DossierAiOperationCounts<O> {
  return Object.fromEntries(
    ["total", ...DOSSIER_AI_REQUEST_OUTCOMES[operation]].map((key) => [key, null]),
  ) as DossierAiOperationCounts<O>;
}

/** Réponse quand rien n'a pu être mesuré : tout vaut « non mesuré », jamais zéro. */
export function unavailableDossierAiPilotage(): AdminDossierAiPilotage {
  return {
    last30Days: {
      dossier_question: unmeasured("dossier_question"),
      listing_gaps: unmeasured("listing_gaps"),
    },
  };
}

/** Jetons d'une opération et d'un modèle sur les 30 jours, et leur coût (`null` : prix du modèle inconnu). */
export type DossierAiTokenUsage = DossierAiTokenCounts & { model: string; costUsd: number | null };

/** Par opération : les modèles d'au moins 5 appels, ou « masqué » quand aucun ne les atteint. */
export type AdminDossierAiTokens = Record<
  DossierAiOperation,
  DossierAiTokenUsage[] | typeof MASKED_COUNT
>;

const tokenCount = z.number().int().nonnegative();
const tokensSchema = z.object({
  last_30_days: z.array(
    z.discriminatedUnion("masked", [
      z.strictObject({ operation: operationSchema, model: z.string(), masked: z.literal(true) }),
      z.strictObject({
        operation: operationSchema,
        model: z.string(),
        masked: z.literal(false),
        input_tokens: tokenCount,
        output_tokens: tokenCount,
        cache_read_tokens: tokenCount,
        cache_write_tokens: tokenCount,
      }),
    ]),
  ),
});

function tokensOf(
  operation: DossierAiOperation,
  rows: z.infer<typeof tokensSchema>["last_30_days"],
): DossierAiTokenUsage[] | typeof MASKED_COUNT {
  const usages = rows.flatMap((row) => {
    if (row.operation !== operation || row.masked) return [];
    const tokens = {
      input: row.input_tokens,
      output: row.output_tokens,
      cacheRead: row.cache_read_tokens,
      cacheWrite: row.cache_write_tokens,
    };
    const cost = dossierAiCostMicroUsd(row.model, tokens);
    return [{ model: row.model, ...tokens, costUsd: cost === null ? null : cost / 1_000_000 }];
  });
  return usages.length > 0 ? usages : MASKED_COUNT;
}

/**
 * Jetons des lectures par IA, cumulés sur les mêmes 30 jours complets (`admin_pilotage_dossier_ai_tokens`,
 * migration 20270103210000). La base masque toute ligne de moins de `PILOTAGE_MASK_BELOW` appels. Une ligne
 * masquée n'est pas transmise : nommer son modèle prouverait de 1 à 4 appels, là où zéro et « moins de 5 » ne
 * doivent pas se distinguer.
 */
export async function getAdminDossierAiTokens(
  authToken: string,
  now = new Date(),
): Promise<AdminDossierAiTokens> {
  await assertAdminAuth(authToken);

  const { data, error } = await supabaseAdmin.rpc("admin_pilotage_dossier_ai_tokens", {
    p_mask_below: PILOTAGE_MASK_BELOW,
    p_now: now.toISOString(),
  });
  if (error) throw error;
  const rows = parseStored(tokensSchema, data, "jetons des lectures par IA").last_30_days;
  return {
    dossier_question: tokensOf("dossier_question", rows),
    listing_gaps: tokensOf("listing_gaps", rows),
  };
}

/** Comme `getAdminBillingPilotage` : jeton et rôle administrateur vérifiés, puis lecture avec le client de service. */
export async function getAdminDossierAiPilotage(
  authToken: string,
  now = new Date(),
): Promise<AdminDossierAiPilotage> {
  await assertAdminAuth(authToken);

  const { data, error } = await supabaseAdmin.rpc("admin_pilotage_dossier_ai_requests", {
    p_now: now.toISOString(),
  });
  if (error) throw error;
  return parseDossierAiPilotage(data);
}
