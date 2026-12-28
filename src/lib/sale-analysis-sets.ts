import "server-only";
import { createShareToken, hashShareToken, normalizeShareToken } from "@/lib/share-token";
import { z } from "zod";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Database } from "@/integrations/supabase/types";
import { featureIncluded } from "@/lib/plans";
import { resolvePlanEntitlements } from "@/lib/entitlements.server";
import { cleanSaleTitle } from "@/lib/sale-title";
import {
  getPublicationVisibleSaleIds,
  isWithdrawnStatus,
  publicationVisibleRows,
} from "@/lib/sale-publication-guard";
import { readAnswerableSaleIds, readWithdrawnSalesOrNone } from "@/lib/withdrawn-sales.server";
import {
  buildSaleComparisonSnapshot,
  readSaleComparisonSnapshot,
  toComparedSale,
  type ComparedSale,
} from "@/lib/search/sale-comparison";
import { PARTIAL_RIGHTS_KINDS_SELECT, partialRightKinds } from "@/lib/partial-rights";
import { saleForSearchReview } from "@/lib/search/reviewed-sale";
import { aiReviewProjectionsBySaleId } from "@/lib/ai-review-guard";
import { readAiReviewProjections } from "@/lib/ai-review-projections.server";
import type { AuctionSale } from "@/lib/types";
import { asRecord, asRecordOrNull } from "@/lib/guards";
import { summaryDueDate } from "@/lib/format";
import { ForbiddenError, NotFoundError } from "@/lib/api-errors";
import { asJson } from "@/lib/supabase-json";
import { WITHDRAWN_FROM_CATALOGUE_LABEL } from "@/lib/catalogue-withdrawn-label";
import { OPEN_SALE_STATUSES } from "@/lib/listing-evidence";
import { readPostponedNewDates } from "@/lib/postponed-sale.server";
import { saleOverStatus } from "@/lib/sale-over-notice";
import { saleClosesAt, type SaleDueDate } from "@/lib/sale-window";
import { saleTimeZone } from "@/lib/sale-timezone";

type AnalysisSetRow = Database["public"]["Tables"]["user_sale_analysis_sets"]["Row"];
type AnalysisSetInsert = Database["public"]["Tables"]["user_sale_analysis_sets"]["Insert"];
type AnalysisSetUpdate = Database["public"]["Tables"]["user_sale_analysis_sets"]["Update"];
type AnalysisItemRow = Database["public"]["Tables"]["user_sale_analysis_items"]["Row"];
type AnalysisSetMetadata = Pick<
  SaleAnalysisSetPayload,
  "name" | "analysisKind" | "notes" | "assumptions" | "summarySnapshot" | "isArchived"
> & {
  id: string;
  is_archived: boolean;
};

const SALE_ANALYSIS_KINDS = ["comparison", "watchlist", "portfolio"] as const;
const SALE_ANALYSIS_DECISION_STATUSES = [
  "watching",
  "shortlisted",
  "bid_ready",
  "rejected",
  "won",
  "lost",
] as const;

