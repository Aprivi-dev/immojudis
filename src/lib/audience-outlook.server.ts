import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  buildOutlookSignals,
  feesPendingNote,
  feesUnread,
  observedFeesRange,
  outlookFirstSeen,
  parsePublishedFees,
  sourcesOnline,
  type AudienceOutlookResponse,
  type ObservedFees,
} from "@/lib/audience-outlook";
import { errorCode } from "@/lib/log-error-code";
import { redactPersonalText } from "@/lib/personal-data-filter";
import { getSalePassages } from "@/lib/sale-passages.server";
import { knownSourceLabel } from "@/lib/sale-source-links";

/**
 * Lecture avec le rôle de service : le droit du compte sur la vente et sa visibilité sont vérifiés
 * par la route avant tout appel.
 */

type FeeSample = { amount: number; tribunalCode: string | null };

/** Les montants publiés changent au rythme de la collecte : relus au plus toutes les six heures. */
const FEE_SAMPLES_TTL_MS = 6 * 60 * 60_000;
const FEE_SAMPLES_PAGE = 1_000;
const FEE_SAMPLES_MAX_ROWS = 20_000;
let feeSamples: { at: number; saleIds: Map<string, FeeSample> } | null = null;

/** Frais préalables chiffrés par les annonces, toutes ventes confondues, par identifiant de vente. */
async function publishedFeeSamples(): Promise<Map<string, FeeSample>> {
  if (feeSamples && Date.now() - feeSamples.at < FEE_SAMPLES_TTL_MS) return feeSamples.saleIds;
  const saleIds = new Map<string, FeeSample>();
  // Par pages : une lecture est bornée par le serveur (1 000 lignes), l'échantillon doit être entier.
  for (let from = 0; from < FEE_SAMPLES_MAX_ROWS; from += FEE_SAMPLES_PAGE) {
    const { data, error } = await supabaseAdmin
      .from("auction_sales")
      .select("id, tribunal_code, fees:raw_payload->source_blocks->>frais_prealables")
      .not("raw_payload->source_blocks->>frais_prealables", "is", null)
      .order("id")
      .range(from, from + FEE_SAMPLES_PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as unknown as {
      id: string;
      tribunal_code: string | null;
      fees: unknown;
    }[];
    for (const row of rows) {
      const amount = parsePublishedFees(row.fees);
      if (amount != null) saleIds.set(row.id, { amount, tribunalCode: row.tribunal_code });
    }
    if (rows.length < FEE_SAMPLES_PAGE) break;
  }
  feeSamples = { at: Date.now(), saleIds };
  return saleIds;
}

/**
 * Fourchette des frais publiés par les AUTRES ventes. Un complément : sa lecture en échec laisse le reste du
 * bloc, et va au journal.
 */
async function observedFees(
  saleId: string,
  tribunalCode: string | null,
): Promise<ObservedFees | null> {
  try {
    const samples = await publishedFeeSamples();
    const others = [...samples].filter(([id]) => id !== saleId).map(([, sample]) => sample);
    return observedFeesRange(others, tribunalCode);
  } catch (error) {
    console.error(
      JSON.stringify({
        scope: "audience-outlook",
        event: "fee_samples_failed",
        code: errorCode(error),
      }),
    );
    return null;
  }
}

/** Signaux sur la tenue de la vente et frais préalables d'une vente. */
export async function getAudienceOutlook(
  saleId: string,
): Promise<Extract<AudienceOutlookResponse, { access: "full" }>> {
  const [saleResult, presenceResult] = await Promise.all([
    supabaseAdmin
      .from("auction_sales")
      .select(
        "status, starting_price_eur, tribunal_code, fees:raw_payload->source_blocks->>frais_prealables",
      )
      .eq("id", saleId)
      .maybeSingle(),
    supabaseAdmin
      .from("auction_sale_source_presence")
      .select("source_name, state, availability, checked_at")
      .eq("sale_id", saleId),
  ]);
  if (saleResult.error) throw saleResult.error;
  if (presenceResult.error) throw presenceResult.error;
  const sale = saleResult.data as unknown as {
    status: string | null;
    starting_price_eur: number | null;
    tribunal_code: string | null;
    fees: unknown;
  } | null;

  const passages = await getSalePassages(saleId, sale?.starting_price_eur ?? null);
  const published = parsePublishedFees(sale?.fees);
  const presence = (presenceResult.data ?? []).map((row) => ({
    sourceLabel: knownSourceLabel(row.source_name),
    state: row.state,
    availability: row.availability,
    checkedAt: row.checked_at,
  }));
  const pendingNote = feesPendingNote(sale?.fees);
  return {
    access: "full",
    firstSeenAt: outlookFirstSeen(passages),
    signals: buildOutlookSignals({
      status: sale?.status ?? null,
      passages,
      presence,
    }),
    sourcesOnline: sourcesOnline(presence),
    fees: {
      published,
      pendingNote: pendingNote ? redactPersonalText(pendingNote) || null : null,
      unread: feesUnread(sale?.fees),
      observed: published == null ? await observedFees(saleId, sale?.tribunal_code ?? null) : null,
    },
  };
}
