import "server-only";
import { unstable_cache } from "next/cache";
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

/** Montant publié par une vente, sous forme courte : l'échantillon entier tient dans une entrée de cache. */
type FeeSample = [saleId: string, amount: number, tribunalCode: string | null];

/** Les montants publiés changent au rythme de la collecte. */
const FEE_SAMPLES_REVALIDATE_SECONDS = 6 * 60 * 60;
const FEE_SAMPLES_PAGE = 1_000;
const FEE_SAMPLES_MAX_PAGES = 20;
/** Avant tout identifiant de vente : la première page part de là. */
const FIRST_SALE_CURSOR = "00000000-0000-0000-0000-000000000000";

/** Frais préalables chiffrés par les annonces des ventes que le site montre. */
async function readPublishedFeeSamples(): Promise<FeeSample[]> {
  const samples: FeeSample[] = [];
  let cursor = FIRST_SALE_CURSOR;
  // Par pages : une lecture est bornée par le serveur (1 000 lignes), l'échantillon doit être entier.
  // Chaque page repart du dernier identifiant lu : un décalage ferait rouvrir `raw_payload` pour
  // toutes les lignes des pages précédentes.
  for (let page = 0; page < FEE_SAMPLES_MAX_PAGES; page += 1) {
    const { data, error } = await supabaseAdmin
      .from("auction_sales")
      .select("id, tribunal_code, fees:raw_payload->source_blocks->>frais_prealables")
      .eq("catalogue_quarantined", false)
      .not("raw_payload->source_blocks->>frais_prealables", "is", null)
      .gt("id", cursor)
      .order("id")
      .limit(FEE_SAMPLES_PAGE);
    if (error) throw error;
    const rows = (data ?? []) as unknown as {
      id: string;
      tribunal_code: string | null;
      fees: unknown;
    }[];
    for (const row of rows) {
      const amount = parsePublishedFees(row.fees);
      if (amount != null) samples.push([row.id, amount, row.tribunal_code]);
    }
    if (rows.length < FEE_SAMPLES_PAGE) break;
    cursor = rows[rows.length - 1].id;
  }
  return samples;
}

// Partagé entre les instances du site : la lecture ouvre `raw_payload` de chaque vente. Une erreur
// n'est jamais mise en cache (`unstable_cache` ne garde que les succès).
const publishedFeeSamples = unstable_cache(
  readPublishedFeeSamples,
  ["published-fee-samples", "v1"],
  { revalidate: FEE_SAMPLES_REVALIDATE_SECONDS },
);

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
    const others = samples
      .filter(([id]) => id !== saleId)
      .map(([, amount, sampleTribunalCode]) => ({ amount, tribunalCode: sampleTribunalCode }));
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
