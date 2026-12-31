import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { isTransientError, TransientJobError } from "@/lib/monitored-job.server";

type Functions = Database["public"]["Functions"];
type RetentionFunction = "run_data_retention" | Extract<keyof Functions, `purge_${string}`>;

/**
 * Tâche planifiée `data-retention` : chaque purge est tentée, quoi qu'il arrive aux autres. Une erreur unique
 * les nomme toutes à la fin et fait échouer le passage ; une purge en échec est retentée au passage suivant.
 */
export async function runDataRetention(now = new Date()): Promise<Record<string, unknown>> {
  const p_now = now.toISOString();
  const failed: string[] = [];
  let transient = false;

  /** Appel d'une purge : son échec est noté sous son nom et son code, sans arrêter les suivantes. */
  async function purge<N extends RetentionFunction>(name: N, args?: Functions[N]["Args"]) {
    const { data, error } = await supabaseAdmin.rpc(name, args);
    if (error) {
      failed.push(error.code ? `${name} (${error.code})` : name);
      transient ||= isTransientError(error);
    }
    return data;
  }

  const retention = report(await purge("run_data_retention", { p_now }));
  // Each purge is isolated in the database: the others have run and are committed, but a failed
  // one must still fail the monitored job (it stays in the report for the operator).
  const purgeErrors = retention.purge_errors;
  if (purgeErrors && typeof purgeErrors === "object" && !Array.isArray(purgeErrors)) {
    for (const [name, sqlstate] of Object.entries(purgeErrors)) {
      failed.push(`${name} (${String(sqlstate)})`);
    }
  }
  // Purges dédiées, hors run_data_retention (qui n'est pas redéfinie pour elles).
  // Journal du préavis de fin d'offre.
  const noticePurge = await purge("purge_launch_offer_end_notices");
  // Journal de l'email de prise en main (migration 20261210100200).
  const onboardingPurge = await purge("purge_onboarding_email_notices");
  // Journal des ventes débloquées complétées, 180 jours (migration 20270105002300).
  const completionPurge = await purge("purge_sale_completion_notices");
  // Journal du pilote automatique de l'agent (5 ans), identités exclues (24 mois), attestations (5 ans)
  // (migration 20261110230000).
  const autopilotPurge = await purge("purge_information_agent_autopilot");
  // Issues des appels au modèle des lectures par IA, 7 jours (migration 20261213100200).
  const dossierAiPurge = await purge("purge_dossier_ai_call_outcomes", { p_now });
  // Cumul journalier de leurs jetons, 13 mois (migration 20270103150000).
  const dossierAiTokenPurge = await purge("purge_dossier_ai_token_usage", { p_now });
  // Décompte quotidien des demandes aux lectures par IA, 90 jours (migration 20261223100000).
  const dossierAiRequestPurge = await purge("purge_dossier_ai_request_outcomes", { p_now });
  // « Mon dossier » des ventes suivies, 6 mois après l'audience (migration 20261215100000).
  const dossierPurge = await purge("purge_followed_sale_dossiers", { p_now });
  // Preuves d'achat, 10 ans après le paiement, et achats jamais payés d'un compte supprimé
  // (migration 20270103100000).
  const billingProofPurge = await purge("purge_expired_billing_proofs", { p_now });
  // Journal technique des appels aux modèles, 6 mois (migration 20270104234000).
  const llmUsagePurge = await purge("purge_llm_usage_events", { p_now });

  if (failed.length) {
    const message = `Data retention: purge failed: ${failed.join(", ")}.`;
    // Le message ne garde que les noms et les codes : une panne passagère garde sa reprise par ce type.
    throw transient ? new TransientJobError(message) : new Error(message);
  }
  return {
    deleted: {
      ...retention,
      launch_offer_end_notices: noticePurge ?? 0,
      onboarding_email_notices: onboardingPurge ?? 0,
      sale_completion_notices: completionPurge ?? 0,
      dossier_ai_call_outcomes: dossierAiPurge ?? 0,
      dossier_ai_token_usage_daily: dossierAiTokenPurge ?? 0,
      dossier_ai_request_outcomes: dossierAiRequestPurge ?? 0,
      llm_usage_events: llmUsagePurge ?? 0,
      ...report(autopilotPurge),
      ...report(dossierPurge),
      ...report(billingProofPurge),
    },
  };
}

/** Rapport d'une purge qui rend un objet (compteurs par table, erreurs isolées) ; vide sinon. */
function report(data: unknown): Record<string, unknown> {
  return data && typeof data === "object" && !Array.isArray(data) ? { ...data } : {};
}
