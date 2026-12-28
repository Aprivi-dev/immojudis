import "server-only";
import { assertAdmin } from "@/lib/admin-auth.server";
import { z } from "zod";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json, Tables } from "@/integrations/supabase/types";
import { parseStored } from "@/lib/api-error-detail";
import { getStripe, isStripeResourceMissing } from "@/lib/billing-stripe";
import {
  collectProfessionalData,
  eraseProfessionalData,
  type ProfessionalDataExport,
  type ProfessionalErasureReport,
} from "@/lib/information-agent-professional-rights";
import { escapeLikePattern } from "@/lib/like-pattern";
import { privacyDeadlineStatus, type PrivacyDeadlineStatus } from "@/lib/privacy-deadline";
import {
  erasureStartOf,
  erasureStartedSince,
  pendingErasureApprovalOf,
  withExecutedErasureApproval,
  withoutPendingErasureApproval,
} from "@/lib/privacy-erasure-mark";
import {
  stripeCustomerIdsOfAccount,
  unattendedErasureObstacles,
} from "@/lib/privacy-erasure-obstacles";
import {
  notifyPrivacyRequestClosed,
  notifyPrivacyRequestReceived,
  withPendingClosure,
} from "@/lib/privacy-request-notifications";
import {
  ERASURE_CLOSED_WITHOUT_EXECUTION_CODES,
  ERASURE_EXECUTED_CODES,
  OPEN_PRIVACY_REQUEST_STATUSES,
  PRIVACY_REQUEST_TYPES,
  privacyRequestSubjectKind,
  withdrawalDeclarantOf,
  withdrawalPurchaseIdOf,
} from "@/lib/privacy-request-types";
import { resolutionLabel } from "@/lib/privacy-resolution-options";
import { PublicApiError } from "@/lib/api-errors";
import { normalizeEmail } from "@/lib/account";
import { formatDate } from "@/lib/format/dates";
import { isPlanPeriodActive } from "@/lib/plans";
import { withdrawalLastDay, withinWithdrawalLegalPeriod } from "@/lib/withdrawal-period";
import {
  listRecentPaidPurchases,
  readAnalysisSubscriptionContract,
} from "@/lib/withdrawable-contracts";

const privacyRequestTypeSchema = z.enum(PRIVACY_REQUEST_TYPES);

const privacyRequestStatusSchema = z.enum([
  "received",
  "identity_verification",
  "in_review",
  "completed",
  "rejected",
]);

/**
 * Demande déposée depuis le formulaire Mes droits. Une rétractation n'y passe pas : elle se dépose sur la
 * page « Renoncer au contrat » (`contract-withdrawal-requests.ts`), seule voie de dépôt.
 */
export const privacyRequestInputSchema = z.object({
  requestType: privacyRequestTypeSchema.exclude(["contract_withdrawal"]),
  message: z.string().trim().max(4000).optional(),
});

export const privacyRequestAdminUpdateSchema = z
  .object({
    requestId: z.string().guid(),
    status: privacyRequestStatusSchema,
    identityStatus: z
      .enum(["authenticated", "additional_verification_required", "verified"])
      .optional(),
    resolutionCode: z.string().trim().max(120).optional(),
    operatorNotes: z.string().trim().max(8000).optional(),
    /** Réponse au demandeur, reprise dans l'email de clôture (suites données, motifs d'un refus). */
    response: z.string().trim().max(2000).optional(),
  })
  .superRefine((input, context) => {
    if (["completed", "rejected"].includes(input.status) && !input.resolutionCode?.trim()) {
      context.addIssue({
        code: "custom",
        path: ["resolutionCode"],
        message: "Un code de résolution est requis pour clôturer la demande.",
      });
    }
  });

type PrivacyRequestType = z.infer<typeof privacyRequestTypeSchema>;
export type PrivacyRequestStatus = z.infer<typeof privacyRequestStatusSchema>;
export type PrivacyRequestInput = z.input<typeof privacyRequestInputSchema>;
export type PrivacyRequestAdminUpdate = z.infer<typeof privacyRequestAdminUpdateSchema>;

export type PrivacyRequestSummary = {
  id: string;
  requestType: PrivacyRequestType;
  status: PrivacyRequestStatus;
  identityStatus: string;
  message: string | null;
  submittedAt: string;
  /** Envoi réel de l'accusé de réception ; nul tant qu'il n'est pas parti. */
  acknowledgedAt: string | null;
  dueAt: string;
  completedAt: string | null;
  resolutionCode: string | null;
};

type NotificationStatus = "pending" | "sent" | "failed" | null;

export type PrivacyRequestAdminSummary = PrivacyRequestSummary & {
  requesterEmail: string;
  userId: string | null;
  /**
   * `account` : titulaire d'un compte (`userId`), ou ancien titulaire dont le compte est effacé.
   * `information_agent_professional` : professionnel contacté par l'agent d'information, sans compte,
   * vérifié par le lien signé de l'email.
   */
  subjectKind: "account" | "information_agent_professional";
  operatorNotes: string | null;
  deadline: PrivacyDeadlineStatus;
  /** Rétractation d'un achat à l'unité : l'achat visé ; nul pour l'abonnement. */
  withdrawalPurchaseId: string | null;
  /**
   * Rétractation : prénom et nom déclarés sur la page, montrés à l'opérateur seulement (jamais dans un
   * journal, une alerte ni l'email à l'exploitation) ; nul pour une demande qui n'en porte pas.
   */
  withdrawalDeclarant: string | null;
  /** Emails de suivi : état de chaque envoi (`null` : jamais tenté). */
  notifications: {
    operator: NotificationStatus;
    acknowledgement: NotificationStatus;
    closure: NotificationStatus;
  };
  /** Réponse au demandeur envoyée avec l'email de clôture. */
  closureResponse: string | null;
};

