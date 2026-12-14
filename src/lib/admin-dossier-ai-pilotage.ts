import "server-only";
import { z } from "zod";
import { assertAdminAuth } from "@/lib/admin-auth.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { DossierAiOperation } from "@/lib/dossier-ai.server";
import {
  DOSSIER_AI_REQUEST_OUTCOMES,
  type DossierAiRequestOutcome,
} from "@/lib/dossier-ai-request-outcomes.server";
import { maskLinkedCounts, type MaskedCount } from "@/lib/pilotage-masking";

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

export type DossierAiOperationCounts<O extends DossierAiOperation> = Record<
  "total" | DossierAiRequestOutcome<O>,
  DossierAiCount
>;

export type AdminDossierAiPilotage = {
  last30Days: { [O in DossierAiOperation]: DossierAiOperationCounts<O> };
};

const rowSchema = z.object({
  operation: z.enum(Object.keys(DOSSIER_AI_REQUEST_OUTCOMES) as DossierAiOperation[]),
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
  const rows = responseSchema.parse(raw).last_30_days;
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
