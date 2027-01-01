import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  loadAutopilotSettings,
  syncAutopilotWarning,
} from "@/lib/information-agent/autopilot-settings";
import { autopilotCodeLabel } from "@/lib/information-agent/autopilot-view";

const OUTCOMES = ["none", "paused", "resumed", "stopped"] as const;
/** `none` : plus de pause technique (levée ou remplacée par un arrêt). */
type TechnicalPauseOutcome = (typeof OUTCOMES)[number];

/** La base décide, sous verrou : attendre, reprendre, ou arrêter le pilote quand la panne dure. */
export async function reviewAutopilotTechnicalPause(): Promise<TechnicalPauseOutcome> {
  const { data, error } = await supabaseAdmin.rpc(
    "review_information_agent_autopilot_technical_pause",
  );
  if (error) throw error;
  const outcome = OUTCOMES.find((known) => known === data);
  if (!outcome) throw new Error("Unknown technical pause outcome");
  return outcome;
}

/**
 * Avertissement `information_agent.autopilot.warning.technical_pause`, évalué par la santé opérationnelle : elle tourne
 * aussi pilote éteint, donc l'alerte se referme après une reprise comme après un arrêt.
 */
export async function evaluateAutopilotTechnicalPause(): Promise<{ paused: boolean }> {
  const { technicalPauseReason, pausedUntil } = await loadAutopilotSettings();
  const paused = technicalPauseReason !== null;
  await syncAutopilotWarning(
    "technical_pause",
    paused,
    paused
      ? {
          cause: autopilotCodeLabel(technicalPauseReason) ?? technicalPauseReason,
          resume_at: pausedUntil,
          runbook: "docs/runbooks/information-agent.md, « Pause technique »",
        }
      : undefined,
  );
  return { paused };
}