export const privacyErasureExecuteSchema = z.object({
  requestId: z.string().guid(),
  /** The operator retypes the requester's email: erasure is irreversible. */
  confirmEmail: z.string().trim().email().max(320),
  /**
   * Confirmation supplémentaire exigée quand la garde (`computeErasureGuard`) relève un abonnement actif,
   * un achat encore rétractable ou un crédit non utilisé : ce qui est payé est perdu avec le compte.
   */
  confirmFinancialImpact: z.literal(true).optional(),
});
export type PrivacyErasureExecuteInput = z.input<typeof privacyErasureExecuteSchema>;

export type PrivacyErasureReport = {
  request: PrivacyRequestAdminSummary;
  stripeCustomerDeleted: boolean;
  deletedRows: Record<string, number>;
  storageObjectsRemoved: number;
  /** Faux pour un professionnel sans compte : seules ses données de l'agent d'information sont effacées. */
  authUserDeleted: boolean;
};

export type PrivacyRequestListResponse = { requests: PrivacyRequestSummary[] };
export type PrivacyRequestAdminListResponse = {
  requests: PrivacyRequestAdminSummary[];
  total: number;
  openCount: number;
  overdueCount: number;
  truncated: boolean;
  offset: number;
  limit: number;
  hasMore: boolean;
};

type PrivacyRequestRow = Tables<"data_subject_requests">;

const USER_COLUMNS =
  "id,request_type,status,identity_status,message,submitted_at,acknowledged_at,due_at,completed_at,resolution_code";
const ADMIN_COLUMNS = `${USER_COLUMNS},requester_email,user_id,operator_notes,metadata,updated_at`;

function metadataRecord(value: Json | null | undefined): Record<string, Json | undefined> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export async function createPrivacyRequest({
  auth,
  input,
}: {
  auth: SupabaseAuthContext;
  input: z.output<typeof privacyRequestInputSchema>;
}): Promise<PrivacyRequestSummary> {
  const requesterEmail = typeof auth.claims.email === "string" ? auth.claims.email.trim() : "";
  if (!requesterEmail) throw new PublicApiError("Une adresse email vérifiée est requise.", 400);

  // Plafond des demandes de ce formulaire : une rétractation ouverte n'y compte pas (elle a sa page).
  const { count, error: countError } = await supabaseAdmin
    .from("data_subject_requests")
    .select("id", { count: "exact", head: true })
    .eq("user_id", auth.userId)
    .neq("request_type", "contract_withdrawal")
    .in("status", OPEN_PRIVACY_REQUEST_STATUSES);
  if (countError) throw countError;
  if ((count ?? 0) >= 5) {
    throw new PublicApiError(
      "Trop de demandes ouvertes. Attendez le traitement d’une demande existante.",
      429,
    );
  }

  const { data, error } = await supabaseAdmin
    .from("data_subject_requests")
    .insert({
      user_id: auth.userId,
      requester_email: requesterEmail,
      request_type: input.requestType,
      message: input.message || null,
      metadata: { source: "authenticated_rights_portal" },
    })
    .select(`${USER_COLUMNS},requester_email,user_id,metadata`)
    .single();
  if (error) throw error;
  // Exploitation prévenue, accusé de réception au demandeur : jamais une cause d'échec du dépôt.
  await notifyPrivacyRequestReceived(data);
  return toPrivacyRequestSummary(data);
}

export async function listPrivacyRequests(
  auth: SupabaseAuthContext,
): Promise<PrivacyRequestListResponse> {
  const { data, error } = await supabaseAdmin
    .from("data_subject_requests")
    .select(USER_COLUMNS)
    .eq("user_id", auth.userId)
    .order("submitted_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  return {
    requests: (data ?? []).map((row) =>
      toPrivacyRequestSummary(row as Pick<PrivacyRequestRow, UserColumn>),
    ),
  };
}

export async function listPrivacyRequestsForAdmin(
  auth: SupabaseAuthContext,
  { offset = 0, limit = 100 }: { offset?: number; limit?: number } = {},
): Promise<PrivacyRequestAdminListResponse> {
  assertAdmin(auth);
  const safeOffset = Math.max(0, Math.floor(offset));
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
  const now = new Date().toISOString();
  const [
    { data, error, count: totalCount },
    { count: openCount, error: openError },
    { count: overdueCount, error: overdueError },
  ] = await Promise.all([
    supabaseAdmin
      .from("data_subject_requests")
      .select(ADMIN_COLUMNS, { count: "exact" })
      .order("submitted_at", { ascending: false })
      .range(safeOffset, safeOffset + safeLimit - 1),
    supabaseAdmin
      .from("data_subject_requests")
      .select("id", { count: "exact", head: true })
      .in("status", OPEN_PRIVACY_REQUEST_STATUSES),
    supabaseAdmin
      .from("data_subject_requests")
      .select("id", { count: "exact", head: true })
      .in("status", OPEN_PRIVACY_REQUEST_STATUSES)
      .lt("due_at", now),
  ]);
  if (error) throw error;
  if (openError) throw openError;
  if (overdueError) throw overdueError;
  return {
    requests: (data ?? []).map((row) =>
      toAdminSummary(row as Pick<PrivacyRequestRow, AdminColumn>),
    ),
    total: totalCount ?? data?.length ?? 0,
    openCount: openCount ?? 0,
    overdueCount: overdueCount ?? 0,
    truncated: (totalCount ?? data?.length ?? 0) > (data?.length ?? 0),
    offset: safeOffset,
    limit: safeLimit,
    hasMore: safeOffset + (data?.length ?? 0) < (totalCount ?? 0),
  };
}

async function readAdminRequest(requestId: string): Promise<Pick<PrivacyRequestRow, AdminColumn>> {
  const { data, error } = await supabaseAdmin
    .from("data_subject_requests")
    .select(ADMIN_COLUMNS)
    .eq("id", requestId)
    .single();
  if (error) throw error;
  return data as Pick<PrivacyRequestRow, AdminColumn>;
}

