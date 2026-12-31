import "server-only";
import { z } from "zod";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database, Json } from "@/integrations/supabase/types";
import { availableLawyers } from "@/lib/available-lawyers.server";
import { runAfterResponse } from "@/lib/after-response.server";
import {
  loadInformationAgentContactRegistry,
  loadOpposedInformationAgentIdentityKeys,
} from "@/lib/information-agent/contacts";
import { informationAgentIdentityKeys } from "@/lib/information-agent/identity";
import { recipientOppositionKeys } from "@/lib/information-agent/opposition-keys";
import { isLawyerEligibleForSale } from "@/lib/lawyer-bar";
import {
  OPEN_LAWYER_REFERRAL_STATUSES,
  lawyerEmailOutstanding,
  lawyerEmailSent,
  readLawyerEmailTrace,
} from "@/lib/lawyer-referral-delivery";
import { notifyLawyerReferralReceived } from "@/lib/lawyer-referral-operator-notice";
import { featureIncluded } from "@/lib/plans";
import { resolvePlanEntitlements } from "@/lib/entitlements.server";
import { enforceDailyOperationLimits } from "@/lib/rate-limit";
import { resolveSaleBarAssociation } from "@/lib/sale-lawyer-bar";
import { cleanSaleTitle, saleDisplayTitle } from "@/lib/sale-title";
import { recordFeatureUsageEvent } from "@/lib/usage";
import { parseTimestamp as parseDateTime } from "@/lib/timestamp";
import { ForbiddenError, NotFoundError, PublicApiError } from "@/lib/api-errors";
import { SalePublicationUnavailableError } from "@/lib/sale-publication-guard";

type SupabaseClient = SupabaseAuthContext["supabase"];
type SaleSnapshotSource = Pick<
  Database["public"]["Tables"]["auction_sales"]["Row"],
  | "id"
  | "title"
  | "city"
  | "department"
  | "postal_code"
  | "address"
  | "tribunal"
  | "tribunal_code"
  | "sale_date"
  | "starting_price_eur"
  | "property_type"
  | "lawyer_name"
>;

type ReferralMatchedLawyerRow = Pick<
  Database["public"]["Tables"]["referenced_lawyers"]["Row"],
  | "id"
  | "display_name"
  | "firm_name"
  | "bar_association"
  | "city"
  | "department"
  | "paid_placement_status"
  | "paid_placement_starts_at"
  | "paid_placement_ends_at"
>;

const referralStatusSchema = z.enum([
  "new",
  "manual_review",
  "sent_to_lawyer",
  "responded",
  "closed",
  "cancelled",
]);

const referralMatchingStatusSchema = z.enum(["unmatched", "matched", "manual_review"]);

type LawyerReferralStatus = z.infer<typeof referralStatusSchema>;
type LawyerReferralMatchingStatus = z.infer<typeof referralMatchingStatusSchema>;

export const lawyerReferralRequestInputSchema = z.object({
  saleId: z.string().guid(),
  /** The lawyer the buyer picked in the directory. */
  lawyerId: z.string().guid().optional(),
  /**
   * The lawyer named by the recap, the only one the buyer agreed to: the round robin may move on before the buyer
   * confirms. `null`: the recap said that no lawyer is available. Null or absent, without a pick, the request goes to
   * manual review: a lawyer the buyer has not seen is never designated.
   */
  shownLawyerId: z.string().guid().nullable().optional(),
  preferredContactMethod: z.enum(["email", "phone", "either"]).default("email"),
  /**
   * The user has seen the recap of the data sent to the lawyer and confirms the transmission
   * (plan P4-13). The server refuses a request without it.
   *
   * The API accepts nothing else than what the recap shows (sale, account email, contact method):
   * a free-text message, phone number, financing or maximum bid sent by a client is dropped by the
   * schema, so no field leaves Immojudis without having been displayed and consented to.
   */
  dataSharingConfirmed: z.literal(true, {
    message: "Confirmez la transmission de vos informations à l'avocat avant l'envoi.",
  }),
});

