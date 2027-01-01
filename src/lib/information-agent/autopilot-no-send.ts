import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { autopilotSuspension } from "@/lib/information-agent/autopilot-rules";
import {
  loadAutopilotSettings,
  loadLastWorkingAutopilotRun,
  syncAutopilotWarning,
} from "@/lib/information-agent/autopilot-settings";
import { topAutopilotSkips } from "@/lib/information-agent/autopilot-view";
import { nextWorkingDay } from "@/lib/information-agent/paris-time";
import { parisDateKey } from "@/lib/paris-time";

const NO_SEND_WARNING = "no_send";

/** Dernier envoi du pilote et dernière mise en mode réel, nuls s'il n'y en a pas. */
async function loadLastSendAndLiveStart(): Promise<[string | null, string | null]> {
  const events = () => supabaseAdmin.from("information_agent_autopilot_events").select("at");
  const [sent, live] = await Promise.all([
    events().eq("kind", "sent").order("at", { ascending: false }).limit(1),
    events()
      .eq("kind", "mode_changed")
      .eq("after_values->>mode", "live")
      .order("at", { ascending: false })
      .limit(1),
  ]);
  if (sent.error) throw sent.error;
  if (live.error) throw live.error;
  return [sent.data?.[0]?.at ?? null, live.data?.[0]?.at ?? null];
}

/**
 * Avertissement `information_agent.autopilot.warning.no_send`, évalué par la santé opérationnelle : en mode réel, le
 * pilote examine la file mais n'a rien envoyé pendant deux jours ouvrés complets (jours fériés exclus), comptés depuis
 * son dernier envoi, sa mise en mode réel ou la fin d'une pause. Aucun passage, ou passages tous refusés :
 * `autopilot.silent` et `autopilot.blocked` le disent déjà. Il se referme au premier envoi (la base ne le résout
 * qu'après deux heures calmes). Une lecture ou une écriture impossible est propagée : l'alerte garde son état.
 */
export async function evaluateAutopilotNoSend(now: Date): Promise<{ active: boolean }> {
  const settings = await loadAutopilotSettings();
  if (settings.mode !== "live" || autopilotSuspension(settings, now) !== null) {
    await syncAutopilotWarning(NO_SEND_WARNING, false);
    return { active: false };
  }
  const [[lastSentAt, liveSince], lastRun] = await Promise.all([
    loadLastSendAndLiveStart(),
    loadLastWorkingAutopilotRun(),
  ]);
  const starts = [lastSentAt, liveSince, settings.pausedUntil].flatMap((at) =>
    at ? [Date.parse(at)] : [],
  );
  const startDay = starts.length ? parisDateKey(new Date(Math.max(...starts))) : null;
  const active =
    startDay !== null &&
    parisDateKey(now) > nextWorkingDay(nextWorkingDay(startDay)) &&
    lastRun !== null &&
    parisDateKey(new Date(lastRun.at)) > startDay;
  const [main] = topAutopilotSkips(lastRun?.details, 1);
  await syncAutopilotWarning(NO_SEND_WARNING, active, {
    last_sent_at: lastSentAt,
    main_reason: main?.label ?? "aucune vente écartée au dernier passage",
    main_reason_count: main?.count ?? 0,
    runbook: "docs/runbooks/information-agent.md, « Mode réel sans envoi »",
  });
  return { active };
}
