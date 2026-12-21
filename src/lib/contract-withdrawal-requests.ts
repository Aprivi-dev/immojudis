import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Tables } from "@/integrations/supabase/types";
import {
  ANALYSIS_RECURRING_INTERVAL,
  ANALYSIS_RECURRING_INTERVAL_COUNT,
  analysisOfferLabelMatchesPrice,
  resolveAnalysisOfferLabel,
} from "@/lib/analysis-offer";
import { PublicApiError } from "@/lib/api-errors";
import { ANALYSIS_ACCEPTANCE_PURPOSE } from "@/lib/commercial-acceptance";
import { errorDetailForLog } from "@/lib/error-detail-for-log";
import { formatDate } from "@/lib/format/dates";
import { propertyTypeLabel } from "@/lib/format/property-labels";
import { asRecord, numberValue, stringValue } from "@/lib/guards";
import {
  NOTIFIABLE_COLUMNS,
  notifyPrivacyRequestReceived,
  type NotifiableRequest,
} from "@/lib/privacy-request-notifications";
import {
  cleanDeclarantName,
  cleanDeclarationText,
  withdrawalDeclarantOf,
  withdrawalMetadata,
  withdrawalPurchaseIdOf,
  withdrawalTargetOf,
  type WithdrawalTarget,
} from "@/lib/privacy-request-types";
import { listRecentPaidPurchases, OPEN_STATUSES } from "@/lib/privacy-requests";
import { UNLOCKED_VIEW, type DETAIL_VIEW } from "@/lib/sale-views";
import { SIGNUP_NAME_MAX_LENGTH } from "@/lib/signup-name";
import { withinWithdrawalDisplay } from "@/lib/withdrawal-period";

/**
 * Page « Renoncer au contrat », côté serveur : les contrats que le compte connecté peut y choisir, et le
 * dépôt d'une rétractation, seule voie de dépôt d'une demande `contract_withdrawal`.
 *
 * - Un contrat est proposé tant que sa fin d'affichage n'est pas passée (`withdrawal-period.ts`) : la liste
 *   ne décide pas du droit, l'équipe tranche à l'examen dans Conformité.
 * - Ce que la personne voit du contrat (date, prix, ligne de la vente) et le prénom et le nom qu'elle
 *   confirme sont figés dans la demande au dépôt : l'accusé de réception les reprend tels quels.
 * - Une seule rétractation ouverte par contrat : un nouvel envoi renvoie celle qui existe, sans accusé. Deux
 *   envois simultanés reçoivent le même identifiant de demande (`withdrawalRequestId`) : la clé primaire
 *   refuse le second, qui renvoie alors la première.
 * - Le plafond de cinq demandes ouvertes du formulaire Mes droits ne s'applique pas ici ; la limite de débit
 *   est posée par la route.
 * - Prénom, nom et précisions ne vont dans aucun journal : seules des clés techniques y sont écrites.
 */

/** Contrat proposé sur la page : `id` vaut `subscription` ou l'identifiant de l'achat à l'unité. */
export type WithdrawableContract = {
  id: string;
  target: WithdrawalTarget;
  /** Achat dont une vente a été ouverte (rappel de la renonciation cochée avant le paiement). */
  accessProvided: boolean;
  /** Rétractation ouverte pour ce contrat : il reste affiché, mais ne peut plus être choisi. */
  openWithdrawal: { requestId: string; submittedAt: string } | null;
};

export type WithdrawalPageData = {
  /** Adresse du compte, seule destinataire de l'accusé ; prénom et nom connus du compte (vides sinon). */
  account: { email: string; firstName: string; lastName: string };
  /** Du plus récent au plus ancien. */
  contracts: WithdrawableContract[];
};

/** Ce que l'écran de confirmation reprend d'une rétractation enregistrée. */
export type WithdrawalReceipt = {
  requestId: string;
  contractId: string;
  target: WithdrawalTarget;
  declarant: string | null;
  acknowledgementEmail: string;
  submittedAt: string;
  dueAt: string;
  message: string | null;
};

export type WithdrawalFilingResult = {
  outcome: "created" | "already_filed";
  receipt: WithdrawalReceipt;
};

const SUBSCRIPTION_CONTRACT_ID = "subscription";

const declarantNameSchema = z
  .string()
  .max(1000)
  .transform(cleanDeclarantName)
  .pipe(z.string().min(1).max(SIGNUP_NAME_MAX_LENGTH));

