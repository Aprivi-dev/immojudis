import { NextResponse } from "next/server";
import { z } from "zod";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { NotFoundError, PublicApiError } from "@/lib/api-errors";
import { apiRoute } from "@/lib/api-route";
import { enforceUserRateLimit } from "@/lib/rate-limit";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";
import { DETAIL_VIEW } from "@/lib/sale-views";
import { readSaleFactClaims } from "@/lib/auction-fact-claims";
import { getFactReliabilitiesFromClaims } from "@/lib/fact-reliability";
import { assertSalePublicationVisible } from "@/lib/sale-publication-guard";
import { saleRow } from "@/lib/sale-rows";

const saleIdSchema = z.string().guid();

// This is the minimum legacy payload needed to preserve the existing
// reliability calculation when no claim rows exist yet.
const LEGACY_RELIABILITY_COLUMNS = [
  "id",
  "title",
  "property_type",
  "source_checks",
  "source_conflicts",
  "quality_flags",
  "sale_date",
  "starting_price_eur",
  "occupancy_status",
  "app_surface_m2",
  "habitable_surface_m2",
  "carrez_surface_m2",
  "land_surface_m2",
  "app_surface_kind",
  "surface_scope",
  "surface_source",
  "surface_confidence",
  "surface_evidence",
  "rooms_count",
  "bedrooms_count",
].join(",");

type SaleFactsResponse = {
  facts: ReturnType<typeof getFactReliabilitiesFromClaims>;
  source: "claims" | "legacy";
};

export const GET = apiRoute<{ id: string }>(
  { scope: "sales.id.facts", fallbackMessage: "Fiabilité des données indisponible" },
  async (request, { api, params }) => {
    const parsedId = saleIdSchema.safeParse(params.id);
    if (!parsedId.success) throw new PublicApiError("Identifiant de vente invalide.", 400);

    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    await enforceUserRateLimit({
      userId: auth.userId,
      bucketKey: "sale-facts",
      ...RATE_LIMIT_POLICIES.compute,
      context: api,
    });
    const { data: sale, error: saleError } = await auth.supabase
      .from(DETAIL_VIEW)
      .select(LEGACY_RELIABILITY_COLUMNS)
      .eq("id", parsedId.data)
      .maybeSingle();

    if (saleError) throw saleError;
    // The access check uses the user's RLS-bound client. The service-role
    // reader below is only reached after the sale is visible to that user.
    if (!sale) throw new NotFoundError("Vente introuvable.");

    // Admin JWTs and service-role reads can bypass the catalogue RLS policy.
    // Keep this user-facing facts endpoint subject to the same status and
    // publication-marker gate as the public catalogue.
    await assertSalePublicationVisible(parsedId.data);

    const claimRead = await readSaleFactClaims(parsedId.data);
    const facts = getFactReliabilitiesFromClaims(saleRow(sale), claimRead.claims);
    const body: SaleFactsResponse = {
      facts,
      source: claimRead.claims.length ? "claims" : "legacy",
    };

    return NextResponse.json(body, { headers: { "referrer-policy": "no-referrer" } });
  },
);