function isClosed(status: string): boolean {
  return status === "completed" || status === "rejected";
}

/**
 * Métadonnées à écrire pour retirer l'accord du propriétaire, donné à la demande telle qu'il l'a vue ; `null` :
 * rien à retirer. Un effacement commencé depuis l'accord le garde pour se terminer, sauf si la demande se clôt.
 */
function approvalWithdrawal(
  { metadata }: Pick<PrivacyRequestRow, "metadata">,
  closed: boolean,
): Json | null {
  const approval = pendingErasureApprovalOf(metadata);
  if (approval && !closed && erasureStartedSince(approval, metadata)) return null;
  return withoutPendingErasureApproval(metadata);
}

/** F4 : une demande d'effacement n'est « Traitée » que par l'exécution, ou par un code sans exécution. */
function assertErasureClosure(
  current: Pick<PrivacyRequestRow, "request_type" | "status" | "resolution_code">,
  input: PrivacyRequestAdminUpdate,
): void {
  if (current.request_type !== "erasure" || input.status !== "completed") return;
  const code = input.resolutionCode?.trim() ?? "";
  const executed =
    current.status === "completed" &&
    (ERASURE_EXECUTED_CODES as readonly string[]).includes(current.resolution_code ?? "");
  if ((executed && code === current.resolution_code) || isClosedWithoutExecution(code)) return;
  throw new PublicApiError(
    `Une demande d'effacement passe à « Traitée » par « Exécuter l'effacement », ou avec l'issue ${ERASURE_CLOSED_WITHOUT_EXECUTION_CODES.map((code) => `« ${resolutionLabel(code)} »`).join(" ou ")}.`,
    409,
  );
}

function isClosedWithoutExecution(code: string): boolean {
  return (ERASURE_CLOSED_WITHOUT_EXECUTION_CODES as readonly string[]).includes(code);
}

export async function updatePrivacyRequestForAdmin({
  auth,
  input,
}: {
  auth: SupabaseAuthContext;
  input: PrivacyRequestAdminUpdate;
}): Promise<PrivacyRequestAdminSummary> {
  assertAdmin(auth);
  const current = await readAdminRequest(input.requestId);
  assertErasureClosure(current, input);
  const terminal = isClosed(input.status);
  const closing = terminal && !isClosed(current.status);
  // Art. 12.4 RGPD : un refus est motivé auprès du demandeur, dans l'email de clôture.
  if (closing && input.status === "rejected" && !input.response?.trim()) {
    throw new PublicApiError("Indiquez au demandeur les motifs du refus.", 400);
  }
  const now = new Date().toISOString();
  const withdrawal = approvalWithdrawal(current, terminal);
  const update = supabaseAdmin
    .from("data_subject_requests")
    .update({
      status: input.status,
      identity_status: input.identityStatus,
      resolution_code: input.resolutionCode || null,
      operator_notes: input.operatorNotes || null,
      completed_at: terminal ? now : null,
      ...(closing
        ? {
            metadata: withPendingClosure(withdrawal ?? current.metadata, {
              status: input.status as "completed" | "rejected",
              closedAt: now,
              erasureExecuted: false,
              response: input.response ?? null,
            }),
          }
        : withdrawal
          ? { metadata: withdrawal }
          : {}),
    })
    .eq("id", input.requestId);
  // Un effacement approuvé a pu commencer depuis la lecture : son départ ne doit pas être effacé d'ici.
  const { data, error } = await (withdrawal ? update.eq("updated_at", current.updated_at) : update)
    .select(ADMIN_COLUMNS)
    .single();
  if (withdrawal && error?.code === "PGRST116") {
    throw new PublicApiError("La demande vient de changer, rechargez la page.", 409);
  }
  if (error) throw error;
  const typed = data as Pick<PrivacyRequestRow, AdminColumn>;
  if (closing) await notifyPrivacyRequestClosed(typed);
  return toAdminSummary(typed);
}

// Application data owned by the requester, deleted explicitly (with counts for the audit trail)
// before the auth user is removed; every one of these also cascades from auth.users, except
// sale_workspace_collaborators.collaborator_user_id (`on delete set null`: the invitation would stay,
// with the invited address). Records the law obliges us to keep stay out: data_subject_requests
// (proof of handling), commercial_acceptances, RETAINED_PROOF_TABLES and valuation_estimates are
// detached (user_id set null) by their foreign keys. CASCADED_ACCOUNT_TABLES leave with the auth user.
// `privacy-erasure-tables.test.ts` compares these lists with the schema.
export const ERASURE_TABLES: ReadonlyArray<readonly [table: string, column: string]> = [
  ["user_alerts", "user_id"],
  ["user_alert_matches", "user_id"],
  ["user_alert_notifications", "user_id"],
  ["user_favorites", "user_id"],
  ["user_followed_sale_snapshots", "user_id"],
  ["user_investor_profiles", "user_id"],
  ["account_product_events", "user_id"],
  ["sale_signal_feedback", "user_id"],
  ["sale_reminder_dispatches", "user_id"],
  ["weekly_digest_dispatches", "user_id"],
  ["sale_result_dispatches", "user_id"],
  ["launch_offer_end_notices", "user_id"],
  ["launch_offer_end_notice_optouts", "user_id"],
  ["onboarding_email_notices", "user_id"],
  ["onboarding_email_optouts", "user_id"],
  ["user_watched_zones", "user_id"],
  ["user_sale_change_events", "user_id"],
  ["user_sale_watch_snapshots", "user_id"],
  ["user_sale_analysis_items", "user_id"],
  ["user_sale_analysis_sets", "user_id"],
  ["saved_property_reports", "user_id"],
  ["property_report_exports", "user_id"],
  ["sale_data_exports", "user_id"],
  ["sale_workspace_annotations", "author_id"],
  ["sale_workspace_collaborators", "owner_id"],
  ["sale_workspace_collaborators", "invited_by"],
  // Invitations reçues par le compte (les invitations à son adresse sans compte : voir l'effacement).
  ["sale_workspace_collaborators", "collaborator_user_id"],
  ["sale_workspaces", "user_id"],
  ["lawyer_referral_requests", "requester_id"],
  ["data_refresh_requests", "user_id"],
  ["feature_usage_events", "user_id"],
  ["user_notification_preferences", "user_id"],
  ["offer_opening_notifications", "user_id"],
  ["email_send_log", "user_id"],
  ["information_agent_messages", "user_id"],
  ["information_agent_missions", "user_id"],
  ["information_agent_case_subscribers", "user_id"],
  ["user_subscriptions", "user_id"],
];