export const withdrawalFilingSchema = z.object({
  contractId: z.union([z.literal(SUBSCRIPTION_CONTRACT_ID), z.string().guid()]),
  firstName: declarantNameSchema,
  lastName: declarantNameSchema,
  message: z
    .string()
    .max(4000)
    .optional()
    .transform((value) => cleanDeclarationText(value ?? "")),
});

export type WithdrawalFilingInput = z.input<typeof withdrawalFilingSchema>;

type WithdrawalRow = NotifiableRequest;

function requesterEmailOf(auth: SupabaseAuthContext): string {
  const email = typeof auth.claims.email === "string" ? auth.claims.email.trim() : "";
  if (!email) throw new PublicApiError("Une adresse email vérifiée est requise.", 400);
  return email;
}

function accountOf(auth: SupabaseAuthContext): WithdrawalPageData["account"] {
  const metadata = asRecord(auth.claims.user_metadata);
  return {
    email: requesterEmailOf(auth),
    firstName: cleanDeclarantName(stringValue(metadata.first_name) ?? ""),
    lastName: cleanDeclarantName(stringValue(metadata.last_name) ?? ""),
  };
}

/** Le plus tardif des horodatages lisibles, ou `null`. */
function latestInstant(values: readonly unknown[]): string | null {
  let latest: { value: string; time: number } | null = null;
  for (const value of values) {
    const text = stringValue(value);
    const time = text ? Date.parse(text) : Number.NaN;
    if (text && !Number.isNaN(time) && (!latest || time > latest.time))
      latest = { value: text, time };
  }
  return latest?.value ?? null;
}

/**
 * L'abonnement Analyse du compte, s'il en a un chez Stripe : sa conclusion est le plus tardif des
 * horodatages disponibles (création de l'abonnement chez Stripe, paiement confirmé d'une souscription), et
 * son prix mensuel le libellé public du site quand il correspond au prix réellement facturé (sinon aucun
 * prix n'est affiché).
 */
async function readSubscriptionTarget(
  userId: string,
): Promise<Extract<WithdrawalTarget, { kind: "subscription" }> | null> {
  const [subscription, acceptances] = await Promise.all([
    supabaseAdmin
      .from("user_subscriptions")
      .select("stripe_subscription_id,metadata")
      .eq("user_id", userId)
      .maybeSingle(),
    supabaseAdmin
      .from("commercial_acceptances")
      .select("id")
      .eq("user_id", userId)
      .eq("purpose", ANALYSIS_ACCEPTANCE_PURPOSE),
  ]);
  if (subscription.error) throw subscription.error;
  if (acceptances.error) throw acceptances.error;
  if (!subscription.data?.stripe_subscription_id) return null;
  const acceptanceIds = (acceptances.data ?? []).map((row) => row.id);
  const deliveries = acceptanceIds.length
    ? await supabaseAdmin
        .from("commercial_confirmation_deliveries")
        .select("paid_at")
        .in("acceptance_id", acceptanceIds)
    : { data: [], error: null };
  if (deliveries.error) throw deliveries.error;
  const metadata = asRecord(subscription.data.metadata);
  const label = resolveAnalysisOfferLabel();
  const amountCents = numberValue(metadata.stripe_price_amount_cents);
  const monthly =
    metadata.stripe_price_interval === ANALYSIS_RECURRING_INTERVAL &&
    metadata.stripe_price_interval_count === ANALYSIS_RECURRING_INTERVAL_COUNT;
  return {
    kind: "subscription",
    subscribedAt: latestInstant([
      metadata.stripe_subscription_created_at,
      ...(deliveries.data ?? []).map((row) => row.paid_at),
    ]),
    priceLabel:
      monthly && amountCents !== null && analysisOfferLabelMatchesPrice(label, amountCents)
        ? label
        : null,
  };
}

/**
 * Achats dont une vente a été ouverte : une ligne de `user_sale_unlocks` les désigne (vente achetée, ou
 * crédit utilisé). Même définition pour la page et pour l'écran de l'opérateur.
 */
export async function purchasesWithAccessProvided(
  purchaseIds: readonly string[],
): Promise<Set<string>> {
  if (!purchaseIds.length) return new Set();
  const { data, error } = await supabaseAdmin
    .from("user_sale_unlocks")
    .select("purchase_id")
    .in("purchase_id", [...purchaseIds]);
  if (error) throw error;
  return new Set((data ?? []).flatMap((row) => (row.purchase_id ? [row.purchase_id] : [])));
}

