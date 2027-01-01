import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  AUTOPILOT_RECIPIENT_TYPES,
  autopilotRecipientType,
  type AutopilotRecipientType,
} from "@/lib/information-agent/autopilot-rules";
import { recipientAddressExclusionKey } from "@/lib/information-agent/opposition-keys";

type CaseMission = {
  recipient_email: string;
  recipient_kind: string;
  recipient_identity_keys: string[] | null;
  metadata: unknown;
};

async function loadCaseMissions(caseId: string): Promise<CaseMission[]> {
  const { data, error } = await supabaseAdmin
    .from("information_agent_missions")
    .select("recipient_email,recipient_kind,recipient_identity_keys,metadata")
    .eq("case_id", caseId)
    .limit(20);
  if (error) throw error;
  return data ?? [];
}

/**
 * Clés à exclure pour cette mission : ses identités, et toujours l'adresse exacte. Le pied du message promet que
 * l'envoi automatique n'écrira plus à cette adresse, quels que soient le nom et la ville de la vente suivante.
 */
function exclusionKeys(mission: CaseMission): string[] {
  return [
    ...(mission.recipient_identity_keys ?? []),
    recipientAddressExclusionKey(mission.recipient_email),
  ];
}

type SuspendableType = Exclude<AutopilotRecipientType, "lawyer">;
type AutopilotHalt = { stopped: boolean; suspendedTypes: SuspendableType[] };
const NO_HALT: AutopilotHalt = { stopped: false, suspendedTypes: [] };

function isSuspendableType(
  type: ReturnType<typeof autopilotRecipientType>,
): type is SuspendableType {
  return type !== "lawyer" && (AUTOPILOT_RECIPIENT_TYPES as readonly unknown[]).includes(type);
}

/**
 * Erreur de destinataire d'un envoi du pilote : la sélection de ce type est à revoir. Un avocat (ou un type que le
 * pilote n'ouvre pas) arrête le pilote ; les autres types du dossier sont seulement retirés des réglages, en un appel.
 * Les deux sont journalisés et ouvrent une alerte critique. Idempotent : un arrêt ou un retrait déjà journalisé pour ce
 * dossier et ce motif n'est pas refait, même si un administrateur a relancé le pilote ou rouvert le type depuis.
 */
async function haltAutopilot(
  missions: readonly CaseMission[],
  reason: string,
  details: { caseId: string; source: "reply" | "admin" },
): Promise<AutopilotHalt> {
  const recorded = await supabaseAdmin
    .from("information_agent_autopilot_events")
    .select("id")
    .in("kind", ["auto_stop", "settings_changed"])
    .eq("reason", reason)
    .eq("details->>caseId", details.caseId)
    .limit(1);
  if (recorded.error) throw recorded.error;
  if ((recorded.data ?? []).length > 0) return NO_HALT;
  const types = [
    ...new Set(
      missions.filter(isAutopilotMission).map((mission) =>
        autopilotRecipientType({
          recipientKind: mission.recipient_kind,
          questionAudience: (mission.metadata as { question_audience?: unknown }).question_audience,
        }),
      ),
    ),
  ];
  const suspendedTypes = types.filter(isSuspendableType);
  const stopped = !types.length || suspendedTypes.length < types.length;
  const { error } = stopped
    ? await supabaseAdmin.rpc("record_information_agent_autopilot_auto_stop", {
        p_reason: reason,
        p_details: details,
      })
    : await supabaseAdmin.rpc("suspend_information_agent_autopilot_recipient_type", {
        p_recipient_types: suspendedTypes,
        p_reason: reason,
        p_details: details,
      });
  if (error) throw error;
  return stopped ? { stopped, suspendedTypes: [] } : { stopped, suspendedTypes };
}

/**
 * Réponse « ce n'est pas moi » (mauvais destinataire), reconnue par la lecture des réponses ou déclarée par un
 * administrateur (bouton « Mauvais destinataire »). Même effet dans les deux cas :
 *
 * - l'identité et l'adresse exacte du destinataire sont exclues du pilote automatique pendant 24 mois
 *   (`information_agent_autopilot_exclusions`, purgée au-delà) : elles ne repassent qu'en validation manuelle ;
 * - si le message venait du pilote (mission marquée `trigger = autopilot`), le pilote est arrêté, ou ce type de
 *   destinataires retiré de ses réglages si ce n'est pas un avocat (`haltAutopilot`, motif `wrong_recipient`) ;
 * - un évènement `wrong_recipient` est journalisé, sans adresse. Il marque le signalement comme traité : il s'écrit en
 *   dernier, pour qu'un passage interrompu avant lui soit repris au rejeu.
 *
 * Aucun envoi : ce module n'écrit que des réglages et un journal.
 */