/**
 * Tables du compte que seule la cascade depuis `auth.users` supprime, dans la même transaction que le compte.
 * Un achat payé redevient un crédit dès que son déblocage n'existe plus : le déblocage part donc avec le
 * compte, jamais avant lui. Pour les demandes de publication et le profil, `service_role` n'a pas le droit de
 * supprimer : une suppression directe arrêterait l'effacement en cours de route
 * (`supabase/tests/989_account_erasure_privileges.sql`). Remises par l'export d'un compte.
 */
export const CASCADED_ACCOUNT_TABLES: ReadonlyArray<readonly [table: string, column: string]> = [
  ["user_sale_unlocks", "user_id"],
  ["listing_publication_requests", "requester_id"],
  ["user_profiles", "user_id"],
];

/**
 * Preuves d'achat du compte : l'effacement les garde, détachées (`user_id` vidé par leur clé à la suppression
 * du compte), et `purge_expired_billing_proofs` les supprime 10 ans après le paiement. L'export d'un compte
 * les remet avec les tables de `ERASURE_TABLES`.
 */
export const RETAINED_PROOF_TABLES: ReadonlyArray<readonly [table: string, column: string]> = [
  ["sale_unlock_purchases", "user_id"],
  ["stripe_checkout_access_grants", "user_id"],
  ["stripe_payment_lifecycle", "user_id"],
];

/**
 * Lignes qui EMPÊCHENT la suppression du compte (`on delete restrict` vers `auth.users`) : elles sont
 * comptées avant toute suppression, et l'effacement est refusé tant qu'il en reste (sinon il échouerait
 * à la suppression du compte, après avoir déjà effacé ses données). `privacy-erasure-tables.test.ts`
 * vérifie que toute clé `restrict` ou `no action` vers les comptes figure ici.
 */
export const ERASURE_BLOCKING_REFERENCES: ReadonlyArray<
  readonly [table: string, column: string, label: string]
> = [
  [
    "information_agent_cases",
    "created_by",
    "dossier(s) de l'agent d'information créé(s) par ce compte",
  ],
  [
    "outcome_claim_eligibility_decisions",
    "reviewer_user_id",
    "décision(s) de relecture des résultats signée(s) par ce compte",
  ],
  [
    "adjudication_price_statistics_build_reviews",
    "reviewer_id",
    "relecture(s) des statistiques de prix signée(s) par ce compte",
  ],
];

const ERASURE_STORAGE_BUCKETS = ["listing-request-documents"] as const;

type DeleteResult = Promise<{
  count: number | null;
  error: { message?: string; code?: string } | null;
}>;
type DeleteBuilder = {
  from(name: string): {
    delete(options: { count: "exact" }): {
      eq(column: string, value: string): DeleteResult;
    };
  };
};
type CountBuilder = {
  from(name: string): {
    select(
      columns: string,
      options: { count: "exact"; head: true },
    ): {
      eq(column: string, value: string): DeleteResult;
    };
  };
};

export type ErasureGuard = {
  /** Ce qui sera perdu avec le compte, en français ; vide quand rien ne l'est. */
  reasons: string[];
  /** L'exécution exige `confirmFinancialImpact: true`. */
  requiresConfirmation: boolean;
};

/**
 * Garde avant effacement (M2) : abonnement Analyse actif ou encore dans son délai de rétractation, achat
 * à l'unité encore rétractable, rétractation en cours, crédit non utilisé. Le crédit se lit par la base
 * (`account_sale_unlock_credits`, migration 20261202100000) ; sans elle, il est « non vérifiable » et la
 * confirmation est exigée quand même. Un achat récent déduit d'un abonnement n'est pas un achat
 * remboursable, mais il signale un abonnement conclu depuis peu : il exige aussi la confirmation, avec son
 * propre motif. L'effacement n'éteint pas le droit de rétractation : il retire seulement la voie en ligne.
 */