/** « Appartement, Marseille 8e · audience du 15 janvier 2027 » : ce qui est connu de la vente. */
function saleLineOf(sale: {
  property_type: string | null;
  city: string | null;
  sale_date: string | null;
}): string | null {
  const city = sale.city?.replace(/\s+/g, " ").trim();
  const place = [sale.property_type ? propertyTypeLabel(sale.property_type) : null, city || null]
    .filter(Boolean)
    .join(", ");
  const hearing = sale.sale_date ? `audience du ${formatDate(sale.sale_date)}` : null;
  return [place || null, hearing].filter(Boolean).join(" · ") || null;
}

/**
 * Ligne de chaque vente achetée, lue avec le client du compte dans la vue de ses ventes débloquées : rien
 * n'est lu au-delà de ce que le compte voit déjà. Une vente absente de la vue (retirée, crédit non utilisé)
 * n'a pas de ligne. Une lecture impossible n'empêche pas la page : les achats restent listés sans leur
 * ligne, et l'échec est journalisé.
 */
async function readSaleLines(
  auth: SupabaseAuthContext,
  saleIds: readonly string[],
): Promise<Map<string, string>> {
  if (!saleIds.length) return new Map();
  const { data, error } = await auth.supabase
    .from(UNLOCKED_VIEW as typeof DETAIL_VIEW)
    .select("id,property_type,city,sale_date")
    .in("id", [...saleIds]);
  if (error) {
    console.warn(
      JSON.stringify({
        scope: "contract-withdrawal-requests",
        event: "sale_lines_unreadable",
        error: errorDetailForLog(error),
      }),
    );
    return new Map();
  }
  return new Map(
    (data ?? []).flatMap((sale) => {
      const line = sale.id ? saleLineOf(sale) : null;
      return sale.id && line ? [[sale.id, line] as const] : [];
    }),
  );
}

/** Les rétractations du compte (toutes, du plus ancien au plus récent), pour le doublon et le suivi. */
async function readWithdrawals(userId: string): Promise<WithdrawalRow[]> {
  const { data, error } = await supabaseAdmin
    .from("data_subject_requests")
    .select(NOTIFIABLE_COLUMNS)
    .eq("user_id", userId)
    .eq("request_type", "contract_withdrawal")
    .order("submitted_at", { ascending: true });
  if (error) throw error;
  return data ?? [];
}

function contractIdOf(row: Pick<Tables<"data_subject_requests">, "metadata">): string {
  return withdrawalPurchaseIdOf(row.metadata) ?? SUBSCRIPTION_CONTRACT_ID;
}

function isOpen(row: Pick<Tables<"data_subject_requests">, "status">): boolean {
  return (OPEN_STATUSES as readonly string[]).includes(row.status);
}

function openWithdrawalFor(rows: readonly WithdrawalRow[], contractId: string) {
  return rows.find((row) => isOpen(row) && contractIdOf(row) === contractId) ?? null;
}

function conclusionOf(target: WithdrawalTarget): string | null {
  return target.kind === "subscription" ? target.subscribedAt : (target.purchase?.paidAt ?? null);
}

async function readContracts(
  auth: SupabaseAuthContext,
  now: Date,
): Promise<{ contracts: WithdrawableContract[]; withdrawals: WithdrawalRow[] }> {
  const [subscription, purchases, withdrawals] = await Promise.all([
    readSubscriptionTarget(auth.userId),
    listRecentPaidPurchases(auth.userId, now),
    readWithdrawals(auth.userId),
  ]);
  // Un achat déduit du premier mois d'un abonnement n'est plus remboursable seul : c'est l'abonnement
  // qui est proposé.
  const listed = purchases.filter(
    (purchase) => !purchase.deducted && withinWithdrawalDisplay(purchase.paidAt, now),
  );
  const [accessProvided, saleLines] = await Promise.all([
    purchasesWithAccessProvided(listed.map((purchase) => purchase.id)),
    readSaleLines(
      auth,
      listed.flatMap((purchase) => (purchase.saleId ? [purchase.saleId] : [])),
    ),
  ]);
  const candidates: Array<Omit<WithdrawableContract, "openWithdrawal">> = [
    ...(subscription && withinWithdrawalDisplay(subscription.subscribedAt, now)
      ? [{ id: SUBSCRIPTION_CONTRACT_ID, target: subscription, accessProvided: false }]
      : []),
    ...listed.map((purchase) => ({
      id: purchase.id,
      target: {
        kind: "sale_unlock_purchase" as const,
        purchase: { paidAt: purchase.paidAt, amountCents: purchase.amountCents },
        saleLine: (purchase.saleId && saleLines.get(purchase.saleId)) || null,
      },
      accessProvided: accessProvided.has(purchase.id),
    })),
  ];
  const contracts = candidates
    .map((contract) => {
      const open = openWithdrawalFor(withdrawals, contract.id);
      return {
        ...contract,
        openWithdrawal: open ? { requestId: open.id, submittedAt: open.submitted_at } : null,
      };
    })
    // Du plus récent au plus ancien ; un contrat sans date en tête, pour qu'il ne passe pas inaperçu.
    .sort(
      (left, right) =>
        Date.parse(conclusionOf(right.target) ?? "9999") -
        Date.parse(conclusionOf(left.target) ?? "9999"),
    );
  return { contracts, withdrawals };
}