export async function applyWrongRecipient({
  caseId,
  source,
  actorId,
  reason,
}: {
  caseId: string;
  source: "reply" | "admin";
  /** Administrateur auteur (bouton « Mauvais destinataire »), journalisé avec son motif. */
  actorId?: string;
  reason?: string;
}): Promise<AutopilotHalt & { excludedIdentities: number; alreadyApplied?: boolean }> {
  // Idempotent : un webhook rejoué, ou un second clic, ne duplique ni l'évènement ni l'arrêt.
  const existing = await supabaseAdmin
    .from("information_agent_autopilot_events")
    .select("id")
    .eq("kind", "wrong_recipient")
    .eq("details->>caseId", caseId)
    .limit(1);
  if (existing.error) throw existing.error;
  if ((existing.data ?? []).length > 0) {
    return { ...NO_HALT, excludedIdentities: 0, alreadyApplied: true };
  }
  const missions = await loadCaseMissions(caseId);
  const keys = [...new Set(missions.flatMap(exclusionKeys))];
  const fromAutopilot = missions.some(isAutopilotMission);

  if (keys.length) {
    const { error: exclusionError } = await supabaseAdmin.rpc(
      "record_information_agent_autopilot_exclusions",
      { p_identity_keys: keys, p_reason: "wrong_recipient" },
    );
    if (exclusionError) throw exclusionError;
  }
  const halt = fromAutopilot
    ? await haltAutopilot(missions, "wrong_recipient", { caseId, source })
    : NO_HALT;
  const { error: eventError } = await supabaseAdmin.rpc(
    "record_information_agent_autopilot_event",
    {
      p_kind: "wrong_recipient",
      p_details: {
        caseId,
        source,
        fromAutopilot,
        identities: keys.length,
        ...(actorId ? { actorId } : {}),
        ...(reason ? { reason: reason.replaceAll("@", "(at)").slice(0, 200) } : {}),
      },
    },
  );
  if (eventError) throw eventError;
  return { ...halt, excludedIdentities: keys.length };
}

/** Mission envoyée par le pilote automatique (`metadata.trigger = autopilot`). */
export function isAutopilotMission(mission: { metadata: unknown }): boolean {
  const metadata = mission.metadata;
  return (
    Boolean(metadata) &&
    typeof metadata === "object" &&
    !Array.isArray(metadata) &&
    (metadata as { trigger?: unknown }).trigger === "autopilot"
  );
}

/** Motif d'arrêt du pilote sur un « mauvais destinataire » d'un expéditeur non vérifié. */
const AUTOPILOT_WRONG_RECIPIENT_UNVERIFIED = "wrong_recipient_unverified";

/**
 * « Mauvais destinataire » fort reçu par le jeton de réponse d'un dossier du pilote, d'un expéditeur NON vérifié
 * (authentification non concluante ou autre adresse que le destinataire) : le pilote s'arrête, ou ce type de
 * destinataires est retiré (`haltAutopilot`, motif `wrong_recipient_unverified`), dans le sens protecteur. Rien
 * d'autre : ni exclusion de 24 mois (elle attend la confirmation d'un administrateur, bouton « Mauvais
 * destinataire », `applyWrongRecipient`), ni évènement `wrong_recipient` (qui rendrait cette confirmation sans effet).
 * Rend faux si l'arrêt ou le retrait était déjà fait pour ce dossier (webhook rejoué).
 */
export async function stopAutopilotForUnverifiedWrongRecipient(caseId: string): Promise<boolean> {
  const halt = await haltAutopilot(
    await loadCaseMissions(caseId),
    AUTOPILOT_WRONG_RECIPIENT_UNVERIFIED,
    { caseId, source: "reply" },
  );
  return halt.stopped || halt.suspendedTypes.length > 0;
}