async function computeErasureGuard(userId: string, now: Date = new Date()): Promise<ErasureGuard> {
  const [subscription, contract, purchases, openWithdrawals, credits] = await Promise.all([
    supabaseAdmin
      .from("user_subscriptions")
      .select("status,current_period_end")
      .eq("user_id", userId)
      .maybeSingle(),
    readAnalysisSubscriptionContract(userId),
    listRecentPaidPurchases(userId, now),
    supabaseAdmin
      .from("data_subject_requests")
      .select("id")
      .eq("user_id", userId)
      .eq("request_type", "contract_withdrawal")
      .in("status", OPEN_PRIVACY_REQUEST_STATUSES),
    supabaseAdmin.rpc("account_sale_unlock_credits", { p_user_id: userId }),
  ]);
  if (openWithdrawals.error) throw openWithdrawals.error;
  // Délai de l'opérateur : la fin légale prudente, sans la marge d'affichage de la page.
  const inPeriod = purchases.filter((purchase) =>
    withinWithdrawalLegalPeriod(purchase.paidAt, now),
  );
  const withdrawable = inPeriod.filter((purchase) => !purchase.deducted).length;
  const deducted = inPeriod.length - withdrawable;
  if (subscription.error) throw subscription.error;
  const reasons: string[] = [];
  const period = subscription.data;
  if (period && isPlanPeriodActive(period.status, period.current_period_end, now)) {
    reasons.push(
      `Abonnement Analyse actif (période payée jusqu'au ${formatDate(period.current_period_end)}) : il sera résilié sans remboursement.`,
    );
  }
  if (contract && !withdrawalLastDay(contract.subscribedAt)) {
    reasons.push(
      "Abonnement Analyse à date de souscription inconnue : sa rétractation peut rester possible. Après l'effacement, le titulaire ne pourra plus se rétracter depuis son compte, seulement par email.",
    );
  } else if (contract && withinWithdrawalLegalPeriod(contract.subscribedAt, now)) {
    reasons.push(
      "Abonnement Analyse souscrit depuis moins de 14 jours (calcul prudent) : sa rétractation reste possible. Après l'effacement, le titulaire ne pourra plus se rétracter depuis son compte, seulement par email.",
    );
  }
  if (withdrawable) {
    reasons.push(
      `${withdrawable} achat(s) à l'unité encore dans le délai de rétractation (calcul prudent) : après l'effacement, le titulaire ne pourra plus se rétracter depuis son compte, seulement par email. Vérifiez avec lui avant d'effacer.`,
    );
  }
  const pendingWithdrawals = openWithdrawals.data?.length ?? 0;
  if (pendingWithdrawals) {
    reasons.push(
      `${pendingWithdrawals} rétractation(s) en cours : ${pendingWithdrawals > 1 ? "traitez-les" : "traitez-la"} avant d'effacer.`,
    );
  }
  if (deducted) {
    reasons.push(
      `${deducted} achat(s) à l'unité récent(s) déduit(s) du premier mois d'un abonnement : non remboursable(s) seul(s), mais la rétractation de cet abonnement reste possible : après l'effacement, le titulaire ne pourra plus se rétracter depuis son compte, seulement par email.`,
    );
  }
  if (credits.error) {
    if ((credits.error as { code?: string }).code !== "PGRST202") throw credits.error;
    reasons.push(
      "Crédits d'achat à l'unité non vérifiables (migration 20261202100000 en attente).",
    );
  } else if ((credits.data ?? 0) > 0) {
    reasons.push(`${credits.data} crédit(s) d'achat à l'unité non utilisé(s) : ils seront perdus.`);
  }
  return { reasons, requiresConfirmation: reasons.length > 0 };
}

/** La garde d'une demande d'effacement, pour le panneau (avant l'exécution). */
export async function getErasureGuardForRequest({
  auth,
  requestId,
}: {
  auth: SupabaseAuthContext;
  requestId: string;
}): Promise<ErasureGuard> {
  assertAdmin(auth);
  const request = await readAdminRequest(requestId);
  if (request.request_type !== "erasure") {
    throw new PublicApiError("Cette demande n'est pas une demande d'effacement.", 409);
  }
  if (!request.user_id) return { reasons: [], requiresConfirmation: false };
  return computeErasureGuard(request.user_id);
}

/** Table dont le contrôle ou la suppression a échoué : `table` se journalise, le message d'origine non. */
export class ErasureTableError extends Error {
  constructor(
    readonly table: string,
    detail: string | undefined,
    step: "Erasure" | "Erasure check" = "Erasure",
  ) {
    super(`${step} failed in ${table}: ${detail ?? "unknown error"}`);
    this.name = "ErasureTableError";
  }
}

/** Lignes qui retiennent le compte, comptées par table (`ERASURE_BLOCKING_REFERENCES`). */
async function listBlockingReferences(userId: string): Promise<string[]> {
  const blocking: string[] = [];
  for (const [table, column, label] of ERASURE_BLOCKING_REFERENCES) {
    // Simple compte : une de ces tables n'a pas d'`id`, et un nom littéral reste lisible par check-security-invariants.
    const { count, error } = await (supabaseAdmin as unknown as CountBuilder)
      .from(table)
      .select("created_at", { count: "exact", head: true })
      .eq(column, userId);
    if (error) throw new ErasureTableError(table, error.message, "Erasure check");
    if ((count ?? 0) > 0) blocking.push(`${count} ${label} (${table}.${column})`);
  }
  return blocking;
}

/** F2 : refuse l'effacement, avant toute suppression, si une ligne retient le compte. */
async function assertNoBlockingReference(userId: string): Promise<void> {
  const blocking = await listBlockingReferences(userId);
  if (blocking.length) {
    throw new PublicApiError(
      `Effacement impossible en l'état, rien n'a été supprimé : ${blocking.join(" ; ")}. Ces lignes empêchent la suppression du compte : à réattribuer ou supprimer avant de relancer.`,
      409,
    );
  }
}

/** Une demande d'effacement ne s'exécute qu'ouverte et avec une identité vérifiée. */
function assertErasureExecutable(
  request: Pick<PrivacyRequestRow, "request_type" | "status" | "identity_status">,
): void {
  if (request.request_type !== "erasure") {
    throw new PublicApiError("Cette demande n'est pas une demande d'effacement.", 409);
  }
  if (isClosed(request.status)) {
    throw new PublicApiError("Cette demande est déjà clôturée.", 409);
  }
  if (request.identity_status !== "verified") {
    throw new PublicApiError(
      "Vérifiez l'identité du demandeur avant d'exécuter l'effacement.",
      409,
    );
  }
}

