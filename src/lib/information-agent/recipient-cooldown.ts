import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  formatInformationAgentOriginDate,
  INFORMATION_AGENT_MAX_REQUESTS_PER_PERIOD,
  INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS,
  INFORMATION_AGENT_REPLY_PAUSE_DAYS,
} from "@/lib/information-agent-compliance";
import { PublicApiError } from "@/lib/api-errors";
import { requireInformationAgentContactEmail } from "@/lib/information-agent/contacts";
import { loadAutopilotHistoryFacts } from "@/lib/information-agent/autopilot-facts";
import { replyPauseEnd } from "@/lib/information-agent/autopilot-rules";
import {
  domainAddressPattern,
  firmMissions,
  firmRhythmDomain,
} from "@/lib/information-agent/firm-history";
import { escapeLikePattern } from "@/lib/like-pattern";

const COOLDOWN_BLOCKING_MISSION_STATUSES = [
  "approved",
  "sending",
  "sent",
  "replied",
  "completed",
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const COOLDOWN_MS = INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS * DAY_MS;

const SENT_MISSIONS_READ = 50;

/** Demande déjà faite au destinataire. Sans vente ni dossier : la vente a été supprimée, la demande compte encore. */
type CountedRequest = {
  id: string;
  recipient_email: string;
  sale_id: string | null;
  approved_at: string | null;
  replied_at: string | null;
  reply_pause_days: string | null;
  reply_awaits_review: string | null;
};

type Recipient = { email: string; identityKeys: readonly string[]; firmDomain: string | null };

/** Une vente signalée comme copie probable d'une autre (ou introuvable) : ce n'est peut-être pas une AUTRE vente. */
async function mayBeDuplicateSale(
  saleId: string,
  requests: readonly CountedRequest[],
): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("auction_sales")
    .select("id,quality_flags")
    .in("id", [saleId, ...requests.flatMap(({ sale_id }) => sale_id ?? [])]);
  if (error) throw error;
  return (
    !data?.some(({ id }) => id === saleId) ||
    data.some(
      ({ quality_flags }) =>
        Array.isArray(quality_flags) && quality_flags.includes("probable_duplicate"),
    )
  );
}

/**
 * Date à partir de laquelle une demande sur une AUTRE vente est permise avant la fin des 30 jours. Nulle si une demande
 * comptée est sans réponse, porte sur la même vente ou une copie probable, ou a reçu une réponse qui ne ramène pas le
 * délai (`reply-pause.ts`). Toutes les réponses du destinataire comptent, pas seulement celles de ces demandes.
 */
async function nextRequestAfterReply(
  requests: readonly CountedRequest[],
  saleId: string | null,
  recipient: Recipient,
  now: Date,
): Promise<number | null> {
  if (
    !saleId ||
    requests.some(
      (request) =>
        request.sale_id === saleId ||
        !request.replied_at ||
        Number(request.reply_pause_days) !== INFORMATION_AGENT_REPLY_PAUSE_DAYS,
    ) ||
    (await mayBeDuplicateSale(saleId, requests))
  ) {
    return null;
  }
  return replyPauseEnd(await loadAutopilotHistoryFacts(recipient.email, recipient, now));
}

/**
 * Envois du journal central à cette adresse ou à ce cabinet (`firmRhythmDomain`) que les demandes connues n'expliquent
 * pas : leurs demandes ont été supprimées avec la vente. Rend le plus récent des envois du journal, ou nul.
 */
async function unexplainedLoggedSend(
  requests: readonly CountedRequest[],
  recipient: Recipient,
  since: string,
): Promise<number | null> {
  const sends = () =>
    supabaseAdmin
      .from("email_send_log")
      .select("id,created_at")
      .eq("template_key", "agent_request")
      .neq("mode", "test")
      .gte("created_at", since);
  const domain = firmRhythmDomain(recipient);
  const results = await Promise.all([
    sends()
      .eq("to_address", recipient.email)
      .order("created_at", { ascending: false })
      .limit(SENT_MISSIONS_READ),
    ...(domain
      ? [
          sends()
            .like("to_address", domainAddressPattern(domain))
            .order("created_at", { ascending: false })
            .limit(SENT_MISSIONS_READ),
        ]
      : []),
  ]);
  const logged = new Map<string, number>();
  for (const { data, error } of results) {
    if (error) throw error;
    for (const row of data ?? []) logged.set(row.id, Date.parse(row.created_at));
  }
  const known = requests.filter(({ recipient_email }) => {
    const address = recipient_email.toLowerCase();
    return address === recipient.email || (domain !== null && address.endsWith(`@${domain}`));
  });
  return logged.size > known.length ? Math.max(...logged.values()) : null;
}

/**
 * One email per recipient and per 30 days, all sales combined (plan P4-12). Counts every other
 * mission approved in the window and not failed, sent to the same address or to the same
 * professional under another address (`identityKeys`: `contact@cabinet` then `jean.dupont@cabinet`), or to the same
 * firm when one of the two recipients is only known by its domain (`firm-history.ts`).
 * Exception: `INFORMATION_AGENT_REPLY_PAUSE_DAYS` after the recipient's last reply (`nextRequestAfterReply`), up to
 * `INFORMATION_AGENT_MAX_REQUESTS_PER_PERIOD` requests in the window.
 * With `approvedAt` (post-approval check) only strictly older approvals count, which makes
 * concurrent approvals deterministic: the earliest one proceeds, the others stand down. Without
 * `missionId` (draft not created yet) every mission counts. A mission whose send « needs checking »
 * (Resend timed out, the email may have gone out: `metadata.send_outcome = "unverified"`, status failed,
 * or draft when a resend was interrupted) counts too, so another mission cannot send a second email to the same recipient.
 */
