import "server-only";
import { z } from "zod";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { parseStored } from "@/lib/api-error-detail";
import { AuthRequiredError, PublicApiError } from "@/lib/api-errors";
import { DETAIL_VIEW, UNLOCKED_VIEW } from "@/lib/sale-views";
import { saleOverStatus } from "@/lib/sale-over-notice";
import { saleClosesAt, saleDateIsStale } from "@/lib/sale-window";
import type {
  SaleUnlockResult,
  SaleUnlockSource,
  SaleUnlockStatus,
  UnlockedSaleSummary,
} from "@/lib/sale-unlocks";
import { SALE_UNLOCK_QUOTA_MESSAGE } from "@/lib/sale-unlock-quota-message";
import { saleTimeZone } from "@/lib/sale-timezone";

/**
 * Le déblocage du compte gratuit côté serveur. Tout passe par les RPC `unlock_sale`,
 * `redeem_sale_unlock_credit` et `get_sale_unlock_status` avec le client de l'utilisateur : la base identifie le compte par
 * `auth.uid()`, applique le quota du compte (`app_private.free_sale_unlock_limit()`) sous verrou et
 * ne lit que ses propres lignes. Aucun appel Stripe sur ce chemin.
 */

const rpcStatusSchema = z.object({
  sale_id: z.string().nullable().optional(),
  unlocked: z.boolean(),
  // Seul `get_sale_unlock_status` porte cette clé ; la réponse de `unlock_sale` ne l'a pas, et une
  // vente qu'on vient de débloquer est par définition débloquable.
  unlockable: z.boolean().optional(),
  analysis_access: z.boolean(),
  limit: z.number().int().nullable(),
  used: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative().nullable(),
  // Absent tant que la migration de l'achat à l'unité n'est pas appliquée.
  credits: z.number().int().nonnegative().optional(),
  // Même tolérance : absente d'une base pas encore migrée, et une valeur inconnue vaut « inconnu ».
  source: z.string().nullable().optional(),
  // La base a envoyé `period_start` et `period_end` tant que le quota était mensuel : un objet zod
  // non strict ignore ces clés, une base pas encore migrée reste donc lisible.
});

const rpcResultSchema = rpcStatusSchema.extend({
  already_unlocked: z.boolean(),
  consumed: z.boolean(),
});

function toStatus(row: z.infer<typeof rpcStatusSchema>): SaleUnlockStatus {
  const source = saleUnlockSource(row.source);
  return {
    saleId: row.sale_id ?? null,
    unlocked: row.unlocked,
    unlockable: row.unlockable ?? true,
    analysisAccess: row.analysis_access,
    limit: row.limit,
    used: row.used,
    remaining: row.remaining,
    credits: row.credits ?? 0,
    // Présente seulement quand la base la donne (vente débloquée, base migrée).
    ...(source ? { source } : {}),
  };
}

const SALE_UNLOCK_SOURCES: readonly string[] = ["free", "purchase", "credit"];

function saleUnlockSource(value: string | null | undefined): SaleUnlockSource | null {
  return value && SALE_UNLOCK_SOURCES.includes(value) ? (value as SaleUnlockSource) : null;
}

/** Lit la réponse JSON de `get_sale_unlock_status`. */
export function parseSaleUnlockStatus(raw: unknown): SaleUnlockStatus {
  return toStatus(parseStored(rpcStatusSchema, raw, "état du déblocage"));
}

/** Lit la réponse JSON de `unlock_sale`. */
export function parseSaleUnlockResult(raw: unknown): SaleUnlockResult {
  const row = parseStored(rpcResultSchema, raw, "déblocage");
  return { ...toStatus(row), alreadyUnlocked: row.already_unlocked, consumed: row.consumed };
}

/** Déblocage du compte déjà utilisé : porte l'état du compte pour que la fiche l'explique. */
export class SaleUnlockQuotaError extends Error {
  readonly status: SaleUnlockStatus;

  constructor(status: SaleUnlockStatus) {
    super(SALE_UNLOCK_QUOTA_MESSAGE);
    this.name = "SaleUnlockQuotaError";
    this.status = status;
  }
}

/** Situation du déblocage du compte et, avec `saleId`, état de déblocage de cette vente. */
export async function getSaleUnlockStatus(
  auth: SupabaseAuthContext,
  saleId: string | null = null,
): Promise<SaleUnlockStatus> {
  const { data, error } = await auth.supabase.rpc(
    "get_sale_unlock_status",
    saleId ? { p_sale_id: saleId } : {},
  );
  if (error) throw error;
  return parseSaleUnlockStatus(data);
}