/** Exécution par un administrateur, depuis Conformité : il retape l'adresse du demandeur. */
export async function executePrivacyErasure({
  auth,
  input,
}: {
  auth: SupabaseAuthContext;
  input: z.output<typeof privacyErasureExecuteSchema>;
}): Promise<PrivacyErasureReport> {
  assertAdmin(auth);
  const request = await readAdminRequest(input.requestId);
  assertErasureExecutable(request);
  if (normalizeEmail(input.confirmEmail) !== normalizeEmail(request.requester_email)) {
    throw new PublicApiError(
      "L'adresse de confirmation ne correspond pas à celle du demandeur.",
      400,
    );
  }
  if (privacyRequestSubjectKind(request) === "information_agent_professional") {
    return executeProfessionalErasure({ auth, request });
  }
  if (request.user_id === auth.userId) {
    throw new PublicApiError(
      "Un administrateur ne peut pas effacer son propre compte depuis cet écran.",
      409,
    );
  }
  return eraseAccount({
    request,
    executedBy: auth.userId,
    confirmFinancialImpact: input.confirmFinancialImpact === true,
  });
}

/** `executed_by` et `started_by` d'un effacement approuvé par le propriétaire, sans administrateur connecté. */
const OWNER_APPROVAL_EXECUTOR = "owner_approval";

/** L'accord du propriétaire tient toujours, et la demande est encore exécutable. */
function assertStillApproved(
  request: Pick<PrivacyRequestRow, "request_type" | "status" | "identity_status" | "metadata">,
): void {
  if (!pendingErasureApprovalOf(request.metadata)) {
    throw new PublicApiError("L'approbation a été retirée.", 409);
  }
  assertErasureExecutable(request);
}

/**
 * Exécution d'un effacement approuvé par le propriétaire. Réservée à `privacy-erasure-approval.ts`, qui
 * tient le délai et les essais de l'approbation. Personne n'a la demande sous les yeux : aux contrôles du
 * bouton s'ajoutent ceux de `unattendedErasureObstacles`, la perte financière n'est jamais confirmée, et
 * l'accord est relu juste avant la première suppression.
 */
export async function executeApprovedErasure(requestId: string): Promise<void> {
  const request = await readAdminRequest(requestId);
  assertStillApproved(request);
  if (privacyRequestSubjectKind(request) === "information_agent_professional") {
    throw new PublicApiError(
      "Le demandeur n'est pas titulaire d'un compte : son effacement s'exécute dans Conformité.",
      409,
    );
  }
  const startedAccountId = erasureStartOf(request.metadata).accountId;
  if (request.user_id) {
    const obstacles = await unattendedErasureObstacles({
      requestId,
      userId: request.user_id,
      erasureStarted: startedAccountId === request.user_id,
    });
    const blocking = await listBlockingReferences(request.user_id);
    if (blocking.length) {
      obstacles.push(
        `Des lignes empêchent la suppression du compte, à réattribuer ou supprimer : ${blocking.join(" ; ")}.`,
      );
    }
    if (obstacles.length) throw new PublicApiError(obstacles.join(" "), 409);
  } else if (!startedAccountId) {
    throw new PublicApiError(
      "Le compte n'existe plus et aucun effacement commencé ne le désigne : à terminer dans Conformité.",
      409,
    );
  }
  await eraseAccount({
    request,
    executedBy: OWNER_APPROVAL_EXECUTOR,
    confirmFinancialImpact: false,
    recheckBeforeStart: assertStillApproved,
  });
}

/**
 * Erases the account of an executable request: Stripe customers first (so a failure leaves the account
 * intact and the operation can be retried), then application data, uploaded files and finally the auth user.
 *
 * Reprise (F1) : la suppression du compte détache la demande (`user_id` nul). Une nouvelle tentative
 * après une clôture manquée retrouve le compte dans `metadata.erasure.account_id` (écrit avant toute
 * suppression), refait ce qui ne dépend pas du compte (clients Stripe, journal des emails et invitations
 * par adresse, fichiers) et clôt la demande au lieu d'échouer.
 */
async function eraseAccount({
  request,
  executedBy,
  confirmFinancialImpact,
  recheckBeforeStart,
}: {
  request: Pick<PrivacyRequestRow, AdminColumn>;
  executedBy: string;
  confirmFinancialImpact: boolean;
  recheckBeforeStart?: StartRecheck;
}): Promise<PrivacyErasureReport> {
  const liveUserId = request.user_id;
  const accountId = liveUserId ?? erasureStartOf(request.metadata).accountId;
  if (liveUserId) {
    const { data: profile, error: profileError } = await supabaseAdmin
      .from("user_profiles")
      .select("user_role")
      .eq("user_id", liveUserId)
      .maybeSingle();
    if (profileError) throw profileError;
    if (profile?.user_role === "admin") {
      throw new PublicApiError(
        "Un compte administrateur ne peut pas être effacé automatiquement.",
        409,
      );
    }
    const guard = await computeErasureGuard(liveUserId);
    if (guard.requiresConfirmation && !confirmFinancialImpact) {
      throw new PublicApiError(
        `Confirmation supplémentaire requise : ${guard.reasons.join(" ")}`,
        409,
      );
    }
    await assertNoBlockingReference(liveUserId);
    await recordErasureStart(request.id, liveUserId, executedBy, recheckBeforeStart);
  }

  const stripeCustomersDeleted = accountId ? await deleteStripeCustomers(accountId) : 0;

  const deletedRows: Record<string, number> = {};
  // Compte déjà supprimé : ses lignes sont parties en cascade avec lui.
  if (liveUserId) {
    for (const [table, column] of ERASURE_TABLES) {
      const { count, error } = await (supabaseAdmin as unknown as DeleteBuilder)
        .from(table)
        .delete({ count: "exact" })
        .eq(column, liveUserId);
      if (error) throw new ErasureTableError(table, error.message);
      deletedRows[`${table}.${column}`] = count ?? 0;
    }
  }

  // Par l'adresse, en minuscules, que la personne a confirmée ci-dessus : le journal des emails envoyés
  // (envoi avant la création du compte, lien perdu) et les invitations à un espace de travail reçues à
  // cette adresse sans compte. Avant la suppression Auth : l'adresse y est encore.
  const address = normalizeEmail(request.requester_email);
  const { count: logCount, error: logError } = await (supabaseAdmin as unknown as DeleteBuilder)
    .from("email_send_log")
    .delete({ count: "exact" })
    .eq("to_address", address);
  if (logError) throw new ErasureTableError("email_send_log", logError.message);
  deletedRows["email_send_log.to_address"] = logCount ?? 0;
  deletedRows["sale_workspace_collaborators.invited_email"] =
    await deleteInvitationsToAddress(address);

  let storageObjectsRemoved = 0;
  if (accountId) {
    for (const bucket of ERASURE_STORAGE_BUCKETS) {
      storageObjectsRemoved += await removeUserStorageObjects(bucket, accountId);
    }
  }

  if (liveUserId) {
    const { error: deleteUserError } = await supabaseAdmin.auth.admin.deleteUser(liveUserId);
    // Déjà supprimé (course entre deux tentatives) : le but est atteint.
    if (deleteUserError && (deleteUserError as { status?: number }).status !== 404) {
      throw deleteUserError;
    }
  }

  const executedAt = new Date().toISOString();
  const report = {
    executed_at: executedAt,
    executed_by: executedBy,
    account_already_deleted: !liveUserId,
    stripe_customers_deleted: stripeCustomersDeleted,
    storage_objects_removed: storageObjectsRemoved,
    deleted_rows: deletedRows,
  };
  const closed = await closeErasure(request, "erasure_executed", report, executedAt);
  return {
    request: closed,
    stripeCustomerDeleted: stripeCustomersDeleted > 0,
    deletedRows,
    storageObjectsRemoved,
    authUserDeleted: true,
  };
}

