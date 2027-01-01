import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { evaluateAutopilotBlockage } from "@/lib/information-agent/autopilot-blockage";
import { evaluateAutopilotNoSend } from "@/lib/information-agent/autopilot-no-send";
import { evaluateAutopilotSilence } from "@/lib/information-agent/autopilot-settings";
import { evaluateAutopilotTechnicalPause } from "@/lib/information-agent/autopilot-technical-pause";
import { logCron, operationalErrorMessage } from "@/lib/monitored-job.server";
import { sendDueOperationalAlertDigest } from "@/lib/operational-alert-digest";
import { deliverOperationalAlertNotifications } from "@/lib/operational-alerts";
import { runApprovedErasure } from "@/lib/privacy-erasure-approval";
import { followUpPrivacyRequests } from "@/lib/privacy-request-notifications";

/** Tâche planifiée `operational-health` : évaluations de santé, remise des alertes, résumé du matin, puis effacement approuvé. */
export async function evaluateOperationalHealth(
  now = new Date(),
): Promise<Record<string, unknown>> {
  const args = { p_now: now.toISOString() };
  const evaluations = Object.entries({
    health: supabaseAdmin.rpc("evaluate_operational_health", args),
    valuation: supabaseAdmin.rpc("evaluate_market_valuation_health", args),
    pipeline: supabaseAdmin.rpc("observe_autonomous_pipeline", args),
    // Progression de l'agent d'information (mission en envoi, réponse en file, exécution bloquée),
    // évaluation séparée de evaluate_operational_health.
    informationAgent: supabaseAdmin.rpc("evaluate_information_agent_health", args),
    // Pilote de l'agent muet : la règle est en TypeScript (plage d'envoi à l'heure de Paris, passages
    // planifiés seulement), seule l'alerte est écrite en base.
    informationAgentAutopilot: evaluateAutopilotSilence(now).then((data) => ({
      data,
      error: null,
    })),
    // Mode réel refusé par le contrôle de préparation depuis plus de 24 heures : même partage.
    informationAgentBlockage: evaluateAutopilotBlockage(now).then((data) => ({
      data,
      error: null,
    })),
    // Mode réel dont les passages tournent mais n'envoient rien depuis deux jours ouvrés : même partage.
    informationAgentNoSend: evaluateAutopilotNoSend(now).then((data) => ({ data, error: null })),
    informationAgentTechnicalPause: evaluateAutopilotTechnicalPause().then((data) => ({
      data,
      error: null,
    })),
    // Sonde d'aller-retour non revenue, réponses et informations en attente de relecture (20270101100000).
    informationAgentFollowup: supabaseAdmin.rpc("evaluate_information_agent_followup_health", args),
    // Visite publiée sans relecture, puis retirée de la fiche (migration 20270105003410).
    informationAgentWithdrawnVisits: supabaseAdmin.rpc(
      "evaluate_information_agent_withdrawn_visits",
      args,
    ),
    // Demandes de droits : alertes d'échéance (`compliance.privacy_requests.*`) et reprise des emails de
    // suivi en attente. Avant la migration 20261202100000, l'évaluation est sautée sans erreur.
    privacyRequests: followUpPrivacyRequests(now).then((data) => ({ data, error: null })),
    // Pannes des lectures par IA de la fiche (`dossier_ai.calls.failing`, migration 20261213100200).
    // Avant la migration, l'évaluation est sautée sans erreur (`migration_pending`) ; toute autre erreur
    // remonte.
    dossierAi: supabaseAdmin
      .rpc("evaluate_dossier_ai_health", args)
      .then(({ data, error }) =>
        error?.code === "PGRST202"
          ? { data: "migration_pending" as const, error: null }
          : { data, error },
      ),
    // Refus du webhook Stripe et échecs non rattrapés (`stripe.webhook.rejected`,
    // `stripe.webhook.unrecovered`, migration 20261230100000).
    stripeWebhook: supabaseAdmin.rpc("evaluate_stripe_webhook_signals", args),
    // Ventes masquées ou annonces refusées en hausse (`catalogue.withheld_sales.rise`), et leur cliché
    // quotidien (migration 20270103160000).
    withheldSales: supabaseAdmin.rpc("evaluate_withheld_sales_health", args),
  });
  const results = await Promise.allSettled(evaluations.map(([, evaluation]) => evaluation));
  // Deliver incidents even when an independent evaluator fails.
  const delivery = await deliverOperationalAlertNotifications();
  // Après les évaluations : le résumé du matin lit les alertes telles qu'elles viennent d'être mises à jour. Son
  // échec a sa propre exécution en échec : il ne met pas cette tâche en retard, et le passage suivant le refait.
  const digest = await sendDueOperationalAlertDigest({ now }).catch((error: unknown) => {
    logCron("error", {
      status: "alert_digest_unavailable",
      message: operationalErrorMessage(error),
    });
    return { ok: false, sent: 0 };
  });
  // Après le suivi des demandes, qui écrit aussi dans leur `metadata`, et après la remise des alertes, qu'un
  // effacement long ne doit pas retarder. Ne lève jamais.
  const approvedErasure = await runApprovedErasure(now);
  const failures = results.flatMap((result) =>
    result.status === "rejected"
      ? [operationalErrorMessage(result.reason)]
      : result.value.error
        ? [result.value.error.message ?? "Health evaluation failed"]
        : [],
  );
  if (!delivery.configured) {
    failures.push("No external operational alert channel is configured.");
  }
  if (delivery.failed > 0) {
    failures.push(`${delivery.failed} external operational alert delivery(ies) failed.`);
  }
  if (failures.length) throw new Error(failures.join("; "));
  return {
    ...Object.fromEntries(
      evaluations.map(([name], index) => {
        const result = results[index];
        return [name, result.status === "fulfilled" ? (result.value.data ?? {}) : {}];
      }),
    ),
    approvedErasure,
    externalAlerts: delivery,
    alertDigest: digest,
  };
}
