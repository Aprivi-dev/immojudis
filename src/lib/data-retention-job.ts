import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";

/** Tâche planifiée `data-retention` : purges de rétention, une erreur de purge fait échouer le passage. */
export async function runDataRetention(now = new Date()): Promise<Record<string, unknown>> {
  const p_now = now.toISOString();
  const { data, error } = await supabaseAdmin.rpc("run_data_retention", { p_now });
  if (error) throw new Error(error.message || "Data retention failed.");
  // Each purge is isolated in the database: the others have run and are committed, but a failed
  // one must still fail the monitored job (it stays in the report for the operator).
  const purgeErrors = report(data).purge_errors;
  if (purgeErrors && typeof purgeErrors === "object" && !Array.isArray(purgeErrors)) {
    const failed = Object.entries(purgeErrors)
      .map(([purge, sqlstate]) => `${purge} (${String(sqlstate)})`)
      .join(", ");
    if (failed) throw new Error(`Data retention: purge failed: ${failed}.`);
  }
  // Purges dédiées, hors run_data_retention (qui n'est pas redéfinie pour elles), dans cet ordre.
  // Journal du préavis de fin d'offre.
  const noticePurge = await dedicatedPurge("purge_launch_offer_end_notices");
  // Journal de l'email de prise en main (migration 20261210100200).
  const onboardingPurge = await dedicatedPurge("purge_onboarding_email_notices");
  // Journal du pilote automatique de l'agent (5 ans), identités exclues (24 mois), attestations (5 ans)
  // (migration 20261110230000).
  const autopilotPurge = await dedicatedPurge("purge_information_agent_autopilot");
  // Issues des appels au modèle des lectures par IA, 7 jours (migration 20261213100200).
  const dossierAiPurge = await dedicatedPurge("purge_dossier_ai_call_outcomes", { p_now });
  // « Mon dossier » des ventes suivies, 6 mois après l'audience (migration 20261215100000).
  const dossierPurge = await dedicatedPurge("purge_followed_sale_dossiers", { p_now });
  return {
    deleted: {
      ...report(data),
      launch_offer_end_notices: noticePurge ?? 0,
      onboarding_email_notices: onboardingPurge ?? 0,
      dossier_ai_call_outcomes: dossierAiPurge ?? 0,
      ...report(autopilotPurge),
      ...report(dossierPurge),
    },
  };
}

/** Purge dédiée : son échec fait échouer le passage, sous son nom. */
async function dedicatedPurge(
  name: Extract<keyof Database["public"]["Functions"], `purge_${string}`>,
  args?: { p_now: string },
) {
  const { data, error } = await supabaseAdmin.rpc(name, args);
  if (error) throw new Error(`Data retention: purge failed: ${name}.`);
  return data;
}

/** Rapport d'une purge qui rend un objet (compteurs par table, erreurs isolées) ; vide sinon. */
function report(data: unknown): Record<string, unknown> {
  return data && typeof data === "object" && !Array.isArray(data) ? { ...data } : {};
}