const INVITATION_PAGE_SIZE = 1000;
const INVITATION_DELETE_CHUNK = 100;

/**
 * Invitations à un espace de travail envoyées à `address` (déjà normalisée). `ilike` ne fait que réduire
 * la lecture (PostgREST lit `*` comme `%`) : seule l'égalité exacte de l'adresse normalisée retient une
 * ligne, puis la suppression vise ces identifiants. Rend le nombre de lignes supprimées.
 */
async function deleteInvitationsToAddress(address: string): Promise<number> {
  const ids: string[] = [];
  for (let from = 0; ; from += INVITATION_PAGE_SIZE) {
    const { data, error } = await supabaseAdmin
      .from("sale_workspace_collaborators")
      .select("id,invited_email")
      .ilike("invited_email", escapeLikePattern(address))
      .order("id")
      .range(from, from + INVITATION_PAGE_SIZE - 1);
    if (error) throw new ErasureTableError("sale_workspace_collaborators", error.message);
    for (const row of data ?? []) {
      if (normalizeEmail(row.invited_email) === address) ids.push(row.id);
    }
    if ((data?.length ?? 0) < INVITATION_PAGE_SIZE) break;
  }
  let deleted = 0;
  for (let index = 0; index < ids.length; index += INVITATION_DELETE_CHUNK) {
    const { count, error } = await supabaseAdmin
      .from("sale_workspace_collaborators")
      .delete({ count: "exact" })
      .in("id", ids.slice(index, index + INVITATION_DELETE_CHUNK));
    if (error) throw new ErasureTableError("sale_workspace_collaborators", error.message);
    deleted += count ?? 0;
  }
  return deleted;
}

/** Contrôle de la demande relue au départ ; il lève pour arrêter l'effacement avant toute suppression. */
type StartRecheck = (request: Pick<PrivacyRequestRow, AdminColumn>) => void;

/**
 * Garde le compte visé dans la demande, avant toute suppression (reprise F1). Relit `metadata` : un email de
 * suivi ou une approbation ont pu s'y écrire pendant les contrôles. Avec `recheck`, la demande relue est
 * contrôlée, et le départ ne s'écrit que si elle n'a pas changé depuis.
 */
async function recordErasureStart(
  requestId: string,
  userId: string,
  startedBy: string,
  recheck?: StartRecheck,
): Promise<void> {
  const request = await readAdminRequest(requestId);
  recheck?.(request);
  const update = supabaseAdmin
    .from("data_subject_requests")
    .update({
      metadata: {
        ...metadataRecord(request.metadata),
        erasure: {
          account_id: userId,
          started_at: new Date().toISOString(),
          started_by: startedBy,
        },
      },
    })
    .eq("id", requestId);
  if (!recheck) {
    const { error } = await update;
    if (error) throw error;
    return;
  }
  const { data, error } = await update.eq("updated_at", request.updated_at).select("id");
  if (error) throw error;
  if (!data.length) {
    throw Object.assign(new Error("Request changed before the erasure started"), {
      code: "request_changed",
    });
  }
}

/** Clôt une demande d'effacement exécutée, puis envoie l'email de clôture à `requester_email`. */
async function closeErasure(
  request: Pick<PrivacyRequestRow, AdminColumn>,
  resolutionCode: (typeof ERASURE_EXECUTED_CODES)[number],
  report: Record<string, unknown>,
  executedAt: string,
): Promise<PrivacyRequestAdminSummary> {
  const current = await readAdminRequest(request.id);
  const { data: closed, error: closeError } = await supabaseAdmin
    .from("data_subject_requests")
    .update({
      status: "completed",
      resolution_code: resolutionCode,
      completed_at: executedAt,
      operator_notes: [current.operator_notes, `Effacement exécuté: ${JSON.stringify(report)}`]
        .filter(Boolean)
        .join("\n")
        .slice(0, 8000),
      metadata: withPendingClosure(withExecutedErasureApproval(current.metadata), {
        status: "completed",
        closedAt: executedAt,
        erasureExecuted: true,
        response: null,
      }),
    })
    .eq("id", request.id)
    .select(ADMIN_COLUMNS)
    .single();
  if (closeError) throw closeError;
  const typed = closed as Pick<PrivacyRequestRow, AdminColumn>;
  await notifyPrivacyRequestClosed(typed);
  return toAdminSummary(typed);
}