export const lawyerReferralPreviewQuerySchema = z.object({
  saleId: z.string().guid(),
  lawyerId: z.string().guid().optional(),
});

export const lawyerReferralListQuerySchema = z.object({
  saleId: z.string().guid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type LawyerReferralRequestInput = z.input<typeof lawyerReferralRequestInputSchema>;
export type LawyerReferralRequestPayload = z.output<typeof lawyerReferralRequestInputSchema>;
export type LawyerReferralListQuery = z.output<typeof lawyerReferralListQuerySchema>;
export type LawyerReferralPreviewQuery = z.output<typeof lawyerReferralPreviewQuerySchema>;

export type LawyerReferralResponse = {
  requestId: string;
  status: LawyerReferralStatus;
  matchingStatus: LawyerReferralMatchingStatus;
  matchedLawyer: {
    id: string;
    displayName: string;
    firmName: string | null;
    barAssociation: string | null;
    city: string | null;
    department: string | null;
  } | null;
  reusedExisting: boolean;
};

/**
 * Placement of the lawyer who would receive a request, at the time of the preview: "active" (paid
 * placement), "trial" (free trial of the paid placement, not yet paid) or "none".
 */
type LawyerReferralPlacement = "active" | "trial" | "none";

export type LawyerReferralPreviewResponse = {
  /** Null when no lawyer can be determined automatically: the request goes to manual review. */
  recipient:
    | (NonNullable<LawyerReferralResponse["matchedLawyer"]> & {
        placement: LawyerReferralPlacement;
      })
    | null;
};

type ReferralRecipient = {
  lawyer: NonNullable<LawyerReferralResponse["matchedLawyer"]>;
  placement: LawyerReferralPlacement;
};

export type LawyerReferralSummary = {
  id: string;
  status: LawyerReferralStatus;
  statusLabel: string;
  matchingStatus: LawyerReferralMatchingStatus;
  requestedLawyerId: string | null;
  matchedLawyer: LawyerReferralResponse["matchedLawyer"];
  /** The request reached a lawyer whose name is no longer shown. */
  lawyerNameWithheld: boolean;
  saleId: string | null;
  sale: {
    id: string | null;
    title: string | null;
    city: string | null;
    department: string | null;
    tribunal: string | null;
    tribunalCode: string | null;
    saleDate: string | null;
    startingPriceEur: number | null;
  };
  preferredContactMethod: LawyerReferralRequestPayload["preferredContactMethod"];
  financingReady: boolean | null;
  maxBidEur: number | null;
  assignedAt: string | null;
  sentAt: string | null;
  respondedAt: string | null;
  createdAt: string;
  updatedAt: string;
  nextStep: string;
};

export type LawyerReferralListResponse = {
  requests: LawyerReferralSummary[];
};

const SALE_SNAPSHOT_COLUMNS =
  "id,title,city,department,postal_code,address,tribunal,tribunal_code,sale_date,starting_price_eur,property_type,lawyer_name";

const USER_REFERRAL_COLUMNS =
  "id,status,matching_status,requested_lawyer_id,sale_id,sale_snapshot,preferred_contact_method,financing_ready,max_bid_eur,assigned_at,sent_at,responded_at,created_at,updated_at,metadata";
const LAWYER_SUMMARY_COLUMNS = "id,display_name,firm_name,bar_association,city,department";
const LAWYER_RECIPIENT_COLUMNS =
  "id,display_name,firm_name,bar_association,city,department,paid_placement_status,paid_placement_starts_at,paid_placement_ends_at";

export async function createLawyerReferralRequest({
  auth,
  input,
  request,
}: {
  auth: SupabaseAuthContext;
  input: LawyerReferralRequestPayload;
  /** Requête HTTP d'origine : sert au plafond journalier par adresse. */
  request: Request;
}): Promise<LawyerReferralResponse> {
  const plan = await resolvePlanEntitlements(auth);
  if (!featureIncluded(plan.plan, "lawyers.referrals")) {
    throw new ForbiddenError("Mise en relation avocat réservée à l’offre Analyse.");
  }

  const sale = await getSaleSnapshot(auth.supabase, input.saleId);
  const existing = await getExistingOpenRequest(auth.userId, input.saleId);

  if (existing) {
    return {
      requestId: existing.id,
      status: existing.status as LawyerReferralStatus,
      matchingStatus: existing.matching_status as LawyerReferralMatchingStatus,
      matchedLawyer: (await getRequestLawyers([existing])).get(existing.id) ?? null,
      reusedExisting: true,
    };
  }

  // Après le droit d'accès et la reprise d'une demande déjà ouverte (qui ne crée rien) : seules les
  // créations usent les compteurs du compte, de son adresse et le disjoncteur global.
  await enforceDailyOperationLimits({
    request,
    userId: auth.userId,
    operation: "lawyerReferralCreate",
    launchOffer: plan.launchOffer === true,
  });

  const saleBar = await resolveSaleBarAssociation(sale);
  const agreedLawyerId = input.lawyerId ?? input.shownLawyerId;
  const matchedLawyer = agreedLawyerId
    ? (await namedReferralRecipient(sale, saleBar, agreedLawyerId)).lawyer
    : null;
  const matchingStatus = matchedLawyer ? "matched" : "manual_review";
  const status = matchedLawyer ? "new" : "manual_review";

  const { data, error } = await supabaseAdmin
    .from("lawyer_referral_requests")
    .insert({
      requester_id: auth.userId,
      requester_email: typeof auth.claims.email === "string" ? auth.claims.email : null,
      sale_id: input.saleId,
      sale_snapshot: saleSnapshotJson(sale),
      requested_lawyer_id: matchedLawyer?.id ?? null,
      status,
      matching_status: matchingStatus,
      preferred_contact_method: input.preferredContactMethod,
      assigned_at: matchedLawyer ? new Date().toISOString() : null,
      metadata: {
        source: input.lawyerId ? "lawyer_directory" : "sale_detail",
        matching_basis: matchedLawyer ? "tribunal_bar_association" : "manual_review",
        sale_bar_association: saleBar,
        selected_lawyer_id: input.lawyerId ?? null,
        data_sharing_confirmed_at: new Date().toISOString(),
        shared_with_lawyer: [...SHARED_WITH_LAWYER_FIELDS],
      },
    })
    .select("id,status,matching_status")
    .single();

  if (error) throw error;

  recordFeatureUsageEvent({
    auth,
    eventKey: "lawyer.referral_requested",
    subjectType: "lawyer_referral_request",
    subjectId: data.id,
    metadata: {
      sale_id: input.saleId,
      matching_status: data.matching_status,
      requested_lawyer_id: matchedLawyer?.id ?? null,
    },
  });
  // Après la réponse : l'acheteur n'attend pas l'email à l'exploitation.
  runAfterResponse(() =>
    notifyLawyerReferralReceived(data.id, {
      saleTitle: saleDisplayTitle(sale),
      tribunal: sale.tribunal?.trim() || null,
      saleDate: sale.sale_date,
      lawyerProposed: matchedLawyer !== null,
    }),
  );

  return {
    requestId: data.id,
    status: data.status as LawyerReferralStatus,
    matchingStatus: data.matching_status as LawyerReferralMatchingStatus,
    matchedLawyer,
    reusedExisting: false,
  };
}

/**
 * Who would receive the request, shown before the user consents: the lawyer picked by the buyer or,
 * without a pick, the next one of the round robin. Nothing is created or recorded.
 */
export async function previewLawyerReferralRecipient({
  auth,
  query,
}: {
  auth: SupabaseAuthContext;
  query: LawyerReferralPreviewQuery;
}): Promise<LawyerReferralPreviewResponse> {
  const plan = await resolvePlanEntitlements(auth);
  if (!featureIncluded(plan.plan, "lawyers.referrals")) {
    throw new ForbiddenError("Mise en relation avocat réservée à l’offre Analyse.");
  }

  const sale = await getSaleSnapshot(auth.supabase, query.saleId);
  const saleBar = await resolveSaleBarAssociation(sale);
  const recipient = query.lawyerId
    ? await namedReferralRecipient(sale, saleBar, query.lawyerId)
    : await nextReferralRecipient(sale, saleBar);
  return { recipient: recipient ? { ...recipient.lawyer, placement: recipient.placement } : null };
}

export async function listLawyerReferralRequests({
  auth,
  query,
}: {
  auth: SupabaseAuthContext;
  query: LawyerReferralListQuery;
}): Promise<LawyerReferralListResponse> {
  let requestQuery = supabaseAdmin
    .from("lawyer_referral_requests")
    .select(USER_REFERRAL_COLUMNS)
    .eq("requester_id", auth.userId)
    .order("created_at", { ascending: false })
    .limit(query.limit);

  if (query.saleId) {
    requestQuery = requestQuery.eq("sale_id", query.saleId);
  }

  const { data, error } = await requestQuery;
  if (error) throw error;

  const rows = (data ?? []) as Array<
    Pick<
      Database["public"]["Tables"]["lawyer_referral_requests"]["Row"],
      | "id"
      | "status"
      | "matching_status"
      | "requested_lawyer_id"
      | "sale_id"
      | "sale_snapshot"
      | "preferred_contact_method"
      | "financing_ready"
      | "max_bid_eur"
      | "assigned_at"
      | "sent_at"
      | "responded_at"
      | "created_at"
      | "updated_at"
      | "metadata"
    >
  >;
  const lawyers = await getRequestLawyers(rows);

  return { requests: rows.map((row) => referralRowToSummary(row, lawyers.get(row.id))) };
}

async function getSaleSnapshot(
  supabase: SupabaseClient,
  saleId: string,
): Promise<SaleSnapshotSource> {
  const { data, error } = await supabase
    .from("auction_sales")
    .select(SALE_SNAPSHOT_COLUMNS)
    .eq("id", saleId)
    .maybeSingle();

  if (error) throw error;
  if (!data?.id) throw new SalePublicationUnavailableError();
  return data as SaleSnapshotSource;
}

async function getExistingOpenRequest(
  userId: string,
  saleId: string,
): Promise<
  | (RequestAssignment &
      Pick<
        Database["public"]["Tables"]["lawyer_referral_requests"]["Row"],
        "status" | "matching_status"
      >)
  | null
> {
  const { data, error } = await supabaseAdmin
    .from("lawyer_referral_requests")
    .select("id,status,matching_status,requested_lawyer_id,sent_at,metadata")
    .eq("requester_id", userId)
    .eq("sale_id", saleId)
    .in("status", OPEN_LAWYER_REFERRAL_STATUSES)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data;
}

/**
 * Eligibility, for the lawyer named by the buyer as for the round robin: bar of the sale's tribunal,
 * never the prosecuting lawyer (conflict of interest). A paid placement plays no part.
 */
function isEligibleForReferral(
  row: ReferralMatchedLawyerRow,
  sale: SaleSnapshotSource,
  saleBar: string | null,
): boolean {
  return isLawyerEligibleForSale({
    lawyer: {
      displayName: row.display_name,
      firmName: row.firm_name,
      barAssociation: row.bar_association,
    },
    saleBar,
    prosecutingLawyerName: sale.lawyer_name,
  });
}

/** The lawyer the buyer picked or was shown; refused when no longer available or eligible. */
async function namedReferralRecipient(
  sale: SaleSnapshotSource,
  saleBar: string | null,
  lawyerId: string,
): Promise<ReferralRecipient> {
  const { data, error } = await availableLawyers(LAWYER_RECIPIENT_COLUMNS)
    .eq("id", lawyerId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new NotFoundError("Avocat référencé introuvable ou indisponible.");
  if (!isEligibleForReferral(data, sale, saleBar)) {
    throw new PublicApiError(
      "Cet avocat n'est pas proposé pour cette vente : seuls les avocats du barreau du tribunal, hors avocat poursuivant, peuvent être sollicités.",
      400,
    );
  }
  return lawyerRowToRecipient(data);
}

/** The next eligible lawyer of the round robin; null when there is none. */
async function nextReferralRecipient(
  sale: SaleSnapshotSource,
  saleBar: string | null,
): Promise<ReferralRecipient | null> {
  if (!saleBar) return null;
  const { data, error } = await availableLawyers(LAWYER_RECIPIENT_COLUMNS).order("id").limit(1000);
  if (error) throw error;
  const eligible = (data ?? []).filter((row) => isEligibleForReferral(row, sale, saleBar));
  if (!eligible.length) return null;

  const { data: nextId, error: turnError } = await supabaseAdmin.rpc("next_lawyer_for_referral", {
    p_lawyer_ids: eligible.map((row) => row.id),
  });
  if (turnError) throw turnError;
  const next = eligible.find((row) => row.id === nextId);
  return next ? lawyerRowToRecipient(next) : null;
}

function lawyerRowToRecipient(row: ReferralMatchedLawyerRow): ReferralRecipient {
  return {
    lawyer: lawyerSummary(row),
    placement: placementOf(row),
  };
}

function lawyerSummary(
  row: Pick<
    ReferralMatchedLawyerRow,
    "id" | "display_name" | "firm_name" | "bar_association" | "city" | "department"
  >,
): ReferralRecipient["lawyer"] {
  return {
    id: row.id,
    displayName: row.display_name,
    firmName: row.firm_name,
    barAssociation: row.bar_association,
    city: row.city,
    department: row.department,
  };
}

/** "active" or "trial" only while the placement window is open; anything else is "none". */
function placementOf(row: ReferralMatchedLawyerRow): LawyerReferralPlacement {
  const status = row.paid_placement_status;
  if ((status === "active" || status === "trial") && paidPlacementIsActive(row)) return status;
  return "none";
}

function paidPlacementIsActive(
  lawyer: Pick<ReferralMatchedLawyerRow, "paid_placement_starts_at" | "paid_placement_ends_at">,
  now = new Date(),
): boolean {
  const timestamp = now.getTime();
  const startsAt = parseDateTime(lawyer.paid_placement_starts_at);
  const endsAt = parseDateTime(lawyer.paid_placement_ends_at);
  return (startsAt == null || startsAt <= timestamp) && (endsAt == null || endsAt >= timestamp);
}

/**
 * Fields that leave Immojudis for the lawyer, recorded for the audit trail. They are exactly the
 * ones the recap displays: the sale (title, location and link to the listing), the account email
 * and the contact method.
 */
const SHARED_WITH_LAWYER_FIELDS = [
  "requester_email",
  "sale_reference",
  "preferred_contact_method",
] as const;

type RequestAssignment = Pick<
  Database["public"]["Tables"]["lawyer_referral_requests"]["Row"],
  "id" | "requested_lawyer_id" | "sent_at" | "metadata"
>;

/** The email reached the lawyer assigned to the request. */
function reachedItsLawyer(row: RequestAssignment): boolean {
  return (
    row.requested_lawyer_id !== null &&
    lawyerEmailSent({
      lawyerId: row.requested_lawyer_id,
      sentAt: row.sent_at,
      trace: readLawyerEmailTrace(row.metadata),
    })
  );
}

/**
 * The lawyer named to the buyer for each request, by request id: a lawyer still proposed or, once the
 * request has reached him, the one who received it. Never used to designate a lawyer.
 */
async function getRequestLawyers(
  requests: RequestAssignment[],
): Promise<Map<string, ReferralRecipient["lawyer"]>> {
  const lawyerIdsOf = (rows: RequestAssignment[]) => [
    ...new Set(rows.flatMap((row) => row.requested_lawyer_id ?? [])),
  ];
  const assignedIds = lawyerIdsOf(requests);
  if (!assignedIds.length) return new Map();

  const { data, error } = await availableLawyers(LAWYER_SUMMARY_COLUMNS).in("id", assignedIds);
  if (error) throw error;
  const available = new Map((data ?? []).map((row) => [row.id, lawyerSummary(row)]));
  const formerRecipients = await lawyersNoLongerProposed(
    lawyerIdsOf(requests.filter(reachedItsLawyer)).filter((id) => !available.has(id)),
  );

  return new Map(
    requests.flatMap((row) => {
      const lawyerId = row.requested_lawyer_id ?? "";
      const lawyer =
        available.get(lawyerId) ??
        (reachedItsLawyer(row) ? formerRecipients.get(lawyerId) : undefined);
      return lawyer ? [[row.id, lawyer] as const] : [];
    }),
  );
}

/**
 * Lawyers no longer proposed whose name may still be shown to a buyer whose request they received.
 * An archived profile, or a lawyer on the opposition list, is not named again.
 */
async function lawyersNoLongerProposed(
  lawyerIds: string[],
): Promise<Map<string, ReferralRecipient["lawyer"]>> {
  if (!lawyerIds.length) return new Map();

  const { data, error } = await supabaseAdmin
    .from("referenced_lawyers")
    .select("id,display_name,firm_name,bar_association,city,department,email")
    .in("id", lawyerIds)
    .in("status", ["active", "paused"]);
  if (error) throw error;
  const named = await Promise.all(
    (data ?? []).map(async (row) => ((await lawyerIsOpposed(row)) ? [] : [lawyerSummary(row)])),
  );
  return new Map(named.flat().map((lawyer) => [lawyer.id, lawyer]));
}

/** Opposition recorded for the lawyer's address, identity or firm. A failed read is propagated. */
async function lawyerIsOpposed(
  lawyer: Pick<
    Database["public"]["Tables"]["referenced_lawyers"]["Row"],
    "display_name" | "bar_association" | "city" | "email"
  >,
): Promise<boolean> {
  const email = lawyer.email?.trim();
  const identity = { role: "lawyer", name: lawyer.display_name };
  const place = { bar: lawyer.bar_association, city: lawyer.city };
  const [contacts, opposedKeys] = await Promise.all([
    email ? loadInformationAgentContactRegistry(email) : [],
    loadOpposedInformationAgentIdentityKeys(
      email
        ? recipientOppositionKeys({ ...identity, place, email }).checkKeys
        : informationAgentIdentityKeys({ ...identity, ...place }),
    ),
  ]);
  return opposedKeys.length > 0 || contacts.some((row) => row.opposition_status === "opposed");
}

function referralRowToSummary(
  row: Pick<
    Database["public"]["Tables"]["lawyer_referral_requests"]["Row"],
    | "id"
    | "status"
    | "matching_status"
    | "requested_lawyer_id"
    | "sale_id"
    | "sale_snapshot"
    | "preferred_contact_method"
    | "financing_ready"
    | "max_bid_eur"
    | "assigned_at"
    | "sent_at"
    | "responded_at"
    | "created_at"
    | "updated_at"
    | "metadata"
  >,
  matchedLawyer: LawyerReferralResponse["matchedLawyer"] | undefined,
): LawyerReferralSummary {
  const sale = referralSaleSummary(row.sale_snapshot, row.sale_id);
  // Colonnes text protégées par des contraintes CHECK : les types générés les exposent en string.
  const status = row.status as LawyerReferralStatus;
  const matchingStatus = row.matching_status as LawyerReferralMatchingStatus;
  // Le statut est enregistré avant l'envoi : il ne vaut transmission qu'une fois l'email parti.
  const awaitingDelivery = lawyerEmailOutstanding({
    status,
    lawyerId: row.requested_lawyer_id,
    sentAt: row.sent_at,
    trace: readLawyerEmailTrace(row.metadata),
  });

  return {
    id: row.id,
    status,
    statusLabel: awaitingDelivery ? "Transmission en attente" : referralStatusLabel(status),
    matchingStatus,
    requestedLawyerId: row.requested_lawyer_id,
    matchedLawyer: matchedLawyer ?? null,
    lawyerNameWithheld: !matchedLawyer && reachedItsLawyer(row),
    saleId: row.sale_id,
    sale,
    preferredContactMethod:
      row.preferred_contact_method as LawyerReferralSummary["preferredContactMethod"],
    financingReady: row.financing_ready,
    maxBidEur: row.max_bid_eur,
    assignedAt: row.assigned_at,
    sentAt: awaitingDelivery ? null : row.sent_at,
    respondedAt: row.responded_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    nextStep: awaitingDelivery
      ? "La transmission à l'avocat référencé n'est pas encore confirmée. Immojudis suit cet envoi."
      : referralNextStep(status, Boolean(matchedLawyer), matchingStatus),
  };
}

function referralSaleSummary(snapshot: Json, saleId: string | null): LawyerReferralSummary["sale"] {
  const record = jsonRecord(snapshot);

  return {
    id: stringOrNull(record.id) ?? saleId,
    title: stringOrNull(record.title),
    city: stringOrNull(record.city),
    department: stringOrNull(record.department),
    tribunal: stringOrNull(record.tribunal),
    tribunalCode: stringOrNull(record.tribunal_code),
    saleDate: stringOrNull(record.sale_date),
    startingPriceEur: numberOrNull(record.starting_price_eur),
  };
}

function referralStatusLabel(status: LawyerReferralStatus): string {
  const labels: Record<LawyerReferralStatus, string> = {
    new: "Demande reçue",
    manual_review: "Recherche manuelle",
    sent_to_lawyer: "Transmise à l'avocat référencé",
    responded: "Retour avocat reçu",
    closed: "Demande clôturée",
    cancelled: "Demande annulée",
  };
  return labels[status];
}

function referralNextStep(
  status: LawyerReferralStatus,
  hasMatchedLawyer: boolean,
  matchingStatus: LawyerReferralMatchingStatus,
): string {
  if (status === "manual_review" || matchingStatus === "manual_review") {
    return "Immojudis vérifie la zone, le tribunal et les avocats référencés disponibles.";
  }
  if (status === "sent_to_lawyer") {
    return "L'avocat référencé a reçu les éléments utiles et peut revenir vers vous.";
  }
  if (status === "responded") {
    return "Un retour avocat est disponible ou en cours de traitement par Immojudis.";
  }
  if (status === "closed") {
    return "La demande est terminée. Vous pouvez en créer une nouvelle si le dossier évolue.";
  }
  if (status === "cancelled") {
    return "La demande a été annulée. Vous pouvez relancer une mise en relation si besoin.";
  }
  if (hasMatchedLawyer) {
    return "Votre demande est qualifiée avec un avocat référencé Immojudis sur cette zone.";
  }
  return "Votre demande est enregistrée et attend une attribution à un avocat référencé.";
}

function saleSnapshotJson(sale: SaleSnapshotSource): Json {
  return {
    id: sale.id,
    title: cleanSaleTitle(sale.title),
    city: sale.city,
    department: sale.department,
    postal_code: sale.postal_code,
    address: sale.address,
    tribunal: sale.tribunal,
    tribunal_code: sale.tribunal_code,
    sale_date: sale.sale_date,
    starting_price_eur: sale.starting_price_eur,
    property_type: sale.property_type,
  };
}

function jsonRecord(value: Json): Record<string, Json> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, Json>)
    : {};
}

function stringOrNull(value: Json | undefined): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function numberOrNull(value: Json | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
