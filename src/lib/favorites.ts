import { z } from "zod";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { recordAccountProductEvent } from "@/lib/account-product-events.server";
import type { Database } from "@/integrations/supabase/types";
import { featureAccess, featureIncluded, type FeatureAccess, type PlanCode } from "@/lib/plans";
import { resolvePlanEntitlements } from "@/lib/entitlements.server";
import { errorCode } from "@/lib/log-error-code";
import type { KeptFavoriteSale } from "@/lib/kept-favorite-sales";
import { listKeptFavoriteSales } from "@/lib/kept-favorite-sales.server";
import type { WithdrawnSale } from "@/lib/withdrawn-sales";
import { readWithdrawnSales } from "@/lib/withdrawn-sales.server";
import { DETAIL_VIEW, SALE_LIST_COLUMNS } from "@/lib/queries";
import { saleRows } from "@/lib/sale-rows";
import { saleWithoutListingSource } from "@/lib/property-report/entitlements";
import {
  normalizeFavoriteDossierStatus,
  toFavoriteDossier,
  type FavoriteDossierContent,
  type FavoriteDossierStatus,
} from "@/lib/favorite-dossier-shared";
import { recordFeatureUsageEvent } from "@/lib/usage";
import type { AuctionSale } from "@/lib/types";
import { ForbiddenError } from "@/lib/api-errors";

type FavoriteRow = Database["public"]["Tables"]["user_favorites"]["Row"];

export const favoriteSaleInputSchema = z.object({
  saleId: z.string().guid(),
});

export type FavoriteSaleInput = z.input<typeof favoriteSaleInputSchema>;
export type FavoriteSalePayload = z.output<typeof favoriteSaleInputSchema>;

export type FavoriteSale = {
  id: string;
  saleId: string;
  favoritedAt: string;
  sale: AuctionSale;
  /** « Mon dossier » (point 68) : statut personnel et enchère plafond enregistrés, absents si vides. */
  personalStatus: FavoriteDossierStatus | null;
  bidCeilingEur: number | null;
  bidCeilingSavedAt: string | null;
};

type FavoriteDepartmentSummary = {
  department: string;
  count: number;
  totalStartingPriceEur: number;
};

export type FavoriteSalesSummary = {
  total: number;
  upcomingAudiences: number;
  nextAudienceAt: string | null;
  totalStartingPriceEur: number;
  averageStartingPriceEur: number | null;
  averageInvestmentScore: number | null;
  departments: FavoriteDepartmentSummary[];
};

type FavoritePlanAccess = {
  code: PlanCode;
  label: string;
  feature: FeatureAccess;
  limit: number | null;
};

export type FavoriteSalesResponse = {
  favorites: FavoriteSale[];
  /** Sorties du catalogue à leur date, encore gardées en base : elles n'occupent aucune place. */
  keptSales: KeptFavoriteSale[];
  /** Les autres favoris que le catalogue ne publie plus. */
  unavailableSaleIds: string[];
  /** Parmi elles, celles dont on peut dire le nom et ce qui s'est passé (`readWithdrawnSales`). */
  withdrawnSales: WithdrawnSale[];
  summary: FavoriteSalesSummary;
  plan: FavoritePlanAccess;
};

export type FavoriteSaleMutationResponse = {
  favorite: FavoriteSale | null;
  created: boolean;
  plan: FavoritePlanAccess;
};

/** Ce que portait la ligne supprimée : de quoi rétablir « Mon dossier » si la personne annule. */
export type RemovedFavoriteDossier = FavoriteDossierContent;

export type FavoriteSaleDeleteResponse = {
  ok: true;
  removed: boolean;
  /** « Mon dossier » de la ligne supprimée ; `null` quand il n'y avait rien à supprimer. */
  dossier: RemovedFavoriteDossier | null;
  plan: FavoritePlanAccess;
};

export async function listFavoriteSales({
  auth,
}: {
  auth: SupabaseAuthContext;
}): Promise<FavoriteSalesResponse> {
  const plan = await assertSaleFavoritesAvailable(auth);
  const favoriteRows = await loadFavoriteRows(auth);
  const sales = await loadSalesByIds(
    auth,
    favoriteRows.map((favorite) => favorite.sale_id),
    plan.plan,
  );
  const favorites = joinFavoriteRowsToSales(favoriteRows, sales);
  const unpublished = favoriteRows.filter(
    (row) => !favorites.some((favorite) => favorite.saleId === row.sale_id),
  );
  const keptSales = await listKeptFavoriteSales(auth.userId, unpublished);

  const unavailableSaleIds = unpublished
    .map((row) => row.sale_id)
    .filter((saleId) => !keptSales.some((kept) => kept.saleId === saleId));

  return {
    favorites,
    keptSales,
    unavailableSaleIds,
    withdrawnSales: await listWithdrawnSales(unavailableSaleIds),
    summary: buildFavoriteSalesSummary(favorites),
    plan: favoritePlanAccess(plan),
  };
}