/** Les contrats du compte connecté que la page « Renoncer au contrat » propose. */
export async function listWithdrawableContracts(
  auth: SupabaseAuthContext,
  now: Date = new Date(),
): Promise<WithdrawalPageData> {
  const account = accountOf(auth);
  const { contracts } = await readContracts(auth, now);
  return { account, contracts };
}

function receiptOf(row: WithdrawalRow): WithdrawalReceipt {
  return {
    requestId: row.id,
    contractId: contractIdOf(row),
    target: withdrawalTargetOf(row.metadata),
    declarant: withdrawalDeclarantOf(row.metadata),
    acknowledgementEmail: row.requester_email,
    submittedAt: row.submitted_at,
    dueAt: row.due_at,
    message: row.message,
  };
}

/**
 * Identifiant de la demande, le même pour deux envois simultanés de la même rétractation : il dépend du
 * compte, du contrat et du nombre de rétractations déjà closes pour ce contrat (une nouvelle rétractation
 * reste possible après une clôture, avec un autre identifiant). Forme d'un UUID (version 8).
 */
function withdrawalRequestId(userId: string, contractId: string, closedCount: number): string {
  const hash = createHash("sha256")
    .update(`contract-withdrawal:${userId}:${contractId}:${closedCount}`)
    .digest("hex");
  const variant = ((Number.parseInt(hash[16], 16) & 0x3) | 0x8).toString(16);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** Violation de la clé primaire : un envoi simultané a déjà créé cette rétractation. */
function isDuplicateKey(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "23505";
}

/**
 * Dépose la rétractation du contrat choisi, pour le compte connecté. Le contrat doit appartenir au compte
 * et être encore proposé (sinon 409) ; l'accusé part à l'adresse du compte, jamais à une adresse reçue.
 */
export async function fileContractWithdrawal({
  auth,
  input,
  now = new Date(),
}: {
  auth: SupabaseAuthContext;
  input: z.output<typeof withdrawalFilingSchema>;
  now?: Date;
}): Promise<WithdrawalFilingResult> {
  const requesterEmail = requesterEmailOf(auth);
  const { contracts, withdrawals } = await readContracts(auth, now);
  const contract = contracts.find((candidate) => candidate.id === input.contractId);
  if (!contract) {
    throw new PublicApiError("Ce contrat ne peut plus être choisi sur cette page.", 409, {
      code: "CONFLICT",
    });
  }
  const existing = openWithdrawalFor(withdrawals, contract.id);
  if (existing) return { outcome: "already_filed", receipt: receiptOf(existing) };

  const closedCount = withdrawals.filter(
    (row) => !isOpen(row) && contractIdOf(row) === contract.id,
  ).length;
  const { data, error } = await supabaseAdmin
    .from("data_subject_requests")
    .insert({
      id: withdrawalRequestId(auth.userId, contract.id, closedCount),
      user_id: auth.userId,
      requester_email: requesterEmail,
      request_type: "contract_withdrawal",
      message: input.message || null,
      metadata: {
        source: "contract_withdrawal_page",
        ...withdrawalMetadata(
          {
            target: contract.target,
            purchaseId: contract.id === SUBSCRIPTION_CONTRACT_ID ? null : contract.id,
          },
          { firstName: input.firstName, lastName: input.lastName },
        ),
      },
    })
    .select(NOTIFIABLE_COLUMNS)
    .single();
  if (error) {
    if (!isDuplicateKey(error)) throw error;
    const concurrent = openWithdrawalFor(await readWithdrawals(auth.userId), contract.id);
    if (!concurrent) throw error;
    return { outcome: "already_filed", receipt: receiptOf(concurrent) };
  }
  // Exploitation prévenue, accusé de réception à l'adresse du compte : jamais une cause d'échec du dépôt.
  await notifyPrivacyRequestReceived(data);
  return { outcome: "created", receipt: receiptOf(data) };
}