const unlockedSaleRowSchema = z.object({
  id: z.string(),
  city: z.string().nullable(),
  department: z.string().nullable(),
  property_type: z.string().nullable(),
  starting_price_eur: z.number().nullable(),
  sale_date: z.string().nullable(),
  postponed_new_date: z.string().nullish(),
  // Lue ici pour la clôture et le fuseau : la procédure n'est pas envoyée au navigateur.
  sale_procedure: z.record(z.string(), z.unknown()).nullable(),
  status: z.string().nullable(),
  sale_verification_status: z.string().nullable(),
  sale_venue_type: z.string().nullable(),
});

const UNLOCKED_SALE_COLUMNS =
  "id,city,department,property_type,starting_price_eur,sale_date,postponed_new_date,sale_procedure,status,sale_verification_status,sale_venue_type";
/**
 * Une vente pour le compte gratuit ; la marge couvre les ventes débloquées quand le quota était
 * mensuel (3 par mois, 24 mois de validité : 72 au plus) et un compte Analyse passé.
 */
const UNLOCKED_SALES_LIST_LIMIT = 100;

/**
 * Les ventes que le compte a débloquées et qui sont toujours en ligne, la plus proche d'abord. La
 * vue `v_auction_sales_unlocked` ne liste que les ventes débloquées du compte connecté (limite de
 * 24 mois et vente en ligne comprises) : aucune autre vente n'est lisible par ce chemin.
 */
export async function listUnlockedSales(auth: SupabaseAuthContext): Promise<UnlockedSaleSummary[]> {
  const { data, error } = await auth.supabase
    .from(UNLOCKED_VIEW as typeof DETAIL_VIEW)
    .select(UNLOCKED_SALE_COLUMNS)
    .order("sale_date", { ascending: true, nullsFirst: false })
    .order("id", { ascending: true })
    .limit(UNLOCKED_SALES_LIST_LIMIT);
  if (error) throw error;
  return parseStored(z.array(unlockedSaleRowSchema), data ?? [], "ventes débloquées").map((row) => {
    const stale = saleDateIsStale(row);
    return {
      id: row.id,
      city: row.city,
      department: row.department,
      propertyType: row.property_type,
      startingPriceEur: row.starting_price_eur,
      saleDate: stale ? null : row.sale_date,
      closesAt: stale ? null : saleClosesAt(row),
      timeZone: saleTimeZone(row),
      status: row.status,
      overStatus: saleOverStatus(row),
      verificationStatus: row.sale_verification_status,
      venueType: row.sale_venue_type,
    };
  });
}

/**
 * La vente est-elle débloquée pour ce compte, et toujours en ligne ? Sert aux routes qui
 * raisonnent par offre. Réponse positive uniquement quand la base le confirme.
 */
export async function hasUnlockedSale(auth: SupabaseAuthContext, saleId: string): Promise<boolean> {
  const { data, error } = await auth.supabase.rpc("get_sale_unlock_status", { p_sale_id: saleId });
  if (error) throw error;
  return parseSaleUnlockStatus(data).unlocked;
}

/** Débloque une vente en ligne (idempotent). Quota atteint : `SaleUnlockQuotaError`. */
export async function unlockSale(
  auth: SupabaseAuthContext,
  saleId: string,
): Promise<SaleUnlockResult> {
  const { data, error } = await auth.supabase.rpc("unlock_sale", { p_sale_id: saleId });
  if (error) throw await unlockFailure(auth, saleId, error, "sale_unlock_quota_reached");
  return parseSaleUnlockResult(data);
}

/**
 * Débloque une vente en ligne avec un crédit du compte (un achat à l'unité payé dont la vente a été
 * retirée ou n'était plus débloquable). Même réponse que `unlockSale`, avec les crédits restants ;
 * sans crédit : `SaleUnlockQuotaError`.
 */
export async function redeemSaleUnlockCredit(
  auth: SupabaseAuthContext,
  saleId: string,
): Promise<SaleUnlockResult> {
  const { data, error } = await auth.supabase.rpc("redeem_sale_unlock_credit", {
    p_sale_id: saleId,
  });
  if (error) throw await unlockFailure(auth, saleId, error, "sale_unlock_no_credit");
  return parseSaleUnlockResult(data);
}

/** Erreur d'un déblocage : quota (ou crédit) épuisé, vente introuvable, session absente. */
async function unlockFailure(
  auth: SupabaseAuthContext,
  saleId: string,
  error: { code?: string; details?: string | null },
  quotaDetail: string,
): Promise<unknown> {
  if (error.code === "P0001" && error.details === quotaDetail) {
    return new SaleUnlockQuotaError(await getSaleUnlockStatus(auth, saleId));
  }
  if (error.code === "P0002") {
    return new PublicApiError("Vente introuvable ou plus en ligne.", 404);
  }
  if (error.code === "42501") return new AuthRequiredError("Unauthorized: Connexion requise.");
  return error;
}
