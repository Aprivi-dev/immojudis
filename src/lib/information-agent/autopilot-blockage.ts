import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { autopilotReadinessLabel } from "@/lib/information-agent/autopilot-readiness";
import {
  AUTOPILOT_MANUAL_RUN_MARK,
  autopilotSuspension,
} from "@/lib/information-agent/autopilot-rules";
import { loadAutopilotSettings } from "@/lib/information-agent/autopilot-settings";

/** Durée entre le premier et le dernier refus au-delà de laquelle l'alerte s'ouvre. */
const AUTOPILOT_BLOCKED_AFTER_HOURS = 24;
/** Passages refusés avant tout envoi : contrôle de préparation, ou preuve d'aller-retour illisible. */
const BLOCKED_RUN_CODES = ["not_ready", "roundtrip_proof_error"] as const;

type AutopilotBlockage = {
  blocked: boolean;
  /** Premier passage refusé depuis le dernier passage qui a pu travailler. */
  since: string | null;
  /** Ce qui a causé le dernier refus, en clair. */
  failedChecks: string[];
};

async function loadAutopilotBlockage(): Promise<AutopilotBlockage> {
  const scheduledRuns = () =>
    supabaseAdmin
      .from("information_agent_autopilot_events")
      .select("at,details")
      .eq("kind", "run")
      .not("details", "cs", JSON.stringify(AUTOPILOT_MANUAL_RUN_MARK));
  // Dernier passage qui a franchi le contrôle de préparation.
  const { data: working, error: workingError } = await scheduledRuns()
    .or(`details->>code.is.null,details->>code.not.in.(${BLOCKED_RUN_CODES.join(",")})`)
    .order("at", { ascending: false })
    .limit(1);
  if (workingError) throw workingError;
  const refusals = () => {
    const query = scheduledRuns().in("details->>code", [...BLOCKED_RUN_CODES]);
    return working?.[0] ? query.gt("at", working[0].at) : query;
  };
  const [first, last] = await Promise.all([
    refusals().order("at", { ascending: true }).limit(1),
    refusals().order("at", { ascending: false }).limit(1),
  ]);
  if (first.error) throw first.error;
  if (last.error) throw last.error;
  const since = first.data?.[0]?.at ?? null;
  const lastRefusal = last.data?.[0];
  const { code, failed } = (lastRefusal?.details ?? {}) as { code?: unknown; failed?: unknown };
  return {
    // Entre deux refus, et non jusqu'à maintenant : un seul refus le vendredi soir n'est pas un blocage du week-end.
    blocked:
      since !== null &&
      lastRefusal !== undefined &&
      Date.parse(lastRefusal.at) - Date.parse(since) >
        AUTOPILOT_BLOCKED_AFTER_HOURS * 60 * 60 * 1000,
    since,
    failedChecks:
      code === "roundtrip_proof_error"
        ? ["Preuve d’aller-retour illisible (base de données)"]
        : (Array.isArray(failed) ? failed : []).map((key) => autopilotReadinessLabel(String(key))),
  };
}

/**
 * Alerte critique `information_agent.autopilot.blocked`, évaluée par la santé opérationnelle : le mode réel est
 * demandé, mais chaque passage est refusé avant tout envoi depuis plus de 24 heures. Elle se referme
 * dès qu'un passage le franchit (la base ne la résout qu'après deux heures calmes). Une lecture ou une écriture
 * impossible est propagée : l'alerte garde son état.
 */
export async function evaluateAutopilotBlockage(now: Date): Promise<{ blocked: boolean }> {
  const settings = await loadAutopilotSettings();
  // Éteint, arrêté automatiquement ou en pause : une autre règle, ou un humain, l'a voulu.
  const expectedToSend = settings.mode === "live" && autopilotSuspension(settings, now) === null;
  const { blocked, since, failedChecks } = expectedToSend
    ? await loadAutopilotBlockage()
    : { blocked: false, since: null, failedChecks: [] };
  const { error } = await supabaseAdmin.rpc("sync_information_agent_autopilot_blocked_alert", {
    p_active: blocked,
    p_details: {
      since,
      failed_checks: failedChecks,
      runbook: "docs/runbooks/information-agent.md, « Mode réel bloqué »",
    },
  });
  if (error) throw error;
  return { blocked };
}
