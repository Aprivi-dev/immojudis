import "server-only";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { asJson } from "@/lib/supabase-json";
import { resolveTransactionalEmailConfig, type ResendEmailMessage } from "@/lib/email-alerts";
import { ResendRejectedError, sendFailureDetail } from "@/lib/resend-limits";
import { sendTrackedEmail } from "@/lib/send-tracked-email";
import { cleanSaleTitle } from "@/lib/sale-title";
import { asRecord, escapeHtml, numberValue, trimmedStringValue } from "@/lib/guards";
import {
  emailButton,
  emailEyebrow,
  emailHeading,
  emailKeyValueRows,
  emailLayout,
  emailParagraph,
} from "@/lib/email-layout";
import { assertAdminAuth } from "@/lib/admin-auth.server";
import { PublicApiError } from "@/lib/api-errors";
import { recognizedBarKey } from "@/lib/lawyer-bar";
import { errorCode } from "@/lib/log-error-code";
import { resolveSaleBarAssociation } from "@/lib/sale-lawyer-bar";
import { contactMethodLabel } from "@/lib/lawyer-contact-method";
import {
  OPEN_LAWYER_REFERRAL_STATUSES,
  lawyerEmailSent,
  readLawyerEmailTrace,
  readPreviousLawyerDeliveries,
  sendsLawyerReferralEmail,
  type LawyerEmailTrace,
  type PreviousLawyerDelivery,
} from "@/lib/lawyer-referral-delivery";
import type { AdminPageQuery } from "@/lib/admin-page-query";
import { ADMIN_PAGE_SIZE, adminPageMeta, type AdminPageMeta } from "@/lib/admin-pagination";
import { formatPrice } from "@/lib/format/numbers";

type LawyerReferralMatchingStatus = "unmatched" | "matched" | "manual_review";
type LawyerReferralRow = Database["public"]["Tables"]["lawyer_referral_requests"]["Row"];
type LawyerReferralUpdate = Database["public"]["Tables"]["lawyer_referral_requests"]["Update"];
type ReferencedLawyerRow = Database["public"]["Tables"]["referenced_lawyers"]["Row"];
type ReferencedLawyerEmailTarget = Pick<
  ReferencedLawyerRow,
  "id" | "display_name" | "firm_name" | "email" | "bar_association" | "city" | "department"
>;
type AssignableReferencedLawyer = Pick<
  ReferencedLawyerRow,
  | "id"
  | "status"
  | "paid_placement_status"
  | "accepts_judicial_auctions"
  | "paid_placement_starts_at"
  | "paid_placement_ends_at"
>;

type AdminLawyerReferralEmailDelivery = LawyerEmailTrace & {
  provider: "resend";
  recipient: string | null;
  messageId: string | null;
  detail: string | null;
  attemptedAt: string;
};

type LawyerReferralEmailDeliveryState = Pick<
  LawyerReferralRow,
  "sent_at" | "requested_lawyer_id" | "metadata"
>;

const referralStatusSchema = z.enum([
  "new",
  "manual_review",
  "sent_to_lawyer",
  "responded",
  "closed",
  "cancelled",
]);

const optionalUuidSchema = z
  .string()
  .trim()
  .guid()
  .nullable()
  .optional()
  .or(z.literal("").transform(() => null));

export const adminLawyerReferralUpdateInputSchema = z.object({
  id: z.string().guid(),
  // Version affichée à l'écran, telle que la base l'a rendue : un `Date` en perdrait les microsecondes.
  updatedAt: z.string().datetime({ offset: true }),
  status: referralStatusSchema,
  requestedLawyerId: optionalUuidSchema,
  adminNotes: z
    .string()
    .trim()
    .max(2_000)
    .nullable()
    .optional()
    .transform((value) => (value ? value : null)),
});

export type AdminLawyerReferralUpdateInput = z.input<typeof adminLawyerReferralUpdateInputSchema>;
export type AdminLawyerReferralUpdatePayload = z.output<
  typeof adminLawyerReferralUpdateInputSchema
>;

export type AdminLawyerReferralLawyerOption = {
  id: string;
  displayName: string;
  firmName: string | null;
  barAssociation: string | null;
  /** Barreau reconnu, comparable au `barKey` de la vente ; `null` : absent ou pas reconnu. */
  barKey: string | null;
  city: string | null;
  department: string | null;
};

