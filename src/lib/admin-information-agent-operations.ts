import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  buildInformationAgentOperationsView,
  type InformationAgentIndicatorsRaw,
  type InformationAgentOperationsView,
} from "@/lib/information-agent/operations-view";
import { loadRoundtripProof } from "@/lib/information-agent/autopilot-readiness";
import { loadAutopilotSettings } from "@/lib/information-agent/autopilot-settings";
import { loadRoundtripProbeOutlook } from "@/lib/information-agent/roundtrip-probe";
import { assertAdminAuth } from "@/lib/admin-auth.server";

export async function getAdminInformationAgentOperations(
  authToken: string,
  now = new Date(),
): Promise<InformationAgentOperationsView> {
  await assertAdminAuth(authToken);
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const [indicators, proof, settings] = await Promise.all([
    supabaseAdmin.rpc("information_agent_indicators", {
      p_since: since,
      p_now: now.toISOString(),
    }),
    loadRoundtripProof(now),
    loadAutopilotSettings(),
  ]);
  if (indicators.error) throw indicators.error;
  const provenAt = proof?.provenAt ?? null;
  return buildInformationAgentOperationsView(
    indicators.data as unknown as InformationAgentIndicatorsRaw,
    provenAt,
    await loadRoundtripProbeOutlook({ settings, provenAt, env: process.env, now }),
    now,
  );
}

/** « J'ai vérifié l'aller-retour réel » : enregistre la date, utilisée par le contrôle du pilote (lot 2). */
export async function attestAdminInformationAgentRoundtrip(
  authToken: string,
): Promise<InformationAgentOperationsView> {
  const auth = await assertAdminAuth(authToken);
  const { error } = await supabaseAdmin.rpc("attest_information_agent_roundtrip", {
    p_admin_id: auth.userId,
  });
  if (error) throw error;
  return getAdminInformationAgentOperations(authToken);
}