export async function assertInformationAgentRecipientCooldown({
  saleId,
  email,
  missionId,
  identityKeys = [],
  firmDomain = null,
  approvedAt,
  now = new Date(),
  courtRegistryFallback = false,
}: {
  /** Vente de la nouvelle demande ; nulle (inconnue) : aucune exception après une réponse. */
  saleId: string | null;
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
  const recipient: Recipient = {
    email: requireInformationAgentContactEmail(email),
    identityKeys,
    firmDomain,
  };
  const since = new Date(now.getTime() - COOLDOWN_MS).toISOString();
  const sent = () => missionsSince().in("status", [...COOLDOWN_BLOCKING_MISSION_STATUSES]);
  const unverified = () =>
    missionsSince().in("status", ["draft", "failed"]).eq("metadata->>send_outcome", "unverified");
  const awaitingReview = () => missions().eq("metadata->>reply_awaits_review", "true");
  const missions = () => {
    const query = supabaseAdmin
      .from("information_agent_missions")
      .select(
        "id,recipient_email,sale_id,approved_at,replied_at,reply_pause_days:metadata->>reply_pause_days,reply_awaits_review:metadata->>reply_awaits_review",
      );
    return missionId ? query.neq("id", missionId) : query;
  };
  const missionsSince = () => {
    const query = missions().gte("approved_at", since);
    return approvedAt ? query.lte("approved_at", approvedAt) : query;
  };
  const read = async (query: () => ReturnType<typeof missions>): Promise<CountedRequest[]> => {
    const firm = firmMissions(query(), recipient);
    const results = await Promise.all(
      [
        query().ilike("recipient_email", escapeLikePattern(recipient.email)),
        ...(identityKeys.length
          ? [query().overlaps("recipient_identity_keys", [...identityKeys])]
          : []),
        ...(firm ? [firm] : []),
      ].map((filtered) =>
        filtered.order("sent_at", { ascending: false }).limit(SENT_MISSIONS_READ),
      ),
    );
    return results.flatMap(({ data, error }) => {
      if (error) throw error;
      return data ?? [];
    });
  };
  // Réponse arrivée après la suppression de sa vente, donc sans dossier : elle peut être une opposition.
  const readUnrouted = async () => {
    const { data, error } = await supabaseAdmin
      .from("information_agent_unrouted_messages")
      .select("id")
      .eq("status", "pending")
      .eq("sender_email", recipient.email)
      .limit(1);
    if (error) throw error;
    return data ?? [];
  };
  const [sentRequests, unverifiedRequests, awaiting, unrouted] = await Promise.all([
    read(sent),
    read(unverified),
    read(awaitingReview),
    readUnrouted(),
  ]);
  if (awaiting.some(({ reply_awaits_review }) => reply_awaits_review === "true")) {
    throw new PublicApiError(
      "Ce destinataire a déjà été sollicité et sa réponse attend une relecture (opposition ou demande sur ses données possible). Traitez-la dans Agent IA › Réponses avant tout nouvel envoi.",
      409,
    );
  }
  if (unrouted.length) {
    throw new PublicApiError(
      "Ce destinataire a déjà été sollicité et un message reçu de lui, sans dossier, attend une relecture. Traitez-le dans Agent IA › Réponses, « Messages non rattachés », avant tout nouvel envoi.",
      409,
    );
  }
  // Une même demande peut répondre à plusieurs lectures.
  const requests = [
    ...new Map([...sentRequests, ...unverifiedRequests].map((row) => [row.id, row])).values(),
  ];
  const loggedSend = await unexplainedLoggedSend(requests, recipient, since);
  if (!requests.length && loggedSend === null) return;
  const approvals = requests
    .map(({ approved_at }) => {
      const time = Date.parse(approved_at ?? "");
      return Number.isNaN(time) ? now.getTime() : time;
    })
    .concat(loggedSend ?? [])
    .sort((left, right) => right - left);
  const afterReply =
    loggedSend === null ? await nextRequestAfterReply(requests, saleId, recipient, now) : null;
  // Plafond atteint : la plus ancienne des demandes qui le remplissent doit d'abord sortir de la période.
  const capped = approvals[INFORMATION_AGENT_MAX_REQUESTS_PER_PERIOD - 1];
  const reopens = Math.min(
    approvals[0] + COOLDOWN_MS,
    afterReply === null
      ? Infinity
      : Math.max(afterReply, capped === undefined ? 0 : capped + COOLDOWN_MS),
  );
  if (afterReply !== null && reopens <= now.getTime()) return;
  const exception =
    afterReply === null
      ? ""
      : `, ou ${INFORMATION_AGENT_REPLY_PAUSE_DAYS} jours après sa réponse, dans la limite de ${INFORMATION_AGENT_MAX_REQUESTS_PER_PERIOD} demandes`;
  const day = (time: number) => formatInformationAgentOriginDate(new Date(time));
  throw new PublicApiError(
    `Ce destinataire a déjà été sollicité le ${day(approvals[0])}, toutes ventes confondues : un seul email est autorisé par période de ${INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS} jours${exception}. Prochain envoi possible à partir du ${day(reopens)}.`,
    409,
  );
}
