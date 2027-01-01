import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { isAgentFoundRecipient } from "@/lib/information-agent/address-search";
import {
  autopilotRecipientType,
  isAutopilotRecipientType,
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

/** Exclut ces clés du pilote. Une clé déjà exclue garde sa date : un rejeu n'ajoute rien. */
async function excludeFromAutopilot(keys: string[]): Promise<void> {
  if (!keys.length) return;
  const { error } = await supabaseAdmin.rpc("record_information_agent_autopilot_exclusions", {
    p_identity_keys: keys,
    p_reason: "wrong_recipient",
  });
  if (error) throw error;
}

type SuspendableType = Exclude<AutopilotRecipientType, "lawyer">;
type AutopilotHalt = {
  stopped: boolean;
  suspendedTypes: SuspendableType[];
  /** Adresse retrouvée par l'agent : seul ce réglage s'est fermé. */
  searchedAddressesClosed?: boolean;
};
const NO_HALT: AutopilotHalt = { stopped: false, suspendedTypes: [] };

function isSuspendableType(type: string | null): type is SuspendableType {
  return type !== "lawyer" && isAutopilotRecipientType(type);
}

/**
 * Erreur de destinataire d'un envoi du pilote : la sélection de ce type est à revoir. Un avocat (ou un type que le
 * pilote n'ouvre pas) arrête le pilote ; les autres types du dossier sont seulement retirés des réglages, en un appel. Une
 * adresse que l'agent a retrouvée ne met en cause que la recherche : seul son réglage se ferme.
 * Les deux sont journalisés et ouvrent une alerte critique ; un type déjà fermé est journalisé sans alerte. Idempotent : un
 * dossier déjà journalisé pour ce motif n'est pas repris, même si un administrateur a relancé le pilote ou rouvert le type.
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
  const sent = missions.filter(isAutopilotMission);
  if (sent.length && sent.every(isSearchedAddressMission)) {
    return {
      ...NO_HALT,
      searchedAddressesClosed: await closeSearchedAddresses(reason, details.caseId, details.source),
    };
  }
  const types = [
    ...new Set(
      sent.map((mission) => {
        const metadata = mission.metadata as Record<string, unknown>;
        return autopilotRecipientType({
          recipientKind: mission.recipient_kind,
          questionAudience: metadata.question_audience,
          recipientOrigin: metadata.address_origin,
        });
      }),
    ),
  ];
  const suspendable = types.filter(isSuspendableType);
  if (!types.length || suspendable.length < types.length) {
    const { error } = await supabaseAdmin.rpc("record_information_agent_autopilot_auto_stop", {
      p_reason: reason,
      p_details: details,
    });
    if (error) throw error;
    return { stopped: true, suspendedTypes: [] };
  }
  const { data, error } = await supabaseAdmin.rpc(
    "suspend_information_agent_autopilot_recipient_type",
    { p_recipient_types: suspendable, p_reason: reason, p_details: details },
  );
  if (error) throw error;
  return { stopped: false, suspendedTypes: data.filter(isSuspendableType) };
}

/**
 * Réponse « ce n'est pas moi » (mauvais destinataire), reconnue par la lecture des réponses ou déclarée par un
 * administrateur (bouton « Mauvais destinataire »). Même effet dans les deux cas :
 *
 * - l'identité et l'adresse exacte du destinataire sont exclues du pilote automatique pendant 24 mois
 *   (`information_agent_autopilot_exclusions`, purgée au-delà) : elles ne repassent qu'en validation manuelle ;
 * - si le message venait du pilote (mission marquée `trigger = autopilot`), le pilote est arrêté, ou ce type de
 *   destinataires retiré de ses réglages si ce n'est pas un avocat, ou les seules adresses retrouvées par recherche
 *   fermées si c'en était une (`haltAutopilot`, motif `wrong_recipient`) ;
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

  await excludeFromAutopilot(keys);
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

function isSearchedAddressMission(mission: CaseMission): boolean {
  return isAgentFoundRecipient(mission, mission.recipient_email);
}

/** Ferme les seules adresses retrouvées par recherche ; faux si le dossier l'avait déjà fait ou si elles l'étaient. */
async function closeSearchedAddresses(
  reason: string,
  caseId: string,
  source: "reply" | "admin" | "bounce",
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc(
    "close_information_agent_autopilot_searched_addresses",
    { p_reason: reason, p_case_id: caseId, p_source: source },
  );
  if (error) throw error;
  return data;
}

/**
 * Rebond définitif d'un message du pilote à une adresse retrouvée par recherche : la recherche s'est trompée, seul son
 * réglage se ferme. Les seuils de rebonds du pilote comptent ce message comme les autres.
 */
export async function closeSearchedAddressesAfterBounce(emailId: string | null): Promise<void> {
  if (!emailId) return;
  const { data, error } = await supabaseAdmin
    .from("information_agent_missions")
    .select("case_id,recipient_email,recipient_kind,recipient_identity_keys,metadata")
    .eq("provider_message_id", emailId)
    .limit(5);
  if (error) throw error;
  const mission = (data ?? []).find(
    (row) => isAutopilotMission(row) && isSearchedAddressMission(row),
  );
  if (mission?.case_id) {
    await closeSearchedAddresses("searched_address_bounced", mission.case_id, "bounce");
  }
}

/** Motif d'arrêt du pilote sur un « mauvais destinataire » d'un expéditeur non vérifié. */
const AUTOPILOT_WRONG_RECIPIENT_UNVERIFIED = "wrong_recipient_unverified";

/**
 * « Mauvais destinataire » fort reçu par le jeton de réponse d'un dossier du pilote, d'un expéditeur NON vérifié
 * (authentification non concluante ou autre adresse que le destinataire) : l'adresse que nous avons sollicitée est exclue
 * 24 mois, comme le promet le pied du message, puis le pilote s'arrête, ou ce type de destinataires est retiré
 * (`haltAutopilot`, motif `wrong_recipient_unverified`). L'adresse de l'expéditeur n'est jamais exclue ; l'identité de la
 * personne attend la confirmation d'un administrateur (bouton « Mauvais destinataire », `applyWrongRecipient`). Aucun
 * évènement `wrong_recipient` : il rendrait cette confirmation sans effet.
 * Rend vrai si cet appel a arrêté le pilote, retiré un type ou fermé les adresses retrouvées par recherche.
 */
export async function stopAutopilotForUnverifiedWrongRecipient(caseId: string): Promise<boolean> {
  const missions = await loadCaseMissions(caseId);
  await excludeFromAutopilot([
    ...new Set(missions.map((mission) => recipientAddressExclusionKey(mission.recipient_email))),
  ]);
  const halt = await haltAutopilot(missions, AUTOPILOT_WRONG_RECIPIENT_UNVERIFIED, {
    caseId,
    source: "reply",
  });
  return halt.stopped || halt.suspendedTypes.length > 0 || Boolean(halt.searchedAddressesClosed);
}
