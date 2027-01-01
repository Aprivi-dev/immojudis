import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  formatInformationAgentOriginDate,
  INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS,
} from "@/lib/information-agent-compliance";
import { PublicApiError } from "@/lib/api-errors";
import { requireInformationAgentContactEmail } from "@/lib/information-agent/contacts";
import { firmMissions } from "@/lib/information-agent/firm-history";
import { escapeLikePattern } from "@/lib/like-pattern";

const COOLDOWN_BLOCKING_MISSION_STATUSES = [
  "approved",
  "sending",
  "sent",
  "replied",
  "completed",
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One email per recipient and per 30 days, all sales combined (plan P4-12). Counts every other
 * mission approved in the window and not failed, sent to the same address or to the same
 * professional under another address (`identityKeys`: `contact@cabinet` then `jean.dupont@cabinet`), or to the same
 * firm when one of the two recipients is only known by its domain (`firm-history.ts`).
 * With `approvedAt` (post-approval check) only strictly older approvals count, which makes
 * concurrent approvals deterministic: the earliest one proceeds, the others stand down. Without
 * `missionId` (draft not created yet) every mission counts. A mission whose send « needs checking »
 * (Resend timed out, the email may have gone out: `metadata.send_outcome = "unverified"`, status failed,
 * or draft when a resend was interrupted) counts too, so another mission cannot send a second email to the same recipient.
 */
export async function assertInformationAgentRecipientCooldown({
  email,
  missionId,
  identityKeys = [],
  firmDomain = null,
  approvedAt,
  now = new Date(),
  courtRegistryFallback = false,
}: {
  email: string;
  missionId?: string | null;
  identityKeys?: readonly string[];
  /** Domaine qui identifie à lui seul le destinataire (`recipientOppositionKeys().firmDomain`). */
  firmDomain?: string | null;
  approvedAt?: string | null;
  now?: Date;
  /**
   * Message au greffe du référentiel des tribunaux (origine `court_registry_fallback`) : le délai de 30
   * jours par adresse est levé (décision du propriétaire du 01/11/2026). Le greffe est limité à un message
   * par vente et par tribunal et à un message par tribunal sur sept jours (`court-registry.ts`). Ne jamais
   * passer ce paramètre pour un avocat ou un autre professionnel.
   */
  courtRegistryFallback?: boolean;
}): Promise<void> {
  if (courtRegistryFallback) return;
  const normalized = requireInformationAgentContactEmail(email);
  const since = new Date(
    now.getTime() - INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS * DAY_MS,
  ).toISOString();
  const recent = (unverifiedSend: boolean) => {
    const base = supabaseAdmin
      .from("information_agent_missions")
      .select("id,approved_at")
      .gte("approved_at", since);
    let query = unverifiedSend
      ? base.in("status", ["draft", "failed"]).eq("metadata->>send_outcome", "unverified")
      : base.in("status", [...COOLDOWN_BLOCKING_MISSION_STATUSES]);
    if (missionId) query = query.neq("id", missionId);
    if (approvedAt) query = query.lte("approved_at", approvedAt);
    return query;
  };
  const results = await Promise.all(
    [false, true].flatMap((unverifiedSend) => {
      const firm = firmMissions(recent(unverifiedSend), {
        email: normalized,
        identityKeys,
        firmDomain,
      });
      return [
        recent(unverifiedSend).ilike("recipient_email", escapeLikePattern(normalized)).limit(50),
        ...(identityKeys.length
          ? [
              recent(unverifiedSend)
                .overlaps("recipient_identity_keys", [...identityKeys])
                .limit(50),
            ]
          : []),
        ...(firm ? [firm.limit(50)] : []),
      ];
    }),
  );
  const approvals: number[] = [];
  for (const { data, error } of results) {
    if (error) throw error;
    for (const row of data ?? []) {
      const time = row.approved_at ? Date.parse(row.approved_at) : Number.NaN;
      approvals.push(Number.isNaN(time) ? now.getTime() : time);
    }
  }
  if (approvals.length) {
    const last = new Date(Math.max(...approvals));
    const reopens = new Date(last.getTime() + INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS * DAY_MS);
    throw new PublicApiError(
      `Ce destinataire a déjà été sollicité le ${formatInformationAgentOriginDate(last)}, toutes ventes confondues : un seul email est autorisé par période de ${INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS} jours. Prochain envoi possible à partir du ${formatInformationAgentOriginDate(reopens)}.`,
      409,
    );
  }
}
