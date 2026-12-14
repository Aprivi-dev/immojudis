import "server-only";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { runAfterResponse } from "@/lib/after-response.server";
import { RateLimitError } from "@/lib/api-errors";
import { DossierAiUnavailableError, type DossierAiOperation } from "@/lib/dossier-ai.server";
import { errorCode } from "@/lib/log-error-code";

/**
 * Décompte sans identifiant des demandes aux deux lectures par IA de la fiche (audit n° 68, P3) : une issue
 * par demande, comptée pour le jour civil de Paris dans `dossier_ai_request_outcomes` (migration
 * 20261223100000). Rien de la personne ni du dossier : l'opération et l'issue ; le jour est calculé par la
 * base. L'écriture part une fois la réponse envoyée et ne la change jamais ; un compte administrateur n'est
 * pas compté.
 *
 * Les issues que chaque opération peut écrire, d'après les branches de sa route. Leur réunion est la liste
 * fermée de la contrainte `dossier_ai_request_outcomes_outcome_check` : les deux vont ensemble.
 *
 * - `served` : réponse rendue au compte. Pour une question, cela comprend « les pièces ne permettent pas
 *   de répondre », y compris quand nos contrôles ont retenu la réponse du modèle
 *   (`groundDossierAnswer`) : la route ne les distingue pas ;
 * - `served_cached` : comparaison servie depuis le résultat gardé, sans appel au modèle ;
 * - `withheld` : comparaison retenue par nos contrôles (gardée ou calculée), le bloc reste masqué ;
 * - `pending` : lecture des pièces pas encore faite ;
 * - `excluded` : vente exclue de toute lecture par un modèle (opposition d'une personne nommée) ;
 * - `no_documents` : aucune pièce lisible (question) ; lecture des pièces sans point relevé, ou en échec
 *   (comparaison) ;
 * - `invalid_question` : question vide, trop courte ou trop longue ;
 * - `no_access` : ni l'offre Analyse ni la vente débloquée (question seulement : la comparaison rend
 *   alors un aperçu, jamais compté) ;
 * - `quota_reached` : plafond journalier atteint (compte, adresse, offre de lancement ou site) ;
 * - `not_configured` : pas de clé du fournisseur ;
 * - `failed` : panne du modèle, ou toute autre erreur une fois le droit établi.
 */
export const DOSSIER_AI_REQUEST_OUTCOMES = {
  dossier_question: [
    "served",
    "no_documents",
    "invalid_question",
    "no_access",
    "quota_reached",
    "not_configured",
    "failed",
  ],
  listing_gaps: [
    "served",
    "served_cached",
    "withheld",
    "pending",
    "excluded",
    "no_documents",
    "quota_reached",
    "not_configured",
    "failed",
  ],
} as const satisfies Record<DossierAiOperation, readonly string[]>;

export type DossierAiRequestOutcome<O extends DossierAiOperation> =
  (typeof DOSSIER_AI_REQUEST_OUTCOMES)[O][number];

/** Les refus qui précèdent la lecture du droit, comptés par `recordDossierQuestionRefusal`. */
type RefusedBeforeAccess = "invalid_question" | "no_access";

/** Une issue une fois le droit établi, comptée par `countDossierAiRequest`. */
type OpenedOutcome<O extends DossierAiOperation> = Exclude<
  DossierAiRequestOutcome<O>,
  RefusedBeforeAccess
>;

function warnWriteFailed(reason: "rpc_error" | "exception", error: unknown): void {
  console.warn(
    JSON.stringify({
      scope: "dossier-ai",
      event: "request_outcome_write_failed",
      reason,
      code: errorCode(error),
    }),
  );
}

/**
 * Écrit l'issue une fois la réponse envoyée (`runAfterResponse`). Une écriture refusée, ou qui lève, même au
 * moment d'être confiée à `runAfterResponse`, va au journal sous des champs fixes (ni issue, ni compte, ni
 * vente ; le code borné par `errorCode`) et s'arrête là : le décompte perd une demande, le compte garde sa
 * réponse.
 */
function record(auth: SupabaseAuthContext, operation: DossierAiOperation, outcome: string): void {
  if (auth.isAdmin) return;
  try {
    runAfterResponse(async () => {
      try {
        const { error } = await supabaseAdmin.rpc("record_dossier_ai_request_outcome", {
          p_operation: operation,
          p_outcome: outcome,
        });
        if (error) warnWriteFailed("rpc_error", error);
      } catch (error) {
        warnWriteFailed("exception", error);
      }
    });
  } catch (error) {
    warnWriteFailed("exception", error);
  }
}

/** Une question refusée avant la lecture du droit : question illisible, ou aucun accès à la vente. */
export function recordDossierQuestionRefusal(
  auth: SupabaseAuthContext,
  outcome: RefusedBeforeAccess,
): void {
  record(auth, "dossier_question", outcome);
}

/** L'issue d'une erreur levée une fois le droit établi. */
function outcomeOfError(error: unknown): "quota_reached" | "not_configured" | "failed" {
  if (error instanceof RateLimitError) return "quota_reached";
  if (error instanceof DossierAiUnavailableError && error.reason === "not_configured") {
    return "not_configured";
  }
  return "failed";
}

/**
 * La suite d'une demande dont le droit est établi : `run` rend son issue avec ce qu'il faut répondre, ou
 * lève. Exactement une issue est comptée : celle que `run` rend, ou celle de l'erreur, qui est relancée telle
 * quelle (plafond journalier : `quota_reached` ; clé absente : `not_configured` ; toute autre : `failed`). Le
 * résultat de `run` est rendu tel quel : l'appelant répond selon l'issue.
 */
export async function countDossierAiRequest<
  O extends DossierAiOperation,
  R extends { outcome: OpenedOutcome<O> },
>(auth: SupabaseAuthContext, operation: O, run: () => Promise<R>): Promise<R> {
  let result: R;
  try {
    result = await run();
  } catch (error) {
    record(auth, operation, outcomeOfError(error));
    throw error;
  }
  record(auth, operation, result.outcome);
  return result;
}