export const saleAnalysisItemInputSchema = z.object({
  saleId: z.string().guid(),
  decisionStatus: z.enum(SALE_ANALYSIS_DECISION_STATUSES).default("watching"),
  userMaxBidEur: z.number().finite().min(0).nullable().optional(),
  targetYieldPct: z.number().finite().min(0).max(100).nullable().optional(),
  expectedMarginPct: z.number().finite().min(-100).max(500).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

export const saleAnalysisSetInputSchema = z.object({
  name: z.string().trim().min(2).max(140),
  analysisKind: z.enum(SALE_ANALYSIS_KINDS).default("comparison"),
  notes: z.string().trim().max(3000).nullable().optional(),
  assumptions: z.record(z.string(), z.unknown()).default({}),
  summarySnapshot: z.record(z.string(), z.unknown()).default({}),
  isArchived: z.boolean().default(false),
  items: z.array(saleAnalysisItemInputSchema).min(1).max(12),
});

// Zod 4 applique les valeurs par défaut même sous `.partial()` : la mise à jour redéclare sans
// défaut les champs qui en ont un, pour qu'un champ omis reste inchangé en base.
export const saleAnalysisSetUpdateSchema = saleAnalysisSetInputSchema.partial().extend({
  analysisKind: saleAnalysisSetInputSchema.shape.analysisKind.unwrap().optional(),
  assumptions: saleAnalysisSetInputSchema.shape.assumptions.unwrap().optional(),
  summarySnapshot: saleAnalysisSetInputSchema.shape.summarySnapshot.unwrap().optional(),
  isArchived: saleAnalysisSetInputSchema.shape.isArchived.unwrap().optional(),
  items: z.array(saleAnalysisItemInputSchema).min(1).max(12).optional(),
});
export type SaleAnalysisSetInput = z.input<typeof saleAnalysisSetInputSchema>;
export type SaleAnalysisSetPayload = z.output<typeof saleAnalysisSetInputSchema>;
export type SaleAnalysisSetUpdatePayload = z.output<typeof saleAnalysisSetUpdateSchema>;

type SaleAnalysisSaleSummary = {
  id: string;
  title: string | null;
  city: string | null;
  department: string | null;
  startingPriceEur: number | null;
  saleDate: string | null;
  /** Clôture d'une vente ouverte aux offres sur plusieurs jours (`saleClosesAt`), sinon `null`. */
  closesAt?: string | null;
  /** Fuseau du lieu (`saleTimeZone`) ; absent à l'heure de Paris. */
  timeZone?: string;
  /** Annulée ou retirée : sa fiche n'est plus publiée. */
  withdrawn: boolean;
  /** État du jour quand la date ne vaut plus (`saleOverStatus`), ou annonce sortie du catalogue. */
  status: string | null;
  investmentScore: number | null;
};

export type SaleAnalysisItem = Omit<AnalysisItemRow, "decision_status" | "sale_id"> & {
  sale_id: string;
  decision_status: (typeof SALE_ANALYSIS_DECISION_STATUSES)[number];
  sale: SaleAnalysisSaleSummary | null;
};

export type SaleAnalysisSummary = {
  itemCount: number;
  /** Somme des mises à prix connues, hors ventes annulées ou retirées ; `null` si aucune n'est communiquée. Partielle si `pricedItemCount < itemCount`. */
  totalStartingPriceEur: number | null;
  /** Nombre de biens comptés dans cette somme. */
  pricedItemCount: number;
  totalUserMaxBidEur: number | null;
  /** Nombre de biens dont le compte a saisi un plafond. */
  userMaxBidCount: number;
  averageInvestmentScore: number | null;
  /** Nombre de biens dont le score est connu. */
  scoredItemCount: number;
  /** La plus proche échéance parmi les ventes dont la date vaut encore : une date de vente ou une clôture, avec le fuseau de sa vente. */
  earliestDue: SaleDueDate | null;
  cities: string[];
};

export type SaleAnalysisSet = Omit<
  AnalysisSetRow,
  | "analysis_kind"
  | "assumptions"
  | "summary_snapshot"
  | "share_token_hash"
  | "shared_snapshot"
  | "shared_at"
  | "share_expires_at"
> & {
  analysis_kind: (typeof SALE_ANALYSIS_KINDS)[number];
  assumptions: Record<string, unknown>;
  summary_snapshot: Record<string, unknown>;
  items: SaleAnalysisItem[];
  summary: SaleAnalysisSummary;
  sharing: {
    enabled: boolean;
    sharedAt: string | null;
    expiresAt: string | null;
  };
};

export type SaleAnalysisSetListResponse = {
  sets: SaleAnalysisSet[];
  limit: number | null;
  itemLimit: number | null;
};

export type SaleAnalysisSetResponse = {
  set: SaleAnalysisSet;
  limit: number | null;
  itemLimit: number | null;
};

export type SaleComparisonShareResponse = {
  enabled: boolean;
  url: string | null;
  expiresAt: string | null;
};

export type PublicSharedSaleComparison = {
  name: string;
  items: ComparedSale[];
  /** Ventes de l'instantané retirées du catalogue depuis le partage (absentes de `items`). */
  withdrawnCount: number;
  sharedAt: string;
  expiresAt: string;
  updatedAt: string;
};

export async function listSaleAnalysisSets({
  auth,
  includeArchived = false,
}: {
  auth: SupabaseAuthContext;
  includeArchived?: boolean;
}): Promise<SaleAnalysisSetListResponse> {
  const plan = await resolvePlanEntitlements(auth);
  let query = auth.supabase
    .from("user_sale_analysis_sets")
    .select("*")
    .eq("user_id", auth.userId)
    .order("updated_at", { ascending: false });

  if (!includeArchived) query = query.eq("is_archived", false);

  const { data: sets, error } = await query;
  if (error) throw error;

  return {
    sets: await hydrateAnalysisSets({
      auth,
      sets: sets ?? [],
      includeAnalysis: plan.hasAnalysisAccess,
    }),
    limit: plan.limits.saleAnalysisSets,
    itemLimit: plan.limits.saleAnalysisItems,
  };
}

export async function createSaleAnalysisSet({
  auth,
  input,
}: {
  auth: SupabaseAuthContext;
  input: SaleAnalysisSetPayload;
}): Promise<SaleAnalysisSetResponse> {
  const plan = await assertSaleAnalysisAvailable(auth, input.analysisKind);
  const preparedInput = await prepareAnalysisSetInput(input);
  assertItemLimit(preparedInput.items.length, plan.limits.saleAnalysisItems);

  const existing = await maybeAnalysisSetByName(auth, preparedInput.name);
  if (existing) {
    return updateSaleAnalysisSet({ auth, setId: existing.id, input: preparedInput });
  }

  await assertSetLimit(auth, plan.limits.saleAnalysisSets);

  const { data, error } = await auth.supabase
    .rpc("save_sale_analysis_set", {
      p_metadata: asJson(analysisSetPayloadToDb(preparedInput)),
      p_items: asJson(preparedInput.items),
    })
    .single();

  if (error) throw error;

  const [set] = await hydrateAnalysisSets({
    auth,
    sets: [data],
    includeAnalysis: plan.hasAnalysisAccess,
  });

  return {
    set,
    limit: plan.limits.saleAnalysisSets,
    itemLimit: plan.limits.saleAnalysisItems,
  };
}

export async function updateSaleAnalysisSet({
  auth,
  setId,
  input,
}: {
  auth: SupabaseAuthContext;
  setId: string;
  input: SaleAnalysisSetUpdatePayload;
}): Promise<SaleAnalysisSetResponse> {
  const plan = await assertSaleAnalysisAvailable(auth);
  const existing = await requireAnalysisSet(auth, setId);
  const requestedKind = input.analysisKind ?? existing.analysisKind;
  assertAnalysisKindAvailable(plan.plan, requestedKind);
  const preparedInput = await prepareAnalysisSetUpdate(input, requestedKind);
  const next = mergeAnalysisSetMetadata(existing, preparedInput);

  if (next.isArchived === false) {
    await assertSetLimit(auth, plan.limits.saleAnalysisSets, existing.id);
  }
  if (preparedInput.items) {
    assertItemLimit(preparedInput.items.length, plan.limits.saleAnalysisItems);
  }

  const { data, error } = await auth.supabase
    .rpc("save_sale_analysis_set", {
      p_set_id: setId,
      p_metadata: asJson(analysisSetMetadataToDb(next)),
      p_items: asJson(preparedInput.items ?? null),
    })
    .single();

  if (error) throw error;

  const [set] = await hydrateAnalysisSets({
    auth,
    sets: [data],
    includeAnalysis: plan.hasAnalysisAccess,
  });

  return {
    set,
    limit: plan.limits.saleAnalysisSets,
    itemLimit: plan.limits.saleAnalysisItems,
  };
}

export async function deleteSaleAnalysisSet({
  auth,
  setId,
}: {
  auth: SupabaseAuthContext;
  setId: string;
}): Promise<{ ok: true }> {
  await requireAnalysisSet(auth, setId);

  const { error } = await auth.supabase
    .from("user_sale_analysis_sets")
    .delete()
    .eq("id", setId)
    .eq("user_id", auth.userId);
  if (error) throw error;

  return { ok: true };
}

export async function enableSaleComparisonShare({
  auth,
  setId,
  origin,
}: {
  auth: SupabaseAuthContext;
  setId: string;
  origin: string;
}): Promise<SaleComparisonShareResponse> {
  await assertSaleAnalysisAvailable(auth, "comparison");
  const set = await requireAnalysisSet(auth, setId);
  if (set.analysisKind !== "comparison") {
    throw new Error("Seules les comparaisons peuvent être partagées.");
  }
  const { data: ownedItems, error: itemsError } = await auth.supabase
    .from("user_sale_analysis_items")
    .select("sale_id")
    .eq("analysis_set_id", setId)
    .eq("user_id", auth.userId)
    .order("item_order");
  if (itemsError) throw itemsError;
  if (!ownedItems?.length) {
    throw new Error("Cette comparaison ne contient aucun bien partageable.");
  }
  const sharedSnapshot = await buildCanonicalComparisonSnapshot(
    ownedItems.map((item) => ({ saleId: item.sale_id, decisionStatus: "watching" })),
  );

  const token = createShareToken();
  const sharedAt = new Date();
  const expiresAt = new Date(sharedAt.getTime() + 30 * 24 * 60 * 60 * 1_000).toISOString();
  const { error } = await supabaseAdmin
    .from("user_sale_analysis_sets")
    .update({
      share_token_hash: hashShareToken(token),
      shared_snapshot: asJson(sharedSnapshot),
      shared_at: sharedAt.toISOString(),
      share_expires_at: expiresAt,
      updated_at: sharedAt.toISOString(),
    })
    .eq("id", setId)
    .eq("user_id", auth.userId);
  if (error) throw error;

  return {
    enabled: true,
    url: new URL(`/comparaisons/${token}`, origin).toString(),
    expiresAt,
  };
}

export async function disableSaleComparisonShare({
  auth,
  setId,
}: {
  auth: SupabaseAuthContext;
  setId: string;
}): Promise<SaleComparisonShareResponse> {
  await assertSaleAnalysisAvailable(auth, "comparison");
  await requireAnalysisSet(auth, setId);
  const { error } = await supabaseAdmin
    .from("user_sale_analysis_sets")
    .update({
      share_token_hash: null,
      shared_snapshot: null,
      shared_at: null,
      share_expires_at: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", setId)
    .eq("user_id", auth.userId);
  if (error) throw error;

  return { enabled: false, url: null, expiresAt: null };
}

export async function getSharedSaleComparison(token: string): Promise<PublicSharedSaleComparison> {
  const normalizedToken = normalizeShareToken(token);
  if (!normalizedToken) throw new Error("Lien de comparaison invalide.");

  const { data, error } = await supabaseAdmin
    .from("user_sale_analysis_sets")
    .select("name,analysis_kind,shared_snapshot,shared_at,share_expires_at,updated_at")
    .eq("share_token_hash", hashShareToken(normalizedToken))
    .eq("analysis_kind", "comparison")
    .maybeSingle();
  if (error) throw error;

  const expiresAt = data?.share_expires_at;
  const sharedAt = data?.shared_at;
  const items = readSaleComparisonSnapshot(data?.shared_snapshot);
  if (
    !data ||
    !expiresAt ||
    !sharedAt ||
    new Date(expiresAt).getTime() <= Date.now() ||
    !items.length
  ) {
    throw new NotFoundError("Comparaison partagée introuvable ou expirée.");
  }

  // Une vente retirée du catalogue ne fait plus échouer tout le lien : elle quitte la comparaison, qui
  // le dit (`withdrawnCount`). Le lien n'échoue que s'il ne reste aucune vente à montrer.
  const visibleSaleIds = await readAnswerableSaleIds(items.map((item) => item.id));
  const visibleItems = items.filter((item) => visibleSaleIds.has(item.id));
  if (!visibleItems.length) {
    throw new NotFoundError("Comparaison partagée introuvable ou expirée.");
  }

  return {
    name: data.name,
    items: visibleItems,
    withdrawnCount: items.length - visibleItems.length,
    sharedAt,
    expiresAt,
    updatedAt: data.updated_at,
  };
}

export function buildSaleAnalysisSummary(items: SaleAnalysisItem[]): SaleAnalysisSummary {
  const saleItems = items.filter((item) => item.sale);
  const startingPrices = saleItems
    .filter(({ sale }) => !sale?.withdrawn)
    .map((item) => item.sale?.startingPriceEur)
    .filter((value): value is number => value != null && Number.isFinite(value) && value > 0);
  const userMaxBids = items
    .map((item) => item.user_max_bid_eur)
    .filter((value): value is number => value != null && Number.isFinite(value));
  const scores = saleItems
    .map((item) => item.sale?.investmentScore)
    .filter((value): value is number => value != null && Number.isFinite(value));
  const dues = saleItems
    .flatMap(({ sale }) => (sale && !sale.status ? [summaryDueDate(sale)] : []))
    .filter(({ date }) => date)
    .sort((a, b) => Date.parse(a.date ?? "") - Date.parse(b.date ?? ""));
  const cities = Array.from(
    new Set(
      saleItems.map((item) => item.sale?.city).filter((value): value is string => Boolean(value)),
    ),
  ).slice(0, 8);

  return {
    itemCount: items.length,
    totalStartingPriceEur: sumOrNull(startingPrices),
    pricedItemCount: startingPrices.length,
    totalUserMaxBidEur: sumOrNull(userMaxBids),
    userMaxBidCount: userMaxBids.length,
    averageInvestmentScore: averageOrNull(scores),
    scoredItemCount: scores.length,
    earliestDue: dues[0] ?? null,
    cities,
  };
}

async function hydrateAnalysisSets({
  auth,
  sets,
  includeAnalysis,
}: {
  auth: SupabaseAuthContext;
  sets: AnalysisSetRow[];
  includeAnalysis: boolean;
}): Promise<SaleAnalysisSet[]> {
  if (!sets.length) return [];

  const setIds = sets.map((set) => set.id);
  const { data: items, error } = await auth.supabase
    .from("user_sale_analysis_items")
    .select("*")
    .eq("user_id", auth.userId)
    .in("analysis_set_id", setIds)
    .order("item_order", { ascending: true });
  if (error) throw error;

  const saleIds = Array.from(new Set((items ?? []).map((item) => item.sale_id)));
  const salesById = await fetchSaleSummaries(auth, saleIds, includeAnalysis);
  const itemsBySet = groupItemsBySet(items ?? [], salesById);

  return sets.map((set) => normalizeAnalysisSet(set, itemsBySet.get(set.id) ?? []));
}

function normalizeAnalysisSet(set: AnalysisSetRow, items: SaleAnalysisItem[]): SaleAnalysisSet {
  const {
    share_token_hash: _shareTokenHash,
    shared_snapshot: _sharedSnapshot,
    shared_at,
    share_expires_at,
    ...safeSet
  } = set;
  const shareExpiry = share_expires_at ? new Date(share_expires_at).getTime() : Number.NaN;
  return {
    ...safeSet,
    analysis_kind: normalizeAnalysisKind(set.analysis_kind),
    assumptions: asRecord(set.assumptions),
    summary_snapshot: asRecord(set.summary_snapshot),
    items,
    summary: buildSaleAnalysisSummary(items),
    sharing: {
      enabled: Boolean(shared_at && Number.isFinite(shareExpiry) && shareExpiry > Date.now()),
      sharedAt: shared_at,
      expiresAt: share_expires_at,
    },
  };
}

function groupItemsBySet(
  items: AnalysisItemRow[],
  salesById: Map<string, SaleAnalysisSaleSummary>,
): Map<string, SaleAnalysisItem[]> {
  const grouped = new Map<string, SaleAnalysisItem[]>();

  items.forEach((item) => {
    const normalized: SaleAnalysisItem = {
      ...item,
      decision_status: normalizeDecisionStatus(item.decision_status),
      sale: salesById.get(item.sale_id) ?? null,
    };
    grouped.set(item.analysis_set_id, [...(grouped.get(item.analysis_set_id) ?? []), normalized]);
  });

  return grouped;
}

async function fetchSaleSummaries(
  auth: SupabaseAuthContext,
  saleIds: string[],
  includeAnalysis: boolean,
): Promise<Map<string, SaleAnalysisSaleSummary>> {
  if (!saleIds.length) return new Map();

  if (!includeAnalysis) {
    const { data, error } = await supabaseAdmin
      .from("auction_sales")
      .select(
        "id,city,department,starting_price_eur,sale_date,sale_procedure,sale_venue_type,status,raw_payload",
      )
      .in("id", saleIds);
    if (error) throw error;

    const visible = publicationVisibleRows(data ?? []);
    const withdrawnIds = visible.flatMap(({ id, status }) =>
      isWithdrawnStatus(status) ? [id] : [],
    );
    const named = await readWithdrawnSalesOrNone(withdrawnIds);
    const answerable = visible.filter(({ id }) => !withdrawnIds.includes(id) || named.has(id));
    const newDates = await readPostponedNewDates(
      answerable.filter(({ status }) => status === "postponed").map(({ id }) => id),
    );

    return new Map(
      answerable.map((sale) => {
        const withdrawn = named.has(sale.id);
        return [
          sale.id,
          {
            id: sale.id,
            title: null,
            city: sale.city,
            department: sale.department,
            startingPriceEur: sale.starting_price_eur,
            saleDate: sale.sale_date,
            ...deadlineOf(sale),
            withdrawn,
            status: withdrawn
              ? WITHDRAWN_FROM_CATALOGUE_LABEL
              : currentStatus({ ...sale, postponed_new_date: newDates.get(sale.id) ?? null }),
            investmentScore: null,
          },
        ];
      }),
    );
  }

  const { data, error } = await auth.supabase
    .from("v_auction_sales_app")
    .select(
      "id,title,city,department,starting_price_eur,sale_date,sale_procedure,sale_venue_type,status,postponed_new_date,investment_score",
    )
    .in("id", saleIds);

  if (error) throw error;

  const rows = (data ?? []).filter(
    (sale): sale is typeof sale & { id: string } => typeof sale.id === "string",
  );
  const visibleSaleIds = await getPublicationVisibleSaleIds(rows.map((sale) => sale.id));

  return new Map(
    rows
      .filter((sale) => visibleSaleIds.has(sale.id))
      .map((sale) => [
        sale.id,
        {
          id: sale.id,
          title: cleanSaleTitle(sale.title),
          city: sale.city,
          department: sale.department,
          startingPriceEur: sale.starting_price_eur,
          saleDate: sale.sale_date,
          ...deadlineOf(sale),
          withdrawn: false,
          status: currentStatus(sale),
          investmentScore: sale.investment_score,
        },
      ]),
  );
}

async function assertSaleAnalysisAvailable(
  auth: SupabaseAuthContext,
  analysisKind?: (typeof SALE_ANALYSIS_KINDS)[number],
) {
  const plan = await resolvePlanEntitlements(auth);
  if (!featureIncluded(plan.plan, "sales.multiPropertyAnalysis")) {
    throw new ForbiddenError("Analyse multi-biens réservée à l’offre Analyse.");
  }
  if (analysisKind) assertAnalysisKindAvailable(plan.plan, analysisKind);
  return plan;
}

function assertAnalysisKindAvailable(
  plan: "decouverte" | "analyse",
  analysisKind: (typeof SALE_ANALYSIS_KINDS)[number],
) {
  if (plan === "decouverte" && analysisKind !== "comparison") {
    throw new ForbiddenError(
      "Les listes de suivi et portefeuilles sont réservés à l’offre Analyse.",
    );
  }
}

async function assertSetLimit(
  auth: SupabaseAuthContext,
  limit: number | null,
  currentSetId?: string,
) {
  if (limit == null) return;

  let query = auth.supabase
    .from("user_sale_analysis_sets")
    .select("id", { count: "exact", head: true })
    .eq("user_id", auth.userId)
    .eq("is_archived", false);
  if (currentSetId) query = query.neq("id", currentSetId);

  const { count, error } = await query;
  if (error) throw error;
  if ((count ?? 0) >= limit) {
    throw new ForbiddenError(`Limite de ${limit} analyses multi-biens actives atteinte.`);
  }
}

function assertItemLimit(itemCount: number, limit: number | null) {
  if (limit != null && itemCount > limit) {
    throw new ForbiddenError(`Limite de ${limit} biens par analyse atteinte.`);
  }
}

async function requireAnalysisSet(
  auth: SupabaseAuthContext,
  setId: string,
): Promise<AnalysisSetMetadata> {
  const { data, error } = await auth.supabase
    .from("user_sale_analysis_sets")
    .select("*")
    .eq("id", setId)
    .eq("user_id", auth.userId)
    .maybeSingle();

  if (error) throw error;
  // Ensemble absent ou d'un autre compte : même réponse, sans dire lequel des deux.
  if (!data) throw new NotFoundError("Analyse multi-biens introuvable.");
  return {
    id: data.id,
    name: data.name,
    analysisKind: normalizeAnalysisKind(data.analysis_kind),
    notes: data.notes,
    assumptions: asRecord(data.assumptions),
    summarySnapshot: asRecord(data.summary_snapshot),
    isArchived: data.is_archived,
    is_archived: data.is_archived,
  };
}

async function maybeAnalysisSetByName(
  auth: SupabaseAuthContext,
  name: string,
): Promise<AnalysisSetRow | null> {
  const { data, error } = await auth.supabase
    .from("user_sale_analysis_sets")
    .select("*")
    .eq("user_id", auth.userId)
    .eq("name", name)
    .maybeSingle();

  if (error) throw error;
  return data ?? null;
}

function analysisSetPayloadToDb(
  input: Pick<
    SaleAnalysisSetPayload,
    "name" | "analysisKind" | "notes" | "assumptions" | "summarySnapshot" | "isArchived"
  >,
): Omit<AnalysisSetInsert, "user_id"> {
  return {
    name: input.name,
    analysis_kind: input.analysisKind,
    notes: input.notes ?? null,
    assumptions: asJson(input.assumptions ?? {}),
    summary_snapshot: asJson(input.summarySnapshot ?? {}),
    is_archived: input.isArchived ?? false,
  };
}

function analysisSetMetadataToDb(input: AnalysisSetMetadata): AnalysisSetUpdate {
  return analysisSetPayloadToDb(input);
}

function mergeAnalysisSetMetadata(
  current: AnalysisSetMetadata,
  patch: SaleAnalysisSetUpdatePayload,
): AnalysisSetMetadata {
  return {
    id: current.id,
    name: patch.name ?? current.name,
    analysisKind: patch.analysisKind ?? current.analysisKind,
    notes: patch.notes !== undefined ? patch.notes : current.notes,
    assumptions: patch.assumptions ?? current.assumptions,
    summarySnapshot: patch.summarySnapshot ?? current.summarySnapshot,
    isArchived: patch.isArchived !== undefined ? patch.isArchived : current.is_archived,
    is_archived: current.is_archived,
  };
}

function dedupeItems(
  items: z.output<typeof saleAnalysisItemInputSchema>[],
): z.output<typeof saleAnalysisItemInputSchema>[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (seen.has(item.saleId)) return false;
    seen.add(item.saleId);
    return true;
  });
}

function normalizeAnalysisKind(value: string): (typeof SALE_ANALYSIS_KINDS)[number] {
  return SALE_ANALYSIS_KINDS.includes(value as (typeof SALE_ANALYSIS_KINDS)[number])
    ? (value as (typeof SALE_ANALYSIS_KINDS)[number])
    : "comparison";
}

function normalizeDecisionStatus(value: string): (typeof SALE_ANALYSIS_DECISION_STATUSES)[number] {
  return SALE_ANALYSIS_DECISION_STATUSES.includes(
    value as (typeof SALE_ANALYSIS_DECISION_STATUSES)[number],
  )
    ? (value as (typeof SALE_ANALYSIS_DECISION_STATUSES)[number])
    : "watching";
}

function sumOrNull(values: number[]): number | null {
  if (!values.length) return null;
  return Math.round(values.reduce((sum, value) => sum + value, 0));
}

function averageOrNull(values: number[]): number | null {
  if (!values.length) return null;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

async function prepareAnalysisSetInput(
  input: SaleAnalysisSetPayload,
): Promise<SaleAnalysisSetPayload> {
  const items = dedupeItems(input.items);
  if (input.analysisKind !== "comparison") return { ...input, items };

  return {
    ...input,
    items,
    summarySnapshot: asRecord(await buildCanonicalComparisonSnapshot(items)),
  };
}

async function prepareAnalysisSetUpdate(
  input: SaleAnalysisSetUpdatePayload,
  analysisKind: (typeof SALE_ANALYSIS_KINDS)[number],
): Promise<SaleAnalysisSetUpdatePayload> {
  if (!input.items) {
    return analysisKind === "comparison" ? { ...input, summarySnapshot: undefined } : input;
  }

  const items = dedupeItems(input.items);
  return {
    ...input,
    items,
    ...(analysisKind === "comparison"
      ? { summarySnapshot: asRecord(await buildCanonicalComparisonSnapshot(items)) }
      : {}),
  };
}

export async function buildCanonicalComparisonSnapshot(
  items: z.output<typeof saleAnalysisItemInputSchema>[],
) {
  const saleIds = items.map((item) => item.saleId);
  const { data, error } = await supabaseAdmin
    .from("auction_sales")
    // Surfaces habitable, Carrez et terrain : non affichées, la relecture les compare aux valeurs relues.
    .select(
      `id,city,department,property_type,sale_venue_type,sale_date,sale_procedure,starting_price_eur,app_surface_m2,app_surface_kind,habitable_surface_m2,carrez_surface_m2,land_surface_m2,occupancy_status,rooms_count,bedrooms_count,bathrooms_count,status,raw_payload,${PARTIAL_RIGHTS_KINDS_SELECT}`,
    )
    .in("id", saleIds)
    .in("status", OPEN_SALE_STATUSES);
  if (error) throw error;

  const byId = new Map(publicationVisibleRows(data ?? []).map((sale) => [sale.id, sale]));
  const missing = saleIds.filter((saleId) => !byId.has(saleId));
  if (missing.length)
    throw new NotFoundError("Certains biens à comparer sont introuvables ou expirés.");

  // Même relecture que le catalogue : une valeur retenue ne revient ni dans la sauvegarde ni dans le lien.
  const reviewBySaleId = aiReviewProjectionsBySaleId(
    await readAiReviewProjections([...byId.values()]),
  );
  const newDates = await readPostponedNewDates(
    [...byId.values()].filter(({ status }) => status === "postponed").map(({ id }) => id),
  );
  return buildSaleComparisonSnapshot(
    saleIds.map((saleId) => {
      const row = byId.get(saleId)!;
      const sale = saleForSearchReview(
        {
          ...(row as unknown as AuctionSale),
          partial_rights: partialRightKinds(row.property_rights_kinds).length > 0,
          postponed_new_date: newDates.get(saleId),
        },
        reviewBySaleId[saleId],
        "ready",
      );
      return toComparedSale(sale, saleClosesAt(sale));
    }),
  );
}

function deadlineOf(sale: {
  sale_date: string | null;
  sale_procedure: unknown;
  sale_venue_type: string | null;
}): Pick<SaleAnalysisSaleSummary, "closesAt" | "timeZone"> {
  const dated = { ...sale, sale_procedure: asRecordOrNull(sale.sale_procedure) };
  return { closesAt: saleClosesAt(dated), timeZone: saleTimeZone(dated) };
}

function currentStatus(sale: {
  status: string | null;
  sale_date: string | null;
  sale_procedure: unknown;
  sale_venue_type: string | null;
  postponed_new_date: string | null;
}): string | null {
  return saleOverStatus({ ...sale, sale_procedure: asRecordOrNull(sale.sale_procedure) });
}