export type AdminLawyerReferralSummary = {
  id: string;
  status: z.infer<typeof referralStatusSchema>;
  matchingStatus: LawyerReferralMatchingStatus;
  requestedLawyerId: string | null;
  requestedLawyer: AdminLawyerReferralLawyerOption | null;
  requesterEmail: string | null;
  requesterId: string;
  saleId: string | null;
  sale: {
    id: string | null;
    title: string | null;
    city: string | null;
    department: string | null;
    tribunal: string | null;
    tribunalCode: string | null;
    /** Barreau du tribunal de la vente, et sa forme comparable à celle des avocats. */
    barAssociation: string | null;
    barKey: string | null;
    saleDate: string | null;
    startingPriceEur: number | null;
  };
  preferredContactMethod: "email" | "phone" | "either";
  phone: string | null;
  message: string | null;
  financingReady: boolean | null;
  maxBidEur: number | null;
  adminNotes: string | null;
  emailDelivery: AdminLawyerReferralEmailDelivery | null;
  /** Envois aux avocats précédents ; `lawyerName` est `null` si la fiche n'existe plus. */
  previousDeliveries: Array<{
    lawyerName: string | null;
    status: PreviousLawyerDelivery["status"];
    sentAt: string;
  }>;
  assignedAt: string | null;
  sentAt: string | null;
  respondedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AdminLawyerReferralListResponse = AdminPageMeta & {
  requests: AdminLawyerReferralSummary[];
  lawyers: AdminLawyerReferralLawyerOption[];
  openCount: number;
  truncated: boolean;
};

export type AdminLawyerReferralUpdateResponse = {
  request: AdminLawyerReferralSummary;
  /** Issue de l'email envoyé par cette modification ; `null` si elle n'en envoyait pas. */
  emailDelivery: AdminLawyerReferralEmailDelivery | null;
};

/** Une page des demandes ; `offset` et `limit` sont validés par `adminPageQuerySchema` (route). */
export async function listAdminLawyerReferralRequests(
  authToken: string,
  { offset = 0, limit = ADMIN_PAGE_SIZE }: Partial<AdminPageQuery> = {},
): Promise<AdminLawyerReferralListResponse> {
  await assertAdminAuth(authToken);

  const [
    { data: requestRows, error: requestError, count },
    { count: openCount, error: openCountError },
    lawyerOptions,
  ] = await Promise.all([
    supabaseAdmin
      .from("lawyer_referral_requests")
      .select("*", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1),
    supabaseAdmin
      .from("lawyer_referral_requests")
      .select("id", { count: "exact", head: true })
      .in("status", OPEN_LAWYER_REFERRAL_STATUSES),
    listAssignableReferencedLawyers(),
  ]);

  if (requestError) throw requestError;
  if (openCountError) throw openCountError;

  const lawyerById = await getReferencedLawyersById([
    ...(requestRows ?? []).flatMap(referralLawyerIds),
    ...lawyerOptions.map((lawyer) => lawyer.id),
  ]);

  const requests = await Promise.all(
    (requestRows ?? []).map((request) => referralRequestToSummary(request, lawyerById)),
  );

  const total = count ?? requestRows?.length ?? 0;
  return {
    requests,
    lawyers: lawyerOptions,
    openCount: openCount ?? 0,
    truncated: total > (requestRows?.length ?? 0),
    ...adminPageMeta({ offset, limit, total }),
  };
}

export async function updateAdminLawyerReferralRequest({
  authToken,
  input,
}: {
  authToken: string;
  input: AdminLawyerReferralUpdatePayload;
}): Promise<AdminLawyerReferralUpdateResponse> {
  const auth = await assertAdminAuth(authToken);
  const existing = await getReferralRequest(input.id);
  if (existing.updated_at !== input.updatedAt) throw referralChangedError();
  const { assignedLawyerId, sendsEmail } = referralUpdateEffect(existing, input);
  if (sendsEmail) await assertAssignableReferencedLawyer(assignedLawyerId);
  const payload = adminLawyerReferralUpdatePayload({
    existing,
    input,
    updatedBy: auth.userId,
  });

  const { data, error } = await supabaseAdmin
    .from("lawyer_referral_requests")
    .update(payload)
    .eq("id", input.id)
    // Une autre modification a pu passer depuis la lecture ci-dessus.
    .eq("updated_at", existing.updated_at)
    .select("*")
    .maybeSingle();

  if (error) throw error;
  if (!data) throw referralChangedError();

  let requestRow = data;
  if (sendsEmail) {
    const delivery = await dispatchReferencedLawyerEmail({ request: data });
    try {
      requestRow = await recordLawyerReferralEmailDelivery(data, delivery);
    } catch (error) {
      if (delivery.status === "sent") logUnrecordedDelivery(data.id, delivery, error);
      throw error;
    }
  }

  const lawyerById = await getReferencedLawyersById(referralLawyerIds(requestRow));
  return {
    request: await referralRequestToSummary(requestRow, lawyerById),
    emailDelivery: sendsEmail ? referralEmailDelivery(requestRow.metadata) : null,
  };
}

function referralChangedError() {
  return new PublicApiError(
    "Cette demande a été modifiée entre-temps. Vérifiez sa version à jour, puis recommencez.",
    409,
  );
}

/**
 * Avocat assigné par cette modification, et email qu'elle envoie ou non : la trace `pending` enregistrée
 * avec la demande et l'envoi qui la suit partent de la même réponse.
 */
function referralUpdateEffect(
  existing: LawyerReferralEmailDeliveryState,
  input: AdminLawyerReferralUpdatePayload,
): { assignedLawyerId: string | null; sendsEmail: boolean } {
  const assignedLawyerId =
    input.requestedLawyerId === undefined ? existing.requested_lawyer_id : input.requestedLawyerId;
  return {
    assignedLawyerId,
    sendsEmail: shouldDispatchReferencedLawyerEmail({
      existing,
      request: { status: input.status, requested_lawyer_id: assignedLawyerId },
    }),
  };
}

/**
 * Envoi à l'avocat assigné, abouti ou encore à confirmer, à garder quand la demande passe à un autre ; `null`
 * sans trace, ou si l'email n'est pas parti.
 */
function deliveryToKeep({
  requested_lawyer_id: lawyerId,
  sent_at: sentAt,
  metadata,
}: LawyerReferralEmailDeliveryState): PreviousLawyerDelivery | null {
  const trace = referralEmailDelivery(metadata);
  if (!trace || !lawyerId) return null;
  if (trace.status === "pending" && trace.lawyer_id === lawyerId) {
    return { status: "pending", lawyer_id: lawyerId, sent_at: trace.attemptedAt };
  }
  if (!sentAt || !lawyerEmailSent({ lawyerId, sentAt, trace })) return null;
  return { status: "sent", lawyer_id: lawyerId, sent_at: sentAt };
}

function withPreviousDelivery(metadata: unknown, delivery: PreviousLawyerDelivery | null) {
  return {
    ...asRecord(metadata),
    ...(delivery
      ? { previous_lawyer_deliveries: [...readPreviousLawyerDeliveries(metadata), delivery] }
      : {}),
  };
}

export function adminLawyerReferralUpdatePayload({
  existing,
  input,
  updatedBy,
  now = new Date(),
}: {
  existing: Pick<
    LawyerReferralRow,
    | "status"
    | "matching_status"
    | "requested_lawyer_id"
    | "assigned_at"
    | "sent_at"
    | "responded_at"
    | "metadata"
  >;
  input: AdminLawyerReferralUpdatePayload;
  updatedBy: string;
  now?: Date;
}): LawyerReferralUpdate {
  const { assignedLawyerId, sendsEmail } = referralUpdateEffect(existing, input);
  const timestamp = now.toISOString();
  const assignmentChanged = assignedLawyerId !== existing.requested_lawyer_id;

  return {
    status: input.status,
    requested_lawyer_id: assignedLawyerId,
    matching_status: assignedLawyerId
      ? "matched"
      : input.status === "manual_review"
        ? "manual_review"
        : existing.matching_status,
    admin_notes: input.adminNotes,
    assigned_at: assignedLawyerId && !existing.assigned_at ? timestamp : existing.assigned_at,
    sent_at:
      input.status === "sent_to_lawyer" && (!existing.sent_at || assignmentChanged)
        ? timestamp
        : existing.sent_at,
    responded_at:
      input.status === "responded" && !existing.responded_at ? timestamp : existing.responded_at,
    metadata: asJson({
      ...withPreviousDelivery(
        existing.metadata,
        assignmentChanged ? deliveryToKeep(existing) : null,
      ),
      // Même écriture que le statut : un envoi interrompu reste « à envoyer », et la trace d'un autre
      // avocat ne vaut pas pour le nouveau. Sans envoi demandé, l'email au nouvel avocat n'est pas parti.
      ...(sendsEmail || assignmentChanged
        ? {
            lawyer_email_delivery: emailTrace(sendsEmail ? "pending" : "skipped", {
              lawyer_id: assignedLawyerId,
              attemptedAt: timestamp,
            }),
          }
        : {}),
      last_admin_update: {
        updated_by: updatedBy,
        updated_at: timestamp,
        previous_status: existing.status,
        next_status: input.status,
        requested_lawyer_id: assignedLawyerId,
      },
    }),
  };
}

async function getReferralRequest(id: string): Promise<LawyerReferralRow> {
  const { data, error } = await supabaseAdmin
    .from("lawyer_referral_requests")
    .select("*")
    .eq("id", id)
    .single();

  if (error) throw error;
  return data;
}

async function listAssignableReferencedLawyers(): Promise<AdminLawyerReferralLawyerOption[]> {
  const now = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from("referenced_lawyers")
    .select("id,display_name,firm_name,bar_association,city,department,priority_weight")
    .eq("status", "active")
    .in("paid_placement_status", ["trial", "active"])
    .eq("accepts_judicial_auctions", true)
    .or("paid_placement_starts_at.is.null,paid_placement_starts_at.lte." + now)
    .or("paid_placement_ends_at.is.null,paid_placement_ends_at.gte." + now)
    .order("priority_weight", { ascending: false })
    .order("display_name", { ascending: true })
    .limit(100);

  if (error) throw error;
  return (data ?? []).map(referencedLawyerToOption);
}

export function isReferencedLawyerPlacementActive(
  lawyer: Pick<
    AssignableReferencedLawyer,
    | "status"
    | "paid_placement_status"
    | "accepts_judicial_auctions"
    | "paid_placement_starts_at"
    | "paid_placement_ends_at"
  >,
  now = new Date(),
): boolean {
  if (
    lawyer.status !== "active" ||
    !["trial", "active"].includes(lawyer.paid_placement_status) ||
    !lawyer.accepts_judicial_auctions
  ) {
    return false;
  }
  return isPlacementWindowActive(
    lawyer.paid_placement_starts_at,
    lawyer.paid_placement_ends_at,
    now,
  );
}

async function assertAssignableReferencedLawyer(lawyerId: string | null): Promise<void> {
  if (!lawyerId) {
    throw new PublicApiError("Un avocat référencé éligible doit être assigné avant l'envoi.", 422);
  }

  const { data, error } = await supabaseAdmin
    .from("referenced_lawyers")
    .select(
      "id,status,paid_placement_status,accepts_judicial_auctions,paid_placement_starts_at,paid_placement_ends_at",
    )
    .eq("id", lawyerId)
    .maybeSingle();
  if (error) throw error;
  if (!data || !isReferencedLawyerPlacementActive(data)) {
    throw new PublicApiError(
      "Cet avocat n'est pas éligible : fiche active, adjudications acceptées et placement payant en cours requis.",
      409,
    );
  }
}

function isPlacementWindowActive(
  startsAt: string | null,
  endsAt: string | null,
  now: Date,
): boolean {
  const nowTime = now.getTime();
  if (!Number.isFinite(nowTime)) return false;
  const startsTime = parsePlacementDate(startsAt);
  const endsTime = parsePlacementDate(endsAt);
  if (startsAt && startsTime == null) return false;
  if (endsAt && endsTime == null) return false;
  return (startsTime == null || startsTime <= nowTime) && (endsTime == null || endsTime >= nowTime);
}

function parsePlacementDate(value: string | null): number | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

async function getReferencedLawyersById(
  lawyerIds: string[],
): Promise<Map<string, AdminLawyerReferralLawyerOption>> {
  const uniqueIds = Array.from(new Set(lawyerIds.filter(Boolean)));
  if (!uniqueIds.length) return new Map();

  const { data, error } = await supabaseAdmin
    .from("referenced_lawyers")
    .select("id,display_name,firm_name,bar_association,city,department")
    .in("id", uniqueIds);

  if (error) throw error;
  return new Map((data ?? []).map((lawyer) => [lawyer.id, referencedLawyerToOption(lawyer)]));
}

export function shouldDispatchReferencedLawyerEmail({
  existing,
  request,
}: {
  existing: LawyerReferralEmailDeliveryState;
  request: Pick<LawyerReferralRow, "status" | "requested_lawyer_id">;
}): boolean {
  return sendsLawyerReferralEmail(
    {
      lawyerId: existing.requested_lawyer_id,
      sentAt: existing.sent_at,
      trace: readLawyerEmailTrace(existing.metadata),
    },
    { status: request.status, lawyerId: request.requested_lawyer_id },
  );
}

function emailTrace(
  status: AdminLawyerReferralEmailDelivery["status"],
  fields: Pick<AdminLawyerReferralEmailDelivery, "lawyer_id" | "attemptedAt"> &
    Partial<AdminLawyerReferralEmailDelivery>,
): AdminLawyerReferralEmailDelivery {
  return { provider: "resend", recipient: null, messageId: null, detail: null, ...fields, status };
}

/** Envoie l'email et rend son issue ; ne lève pas : toute panne est une issue enregistrable. */
async function dispatchReferencedLawyerEmail({
  request,
  env = process.env,
  fetchImpl = fetch,
}: {
  request: LawyerReferralRow;
  env?: Pick<NodeJS.ProcessEnv, string>;
  fetchImpl?: typeof fetch;
}): Promise<AdminLawyerReferralEmailDelivery> {
  const lawyerId = request.requested_lawyer_id;
  // La date de la trace `pending` écrite avec la demande : elle identifie cet essai.
  const attemptedAt = referralEmailDelivery(request.metadata)?.attemptedAt ?? "";
  const skipped = (detail: string, recipient: string | null = null) =>
    emailTrace("skipped", { lawyer_id: lawyerId, attemptedAt, recipient, detail });
  if (!lawyerId) return skipped("Aucun avocat référencé assigné à la demande.");

  let recipient: string | null = null;
  try {
    const lawyer = await getReferencedLawyerEmailTarget(lawyerId);
    recipient = lawyer?.email?.trim() || null;
    if (!lawyer || !recipient) {
      return skipped("Aucune adresse email renseignée sur la fiche avocat référencée.");
    }

    const config = resolveTransactionalEmailConfig(env);
    if (!config.configured || !config.apiKey || !config.from || !config.appUrl) {
      return skipped(`Configuration email incomplète: ${config.missing.join(", ")}`, recipient);
    }

    const sendResult = await sendTrackedEmail({
      apiKey: config.apiKey,
      message: buildLawyerReferralEmailMessage({
        request,
        lawyer,
        recipientEmail: recipient,
        from: config.from,
        appUrl: config.appUrl,
      }),
      // Stable d'un essai à l'autre : une reprise rend le premier envoi au lieu d'en faire un second.
      idempotencyKey: `immojudis-lawyer-referral-${request.id}-${lawyerId}`,
      fetchImpl,
      category: "lawyer",
      templateKey: "lawyer_referral",
    });
    return emailTrace("sent", {
      lawyer_id: lawyerId,
      attemptedAt,
      recipient,
      messageId: sendResult.id,
    });
  } catch (error) {
    // 409 : la clé a déjà servi, un autre essai est en cours ou a abouti. L'issue reste inconnue.
    const status =
      error instanceof ResendRejectedError && error.status === 409 ? "pending" : "failed";
    const detail = sendFailureDetail(error, "Envoi email avocat impossible.");
    return emailTrace(status, { lawyer_id: lawyerId, attemptedAt, recipient, detail });
  }
}

/**
 * Ce que l'issue d'un envoi change à la demande telle qu'elle est en base ; `null` : rien. Un envoi réussi
 * s'écrit toujours : trace de l'avocat encore assigné, ou envoi précédent s'il a été remplacé. Une autre issue
 * ne s'écrit que si aucun autre essai n'a pris le relais. L'issue connue d'un avocat remplacé retire l'envoi
 * « à confirmer » gardé à la réattribution.
 */
function deliveryOutcomeUpdate(
  current: LawyerReferralRow,
  delivery: AdminLawyerReferralEmailDelivery,
  sentAt: string,
): LawyerReferralUpdate | null {
  const sent = delivery.status === "sent";
  if (current.requested_lawyer_id !== delivery.lawyer_id) {
    if (delivery.status === "pending" || !delivery.lawyer_id) return null;
    const previous = readPreviousLawyerDeliveries(current.metadata);
    const settled = previous.filter(
      ({ status, lawyer_id, sent_at }) =>
        status !== "pending" ||
        lawyer_id !== delivery.lawyer_id ||
        sent_at !== delivery.attemptedAt,
    );
    if (!sent && settled.length === previous.length) return null;
    return {
      metadata: asJson(
        withPreviousDelivery(
          { ...asRecord(current.metadata), previous_lawyer_deliveries: settled },
          sent ? { status: "sent", lawyer_id: delivery.lawyer_id, sent_at: sentAt } : null,
        ),
      ),
    };
  }
  const trace = referralEmailDelivery(current.metadata);
  const sameAttempt = trace?.status === "pending" && trace.attemptedAt === delivery.attemptedAt;
  if (!sent && !sameAttempt) return null;
  return {
    metadata: asJson({ ...asRecord(current.metadata), lawyer_email_delivery: delivery }),
    ...(sent ? { sent_at: sentAt } : {}),
  };
}

/** Écritures tentées quand la demande change pendant l'envoi : chacune repart de la version relue. */
const DELIVERY_RECORD_ATTEMPTS = 3;

/** Enregistre l'issue de l'envoi et rend la demande à jour. */
async function recordLawyerReferralEmailDelivery(
  request: LawyerReferralRow,
  delivery: AdminLawyerReferralEmailDelivery,
): Promise<LawyerReferralRow> {
  const sentAt = new Date().toISOString();
  let current = request;
  for (let attempt = 0; attempt < DELIVERY_RECORD_ATTEMPTS; attempt += 1) {
    const changes = deliveryOutcomeUpdate(current, delivery, sentAt);
    if (!changes) return current;
    const { data, error } = await supabaseAdmin
      .from("lawyer_referral_requests")
      .update(changes)
      .eq("id", request.id)
      .eq("updated_at", current.updated_at)
      .select("*")
      .maybeSingle();
    if (error) throw error;
    if (data) return data;
    current = await getReferralRequest(request.id);
  }
  throw referralChangedError();
}

/** L'email est parti, mais la demande ne le dit pas : de quoi le retrouver chez Resend, sans donnée personnelle. */
function logUnrecordedDelivery(
  requestId: string,
  { lawyer_id: lawyerId, messageId }: AdminLawyerReferralEmailDelivery,
  error: unknown,
): void {
  console.error(
    JSON.stringify({
      scope: "admin.lawyer-referrals.sent-email-not-recorded",
      code: errorCode(error),
      requestId,
      lawyerId,
      messageId,
    }),
  );
}

async function getReferencedLawyerEmailTarget(
  lawyerId: string,
): Promise<ReferencedLawyerEmailTarget | null> {
  const { data, error } = await supabaseAdmin
    .from("referenced_lawyers")
    .select("id,display_name,firm_name,email,bar_association,city,department")
    .eq("id", lawyerId)
    .maybeSingle();

  if (error) throw error;
  return data;
}

export function buildLawyerReferralEmailMessage({
  request,
  lawyer,
  recipientEmail,
  from,
  appUrl,
}: {
  request: Pick<
    LawyerReferralRow,
    | "id"
    | "requester_email"
    | "phone"
    | "preferred_contact_method"
    | "message"
    | "financing_ready"
    | "max_bid_eur"
    | "sale_snapshot"
  >;
  lawyer: Pick<ReferencedLawyerEmailTarget, "display_name">;
  recipientEmail: string;
  from: string;
  appUrl: string;
}): ResendEmailMessage {
  const sale = asRecord(request.sale_snapshot);
  const title = cleanSaleTitle(trimmedStringValue(sale.title)) ?? "Vente judiciaire";
  const city = trimmedStringValue(sale.city);
  const department = trimmedStringValue(sale.department);
  const location = [city, department].filter(Boolean).join(" · ");
  const saleId = trimmedStringValue(sale.id);
  const saleUrl = saleId ? `${appUrl}/sales/${encodeURIComponent(saleId)}` : appUrl;
  const subject = `Demande Immojudis - ${title}${city ? ` à ${city}` : ""}`;
  const textLines = [
    `Bonjour ${lawyer.display_name},`,
    "",
    "Une demande de mise en relation Immojudis vous a été assignée.",
    "",
    `${title}${location ? ` - ${location}` : ""}`,
    `Annonce: ${saleUrl}`,
    request.requester_email ? `Demandeur: ${request.requester_email}` : null,
    request.phone ? `Téléphone: ${request.phone}` : null,
    `Contact préféré: ${contactMethodLabel(request.preferred_contact_method)}`,
    request.max_bid_eur ? `Enchère plafond indiquée: ${formatPrice(request.max_bid_eur)}` : null,
    request.financing_ready == null
      ? null
      : `Financement prêt: ${request.financing_ready ? "oui" : "non"}`,
    request.message ? `Message: ${request.message}` : null,
    "",
    "Les coordonnées et éléments transmis proviennent de la demande utilisateur Immojudis. Merci de vérifier votre disponibilité et les règles applicables avant toute prise en charge.",
  ].filter((line): line is string => typeof line === "string");

  return {
    from,
    to: recipientEmail,
    subject,
    text: textLines.join("\n"),
    html: buildLawyerReferralEmailHtml({
      subject,
      lawyerName: lawyer.display_name,
      title,
      location,
      saleUrl,
      requesterEmail: request.requester_email,
      phone: request.phone,
      preferredContactMethod: contactMethodLabel(request.preferred_contact_method),
      maxBid: request.max_bid_eur ? formatPrice(request.max_bid_eur) : null,
      financingReady: request.financing_ready,
      message: request.message,
    }),
  };
}

/**
 * Barreau du tribunal de la vente, par la même règle que la proposition d'avocats aux acheteurs. Il ne sert
 * qu'à un avertissement : une lecture en échec le rend inconnu, sans bloquer la liste ni l'enregistrement.
 */
async function referralSaleBar(request: LawyerReferralRow): Promise<string | null> {
  const sale = asRecord(request.sale_snapshot);
  try {
    return await resolveSaleBarAssociation({
      tribunal: trimmedStringValue(sale.tribunal),
      tribunal_code: trimmedStringValue(sale.tribunal_code),
    });
  } catch (error) {
    console.error(
      JSON.stringify({ scope: "admin.lawyer-referrals.sale-bar", code: errorCode(error) }),
    );
    return null;
  }
}

/** Avocats à nommer pour cette demande : l'assigné et ceux à qui elle a été transmise avant lui. */
function referralLawyerIds(request: LawyerReferralRow): string[] {
  return [
    ...(request.requested_lawyer_id ? [request.requested_lawyer_id] : []),
    ...readPreviousLawyerDeliveries(request.metadata).map((delivery) => delivery.lawyer_id),
  ];
}

async function referralRequestToSummary(
  request: LawyerReferralRow,
  lawyerById: Map<string, AdminLawyerReferralLawyerOption>,
): Promise<AdminLawyerReferralSummary> {
  const sale = asRecord(request.sale_snapshot);
  const saleBar = await referralSaleBar(request);
  return {
    id: request.id,
    // Colonnes text protégées par des contraintes CHECK : les types générés les exposent en string.
    status: request.status as AdminLawyerReferralSummary["status"],
    matchingStatus: request.matching_status as LawyerReferralMatchingStatus,
    requestedLawyerId: request.requested_lawyer_id,
    requestedLawyer: lawyerById.get(request.requested_lawyer_id ?? "") ?? null,
    requesterEmail: request.requester_email,
    requesterId: request.requester_id,
    saleId: request.sale_id,
    sale: {
      id: trimmedStringValue(sale.id),
      title: cleanSaleTitle(trimmedStringValue(sale.title)),
      city: trimmedStringValue(sale.city),
      department: trimmedStringValue(sale.department),
      tribunal: trimmedStringValue(sale.tribunal),
      tribunalCode: trimmedStringValue(sale.tribunal_code),
      barAssociation: saleBar,
      barKey: recognizedBarKey(saleBar),
      saleDate: trimmedStringValue(sale.sale_date),
      startingPriceEur: numberValue(sale.starting_price_eur),
    },
    preferredContactMethod:
      request.preferred_contact_method as AdminLawyerReferralSummary["preferredContactMethod"],
    phone: request.phone,
    message: request.message,
    financingReady: request.financing_ready,
    maxBidEur: request.max_bid_eur,
    adminNotes: request.admin_notes,
    emailDelivery: referralEmailDelivery(request.metadata),
    previousDeliveries: readPreviousLawyerDeliveries(request.metadata).map((delivery) => ({
      lawyerName: lawyerById.get(delivery.lawyer_id)?.displayName ?? null,
      status: delivery.status,
      sentAt: delivery.sent_at,
    })),
    assignedAt: request.assigned_at,
    sentAt: request.sent_at,
    respondedAt: request.responded_at,
    createdAt: request.created_at,
    updatedAt: request.updated_at,
  };
}

function buildLawyerReferralEmailHtml({
  subject,
  lawyerName,
  title,
  location,
  saleUrl,
  requesterEmail,
  phone,
  preferredContactMethod,
  maxBid,
  financingReady,
  message,
}: {
  /** L'objet du message, repris dans `<title>`. */
  subject: string;
  lawyerName: string;
  title: string;
  location: string;
  saleUrl: string;
  requesterEmail: string | null;
  phone: string | null;
  preferredContactMethod: string;
  maxBid: string | null;
  financingReady: boolean | null;
  message: string | null;
}): string {
  const rows: Array<readonly [string, string]> = [];
  const addRow = (label: string, value: string | null) => {
    if (value) rows.push([label, value]);
  };
  addRow("Demandeur", requesterEmail);
  addRow("Téléphone", phone);
  addRow("Contact préféré", preferredContactMethod);
  addRow("Enchère plafond", maxBid);
  addRow("Financement prêt", financingReady == null ? null : financingReady ? "Oui" : "Non");

  // Enveloppe commune seulement : le texte, l'objet et l'ordre des blocs sont ceux d'avant.
  return emailLayout({
    title: subject,
    preheader: `Une demande de mise en relation vous a été assignée depuis Immojudis : ${title}`,
    content: [
      emailEyebrow("Mise en relation Immojudis"),
      emailHeading(title, 1, { marginBottom: 4 }),
      location ? emailParagraph(escapeHtml(location), { tone: "muted", marginBottom: 16 }) : "",
      emailParagraph(
        `Bonjour ${escapeHtml(lawyerName)}, une demande de mise en relation vous a été assignée depuis Immojudis.`,
      ),
      rows.length ? emailKeyValueRows(rows) : "",
      message
        ? emailParagraph(`<strong>Message utilisateur</strong><br>${escapeHtml(message)}`)
        : "",
      emailButton(saleUrl, "Voir l’annonce", { marginBottom: 20 }),
      emailParagraph(
        "Les éléments transmis sont indicatifs et doivent être vérifiés par le cabinet avant toute prise en charge.",
        { tone: "muted", size: "caption", marginBottom: 0 },
      ),
    ].join(""),
    footer: {},
  });
}

function referralEmailDelivery(metadata: unknown): AdminLawyerReferralEmailDelivery | null {
  const trace = readLawyerEmailTrace(metadata);
  if (!trace) return null;
  const delivery = asRecord(asRecord(metadata).lawyer_email_delivery);
  return {
    status: trace.status,
    lawyer_id: trace.lawyer_id,
    provider: "resend",
    recipient: trimmedStringValue(delivery.recipient),
    messageId: trimmedStringValue(delivery.messageId),
    detail: trimmedStringValue(delivery.detail),
    attemptedAt: trimmedStringValue(delivery.attemptedAt) ?? "",
  };
}

function referencedLawyerToOption(
  lawyer: Pick<
    ReferencedLawyerRow,
    "id" | "display_name" | "firm_name" | "bar_association" | "city" | "department"
  >,
): AdminLawyerReferralLawyerOption {
  return {
    id: lawyer.id,
    displayName: lawyer.display_name,
    firmName: lawyer.firm_name,
    barAssociation: lawyer.bar_association,
    barKey: recognizedBarKey(lawyer.bar_association),
    city: lawyer.city,
    department: lawyer.department,
  };
}