/** Une lecture en échec ne ferme pas la page : ces ventes y restent sans nom, comme les autres. */
async function listWithdrawnSales(saleIds: string[]): Promise<WithdrawnSale[]> {
  try {
    return [...(await readWithdrawnSales(saleIds)).values()];
  } catch (error) {
    console.warn("[favoris] Ventes retirées illisibles:", errorCode(error));
    return [];
  }
}

export async function addFavoriteSale({
  auth,
  input,
}: {
  auth: SupabaseAuthContext;
  input: FavoriteSalePayload;
}): Promise<FavoriteSaleMutationResponse> {
  const plan = await assertSaleFavoritesAvailable(auth);
  let inserted: Awaited<ReturnType<typeof insertFavoriteRow>>;
  try {
    inserted = await insertFavoriteRow(auth, input.saleId);
  } catch (error) {
    // Mesure par compte : le quota de favoris gratuits est atteint (déclencheur de la base).
    if (isFavoriteQuotaError(error)) {
      await recordAccountProductEvent(auth.userId, { type: "quota_reached", quota: "favorites" });
    }
    throw error;
  }
  const { row, created } = inserted;
  const sales = await loadSalesByIds(auth, [row.sale_id], plan.plan);
  const [favorite] = joinFavoriteRowsToSales([row], sales);

  if (created) {
    recordFeatureUsageEvent({
      auth,
      eventKey: "sales.favorite_added",
      subjectType: "sale",
      subjectId: input.saleId,
      metadata: {
        source: "favorites_api",
      },
    });
  }

  return {
    favorite: favorite ?? null,
    created,
    plan: favoritePlanAccess(plan),
  };
}

export async function removeFavoriteSale({
  auth,
  input,
}: {
  auth: SupabaseAuthContext;
  input: FavoriteSalePayload;
}): Promise<FavoriteSaleDeleteResponse> {
  const plan = await assertSaleFavoritesAvailable(auth);
  const { data, error } = await auth.supabase
    .from("user_favorites")
    .delete()
    .eq("user_id", auth.userId)
    .eq("sale_id", input.saleId)
    .select("*")
    .maybeSingle();

  if (error) throw error;

  if (data) {
    recordFeatureUsageEvent({
      auth,
      eventKey: "sales.favorite_removed",
      subjectType: "sale",
      subjectId: input.saleId,
      metadata: {
        source: "favorites_api",
      },
    });
  }

  return {
    ok: true,
    removed: Boolean(data),
    // La suppression emporte « Mon dossier » : on le renvoie pour que « Annuler » puisse le rétablir
    // (route `favorites/dossier`) au lieu de recréer une ligne vide.
    dossier: data ? removedFavoriteDossier(data) : null,
    plan: favoritePlanAccess(plan),
  };
}

function removedFavoriteDossier(row: FavoriteRow): RemovedFavoriteDossier {
  const { personalStatus, bidCeilingEur, userSurfaceM2, preparationSteps, visitChecks } =
    toFavoriteDossier(row);
  return { personalStatus, bidCeilingEur, userSurfaceM2, preparationSteps, visitChecks };
}

export function joinFavoriteRowsToSales(
  favoriteRows: Array<
    Pick<FavoriteRow, "id" | "sale_id" | "created_at"> &
      Partial<Pick<FavoriteRow, "personal_status" | "bid_ceiling_eur" | "bid_ceiling_saved_at">>
  >,
  sales: AuctionSale[],
): FavoriteSale[] {
  const salesById = new Map(sales.map((sale) => [sale.id, sale]));
  return favoriteRows.flatMap((favorite) => {
    const sale = salesById.get(favorite.sale_id);
    if (!sale) return [];
    return [
      {
        id: favorite.id,
        saleId: favorite.sale_id,
        favoritedAt: favorite.created_at,
        sale,
        personalStatus: normalizeFavoriteDossierStatus(favorite.personal_status),
        bidCeilingEur:
          typeof favorite.bid_ceiling_eur === "number" ? favorite.bid_ceiling_eur : null,
        bidCeilingSavedAt: favorite.bid_ceiling_saved_at ?? null,
      },
    ];
  });
}