/**
 * Copie des données d'un professionnel sans compte (demande d'accès ou de portabilité vérifiée par le
 * lien signé de l'email). Réservé aux administrateurs ; l'export est remis à l'adresse du demandeur.
 */
export async function exportProfessionalPrivacyData({
  auth,
  requestId,
}: {
  auth: SupabaseAuthContext;
  requestId: string;
}): Promise<ProfessionalDataExport> {
  assertAdmin(auth);
  const request = await readAdminRequest(requestId);
  if (
    privacyRequestSubjectKind(request) !== "information_agent_professional" ||
    !["access", "portability"].includes(request.request_type)
  ) {
    throw new PublicApiError(
      "Cette demande n'est pas une demande d'accès d'un professionnel.",
      409,
    );
  }
  if (request.identity_status !== "verified") {
    throw new PublicApiError("Vérifiez l'identité du demandeur avant d'exporter ses données.", 409);
  }
  return collectProfessionalData(request.requester_email);
}

/**
 * Effacement demandé par un professionnel sans compte : ses messages, dossiers et pièces de l'agent
 * d'information. L'administrateur retape l'adresse, comme pour un compte (vérifié par l'appelant).
 */
async function executeProfessionalErasure({
  auth,
  request,
}: {
  auth: SupabaseAuthContext;
  request: Pick<PrivacyRequestRow, AdminColumn>;
}): Promise<PrivacyErasureReport> {
  const erased: ProfessionalErasureReport = await eraseProfessionalData(request.requester_email);
  const executedAt = new Date().toISOString();
  const report = {
    executed_at: executedAt,
    executed_by: auth.userId,
    kind: "information_agent_professional",
    storage_objects_queued: erased.storageObjectsQueued,
    deleted_rows: erased.deletedRows,
  };
  const closed = await closeErasure(
    request,
    "information_agent_professional_erasure_executed",
    report,
    executedAt,
  );
  return {
    request: closed,
    stripeCustomerDeleted: false,
    deletedRows: erased.deletedRows,
    storageObjectsRemoved: erased.storageObjectsQueued,
    authUserDeleted: false,
  };
}

/**
 * M1 : tous les clients Stripe du compte (`stripeCustomerIdsOfAccount`). Un client déjà supprimé chez Stripe
 * compte comme supprimé. Rend le nombre de clients supprimés.
 */
async function deleteStripeCustomers(userId: string): Promise<number> {
  const stripe = getStripe();
  const ids = await stripeCustomerIdsOfAccount(stripe, userId);
  for (const customerId of ids) {
    try {
      await stripe.customers.del(customerId);
    } catch (stripeError) {
      // Already deleted on the Stripe side: the goal is reached, keep going.
      if (!isStripeResourceMissing(stripeError)) throw stripeError;
    }
  }
  return ids.size;
}

async function removeUserStorageObjects(bucket: string, userId: string): Promise<number> {
  const storage = supabaseAdmin.storage.from(bucket);
  const paths: string[] = [];
  const { data: folders, error } = await storage.list(userId, { limit: 1000 });
  if (error) throw error;
  for (const entry of folders ?? []) {
    if (entry.id) {
      paths.push(`${userId}/${entry.name}`);
      continue;
    }
    const { data: files, error: listError } = await storage.list(`${userId}/${entry.name}`, {
      limit: 1000,
    });
    if (listError) throw listError;
    for (const file of files ?? []) paths.push(`${userId}/${entry.name}/${file.name}`);
  }
  if (!paths.length) return 0;
  const { error: removeError } = await storage.remove(paths);
  if (removeError) throw removeError;
  return paths.length;
}

type UserColumn =
  | "id"
  | "request_type"
  | "status"
  | "identity_status"
  | "message"
  | "submitted_at"
  | "acknowledged_at"
  | "due_at"
  | "completed_at"
  | "resolution_code";
type AdminColumn =
  | UserColumn
  | "requester_email"
  | "user_id"
  | "operator_notes"
  | "metadata"
  | "updated_at";

function notificationStatus(value: Json | undefined): NotificationStatus {
  const status = metadataRecord(value).status;
  return status === "pending" || status === "sent" || status === "failed" ? status : null;
}

function toAdminSummary(row: Pick<PrivacyRequestRow, AdminColumn>): PrivacyRequestAdminSummary {
  const notifications = metadataRecord(metadataRecord(row.metadata).notifications);
  const closureResponse = metadataRecord(notifications.closure).response;
  return {
    ...toPrivacyRequestSummary(row),
    requesterEmail: row.requester_email,
    userId: row.user_id,
    subjectKind: privacyRequestSubjectKind(row),
    operatorNotes: row.operator_notes,
    deadline: privacyDeadlineStatus(row.due_at, row.status),
    withdrawalPurchaseId: withdrawalPurchaseIdOf(row.metadata),
    withdrawalDeclarant:
      row.request_type === "contract_withdrawal" ? withdrawalDeclarantOf(row.metadata) : null,
    notifications: {
      operator: notificationStatus(notifications.operator),
      acknowledgement: notificationStatus(notifications.acknowledgement),
      closure: notificationStatus(notifications.closure),
    },
    closureResponse: typeof closureResponse === "string" ? closureResponse : null,
  };
}

function toPrivacyRequestSummary(row: Pick<PrivacyRequestRow, UserColumn>): PrivacyRequestSummary {
  return {
    id: row.id,
    requestType: parseStored(privacyRequestTypeSchema, row.request_type, "demande RGPD"),
    status: parseStored(privacyRequestStatusSchema, row.status, "demande RGPD"),
    identityStatus: row.identity_status,
    message: row.message,
    submittedAt: row.submitted_at,
    acknowledgedAt: row.acknowledged_at,
    dueAt: row.due_at,
    completedAt: row.completed_at,
    resolutionCode: row.resolution_code,
  };
}
