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
  frozenLine,
  OPEN_PRIVACY_REQUEST_STATUSES,
  WITHDRAWAL_MESSAGE_MAX_LENGTH,
  withdrawalDeclarantOf,
  withdrawalMetadata,
  withdrawalPurchaseIdOf,
  withdrawalTargetOf,
  type WithdrawalTarget,
} from "@/lib/privacy-request-types";
import {
  acceptancesWithWaiverAcknowledged,
  listRecentPaidPurchases,
  purchasesWithAccessProvided,
  readAnalysisSubscriptionContract,
} from "@/lib/privacy-requests";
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
 * - Le serveur seul connaît la clé de chaque contrat (`ContractCandidate.key`) : elle n'est pas envoyée à
 *   la page.
 * - Le plafond de cinq demandes ouvertes du formulaire Mes droits ne s'applique pas ici ; la limite de débit
 *   est posée par la route.
 * - Prénom, nom et précisions ne vont dans aucun journal : seules des clés techniques y sont écrites.
 */

/** Contrat proposé sur la page : `id` vaut `subscription` ou l'identifiant de l'achat à l'unité. */
export type WithdrawableContract = {
  id: string;
  target: WithdrawalTarget;
  /**
   * Achat dont une vente a été ouverte et dont la renonciation expresse a été cochée avant le paiement :
   * la page rappelle cette renonciation. Faux pour l'abonnement, et pour un achat sans l'un des deux.
   */
  waiverReminder: boolean;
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
    .max(WITHDRAWAL_MESSAGE_MAX_LENGTH)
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

/**
 * L'abonnement Analyse du compte, s'il en a un chez Stripe (`readAnalysisSubscriptionContract`), avec son
 * prix mensuel : le libellé public du site quand il correspond au prix réellement facturé (sinon aucun
 * prix n'est affiché).
 */
async function readSubscriptionCandidate(userId: string): Promise<{
  stripeSubscriptionId: string;
  target: Extract<WithdrawalTarget, { kind: "subscription" }>;
} | null> {
  const contract = await readAnalysisSubscriptionContract(userId);
  if (!contract) return null;
  const { metadata } = contract;
  const label = resolveAnalysisOfferLabel();
  const amountCents = numberValue(metadata.stripe_price_amount_cents);
  const monthly =
    metadata.stripe_price_interval === ANALYSIS_RECURRING_INTERVAL &&
    metadata.stripe_price_interval_count === ANALYSIS_RECURRING_INTERVAL_COUNT;
  return {
    stripeSubscriptionId: contract.stripeSubscriptionId,
    target: {
      kind: "subscription",
      subscribedAt: contract.subscribedAt,
      priceLabel:
        monthly && amountCents !== null && analysisOfferLabelMatchesPrice(label, amountCents)
          ? label
          : null,
    },
  };
}

/**
 * « Appartement, Marseille 8e · audience du 15 janvier 2027 » : ce qui est connu de la vente, mis en forme
 * de ligne figée (`frozenLine`) pour que la page et l'accusé de réception affichent la même chose.
 */
function saleLineOf(sale: {
  property_type: string | null;
  city: string | null;
  sale_date: string | null;
}): string | null {
  const place = [sale.property_type ? propertyTypeLabel(sale.property_type) : null, sale.city]
    .filter(Boolean)
    .join(", ");
  const hearing = sale.sale_date ? `audience du ${formatDate(sale.sale_date)}` : null;
  return frozenLine([place, hearing].filter(Boolean).join(" · "));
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
  return (OPEN_PRIVACY_REQUEST_STATUSES as readonly string[]).includes(row.status);
}

function openWithdrawalFor(rows: readonly WithdrawalRow[], contractId: string) {
  return rows.find((row) => isOpen(row) && contractIdOf(row) === contractId) ?? null;
}

function conclusionOf(target: WithdrawalTarget): string | null {
  return target.kind === "subscription" ? target.subscribedAt : (target.purchase?.paidAt ?? null);
}

/**
 * Contrat proposé, avec sa clé : ce qui le désigne dans le temps (l'identifiant de l'achat, ou celui de
 * l'abonnement chez Stripe), pour l'identifiant de ses rétractations.
 */
type ContractCandidate = WithdrawableContract & { key: string };

async function readContracts(
  auth: SupabaseAuthContext,
  now: Date,
): Promise<{ contracts: ContractCandidate[]; withdrawals: WithdrawalRow[] }> {
  const [subscription, purchases, withdrawals] = await Promise.all([
    readSubscriptionCandidate(auth.userId),
    listRecentPaidPurchases(auth.userId, now),
    readWithdrawals(auth.userId),
  ]);
  // Un achat déduit du premier mois d'un abonnement n'est plus remboursable seul : c'est l'abonnement
  // qui est proposé.
  const listed = purchases.filter(
    (purchase) => !purchase.deducted && withinWithdrawalDisplay(purchase.paidAt, now),
  );
  const [accessProvided, waivers, saleLines] = await Promise.all([
    purchasesWithAccessProvided(listed.map((purchase) => purchase.id)),
    acceptancesWithWaiverAcknowledged(
      listed.flatMap((purchase) => (purchase.acceptanceId ? [purchase.acceptanceId] : [])),
    ),
    readSaleLines(
      auth,
      listed.flatMap((purchase) => (purchase.saleId ? [purchase.saleId] : [])),
    ),
  ]);
  const candidates: Array<Omit<ContractCandidate, "openWithdrawal">> = [
    ...(subscription && withinWithdrawalDisplay(subscription.target.subscribedAt, now)
      ? [
          {
            id: SUBSCRIPTION_CONTRACT_ID,
            key: `${SUBSCRIPTION_CONTRACT_ID}:${subscription.stripeSubscriptionId}`,
            target: subscription.target,
            waiverReminder: false,
          },
        ]
      : []),
    ...listed.map((purchase) => ({
      id: purchase.id,
      key: purchase.id,
      target: {
        kind: "sale_unlock_purchase" as const,
        purchase: { paidAt: purchase.paidAt, amountCents: purchase.amountCents },
        saleLine: (purchase.saleId && saleLines.get(purchase.saleId)) || null,
      },
      waiverReminder:
        accessProvided.has(purchase.id) &&
        Boolean(purchase.acceptanceId && waivers.has(purchase.acceptanceId)),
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
  return { account, contracts: contracts.map(({ key: _key, ...contract }) => contract) };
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
 * compte, de la clé du contrat (achat, ou abonnement chez Stripe : deux abonnements successifs n'ont
 * jamais le même) et d'un rang, le nombre de rétractations déjà closes pour ce contrat (une nouvelle
 * rétractation reste possible après une clôture, avec un autre identifiant). Forme d'un UUID (version 8).
 */
function withdrawalRequestId(userId: string, contractKey: string, rank: number): string {
  const hash = createHash("sha256")
    .update(`contract-withdrawal:${userId}:${contractKey}:${rank}`)
    .digest("hex");
  const variant = ((Number.parseInt(hash[16], 16) & 0x3) | 0x8).toString(16);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/** Violation de la clé primaire : l'identifiant existe déjà (envoi simultané, ou rang déjà pris). */
function isDuplicateKey(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === "23505";
}

/**
 * Rangs essayés pour l'identifiant d'une nouvelle rétractation. Le rang de départ (rétractations closes
 * encore présentes) peut retomber sur un identifiant déjà pris quand la purge de cinq ans a supprimé une
 * ancienne demande close du même contrat : on essaie alors les rangs suivants, en nombre borné.
 */
const WITHDRAWAL_ID_ATTEMPTS = 3;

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
  const row = {
    user_id: auth.userId,
    requester_email: requesterEmail,
    request_type: "contract_withdrawal" as const,
    message: input.message || null,
    metadata: {
      source: "contract_withdrawal_page",
      ...withdrawalMetadata(
        {
          target: contract.target,
          purchaseId: contract.target.kind === "subscription" ? null : contract.id,
        },
        { firstName: input.firstName, lastName: input.lastName },
      ),
    },
  };
  let duplicate: unknown = null;
  for (let attempt = 0; attempt < WITHDRAWAL_ID_ATTEMPTS; attempt += 1) {
    const { data, error } = await supabaseAdmin
      .from("data_subject_requests")
      .insert({ ...row, id: withdrawalRequestId(auth.userId, contract.key, closedCount + attempt) })
      .select(NOTIFIABLE_COLUMNS)
      .single();
    if (!error) {
      // Exploitation prévenue, accusé à l'adresse du compte : jamais une cause d'échec du dépôt.
      await notifyPrivacyRequestReceived(data);
      return { outcome: "created", receipt: receiptOf(data) };
    }
    if (!isDuplicateKey(error)) throw error;
    // Un envoi simultané a créé cette rétractation : c'est elle qui est renvoyée.
    const concurrent = openWithdrawalFor(await readWithdrawals(auth.userId), contract.id);
    if (concurrent) return { outcome: "already_filed", receipt: receiptOf(concurrent) };
    duplicate = error;
  }
  throw duplicate;
}