export function buildFavoriteSalesSummary(
  favorites: FavoriteSale[],
  now = new Date(),
): FavoriteSalesSummary {
  const prices = favorites
    .map((favorite) => favorite.sale.starting_price_eur)
    .filter((price): price is number => typeof price === "number" && Number.isFinite(price));
  const scores = favorites
    .map((favorite) => favorite.sale.investment_score)
    .filter((score): score is number => typeof score === "number" && Number.isFinite(score));
  const upcomingDates = favorites
    .map((favorite) => favorite.sale.sale_date)
    .filter((date): date is string => typeof date === "string" && Date.parse(date) >= now.getTime())
    .sort((a, b) => Date.parse(a) - Date.parse(b));

  return {
    total: favorites.length,
    upcomingAudiences: upcomingDates.length,
    nextAudienceAt: upcomingDates[0] ?? null,
    totalStartingPriceEur: sum(prices),
    averageStartingPriceEur: average(prices),
    averageInvestmentScore: average(scores),
    departments: buildDepartmentSummary(favorites),
  };
}

export async function assertSaleFavoritesAvailable(auth: SupabaseAuthContext) {
  const plan = await resolvePlanEntitlements(auth);
  if (!featureIncluded(plan.plan, "sales.favorites")) {
    throw new ForbiddenError("Favoris réservés à l’offre Analyse.");
  }
  return plan;
}

async function loadFavoriteRows(auth: SupabaseAuthContext): Promise<FavoriteRow[]> {
  const { data, error } = await auth.supabase
    .from("user_favorites")
    .select("*")
    .eq("user_id", auth.userId)
    .order("created_at", { ascending: false });

  if (error) throw error;
  return data ?? [];
}

async function loadSalesByIds(
  auth: SupabaseAuthContext,
  saleIds: string[],
  plan: PlanCode,
): Promise<AuctionSale[]> {
  const ids = [...new Set(saleIds)].filter(Boolean);
  if (!ids.length) return [];

  const analysis = plan === "analyse";
  const { data, error } = await auth.supabase
    .from(analysis ? DETAIL_VIEW : ("v_auction_sales_discovery" as typeof DETAIL_VIEW))
    .select(SALE_LIST_COLUMNS)
    .in("id", ids);
  if (error) throw error;
  // The discovery view already removes the listing source (20261123100000): removed again here,
  // whatever the state of the database. The rows come from the discovery view even for a sale the
  // account unlocked: the strict projection (no document url), never more than that view.
  return analysis
    ? saleRows(data)
    : saleRows(data).map((sale) => saleWithoutListingSource(sale, { documentUrls: false }));
}

async function insertFavoriteRow(
  auth: SupabaseAuthContext,
  saleId: string,
): Promise<{ row: FavoriteRow; created: boolean }> {
  const { data, error } = await auth.supabase
    .from("user_favorites")
    .insert({
      user_id: auth.userId,
      sale_id: saleId,
    })
    .select("*")
    .maybeSingle();

  if (!error && data) {
    return { row: data, created: true };
  }

  if (error && !isDuplicateFavoriteError(error)) throw error;

  const existing = await loadFavoriteRow(auth, saleId);
  if (!existing) {
    throw error ?? new Error("Favorite row missing after insert.");
  }

  return { row: existing, created: false };
}

async function loadFavoriteRow(
  auth: SupabaseAuthContext,
  saleId: string,
): Promise<FavoriteRow | null> {
  const { data, error } = await auth.supabase
    .from("user_favorites")
    .select("*")
    .eq("user_id", auth.userId)
    .eq("sale_id", saleId)
    .maybeSingle();

  if (error) throw error;
  return data ?? null;
}

function favoritePlanAccess(plan: {
  plan: PlanCode;
  label: string;
  limits: { favoriteSales: number | null };
}): FavoritePlanAccess {
  return {
    code: plan.plan,
    label: plan.label,
    feature: featureAccess(plan.plan, "sales.favorites"),
    limit: plan.limits.favoriteSales,
  };
}

function buildDepartmentSummary(favorites: FavoriteSale[]): FavoriteDepartmentSummary[] {
  const departments = new Map<string, FavoriteDepartmentSummary>();
  for (const favorite of favorites) {
    const department = favorite.sale.department?.trim() || "Non renseigné";
    const current =
      departments.get(department) ??
      ({
        department,
        count: 0,
        totalStartingPriceEur: 0,
      } satisfies FavoriteDepartmentSummary);
    current.count += 1;
    current.totalStartingPriceEur += favorite.sale.starting_price_eur ?? 0;
    departments.set(department, current);
  }

  return [...departments.values()].sort(
    (a, b) => b.count - a.count || a.department.localeCompare(b.department),
  );
}

function average(values: number[]): number | null {
  if (!values.length) return null;
  return Math.round((sum(values) / values.length) * 10) / 10;
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/** Erreur du déclencheur `enforce_favorite_quota` : « Quota de N favoris gratuits atteint… ». */
export function isFavoriteQuotaError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === "P0001" && typeof message === "string" && /^Quota de \d+ favoris/.test(message);
}

function isDuplicateFavoriteError(error: { code?: string; message?: string }): boolean {
  return error.code === "23505" || /duplicate|unique/i.test(error.message ?? "");
}
