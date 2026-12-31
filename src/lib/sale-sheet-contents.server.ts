import "server-only";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { readAiReviewProjections } from "@/lib/ai-review-projections.server";
import { getDocumentReadingState } from "@/lib/document-reading.server";
import { readSaleThroughDoor } from "@/lib/entitlements.server";
import { sanitizeAuctionSaleForDisplay } from "@/lib/listing-data-cleanup";
import { unlockedSaleProjection } from "@/lib/property-report/entitlements";
import { getSale } from "@/lib/property-report/repository";
import { assessSaleCeilingInputs } from "@/lib/sale-ceiling";
import { getStoredSaleMarketContext } from "@/lib/sale-market-estimates";
import {
  salePieceCount,
  saleSheetContents,
  sheetReading,
  type SaleSheetContents,
} from "@/lib/sale-sheet-contents";

/**
 * Ce que contient la fiche d'une vente que le compte n'a pas ouverte. La vente est d'abord lue avec la
 * session du compte, dans la vue gratuite : si elle n'y est pas, rien n'est lu avec le client de service.
 * Ensuite, les mêmes gardes que la fiche ouverte (relecture IA, titre de la source, pièces servies) : la
 * vue gratuite ne les porte pas. Seuls des états et des nombres sortent d'ici.
 */
export async function getSaleSheetContents(
  auth: SupabaseAuthContext,
  saleId: string,
): Promise<SaleSheetContents> {
  await readSaleThroughDoor(auth, saleId, null, "id");
  const [sale, market, reading] = await Promise.all([
    getSale(supabaseAdmin, saleId).then(sanitizeAuctionSaleForDisplay),
    getStoredSaleMarketContext(saleId),
    getDocumentReadingState(saleId),
  ]);
  return saleSheetContents({
    sale,
    inputs: assessSaleCeilingInputs({
      sale,
      aiProjections: await readAiReviewProjections([sale]),
      aiReviewStatus: "ready",
    }),
    pieceCount: salePieceCount(unlockedSaleProjection(sale), { locked: false }),
    market,
    reading: sheetReading(reading),
  });
}
