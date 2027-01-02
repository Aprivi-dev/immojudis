import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { storedFindings } from "@/lib/document-findings-stored";
import { pointsBesideFindings } from "@/lib/document-findings-points";
import { shownFinding, type FindingDays } from "@/lib/document-findings-text";
import type { DocumentReadingResponse } from "@/lib/document-reading";
import { excludedSaleIds } from "@/lib/document-reading-exclusions.server";
import { errorCode } from "@/lib/log-error-code";
import { parisDateKey, parisDateKeyOrNull } from "@/lib/paris-time";

type FullReading = Extract<DocumentReadingResponse, { access: "full" }>;

/** `READING_VERSION` (`document_findings_ai.py`) : un constat d'une autre version n'est pas montré. */
export const FINDINGS_RULE_VERSION = "document-findings-1";

/**
 * La lecture des pièces avec les constats de la vente (rôle de service : l'appelant a vérifié le droit du compte).
 * Sans constat utilisable, la lecture est rendue telle quelle : ils ne la font jamais échouer.
 */
export async function withDocumentFindings(
  saleId: string,
  reading: FullReading,
  now = new Date(),
): Promise<FullReading> {
  try {
    const stored = await readFindings(saleId, now);
    if (!stored?.findings.length) return reading;
    return {
      ...reading,
      points: pointsBesideFindings(reading.points, stored.findings),
      findings: stored.findings.map((finding) => shownFinding(finding, stored.days)),
    };
  } catch (error) {
    console.warn("[constats des pièces] Lecture impossible:", errorCode(error));
    return reading;
  }
}

/**
 * Les constats tirés du texte en cours, sans date quand la vente n'a que son annonce ; `null` : aucun, texte changé
 * depuis, ou vente exclue.
 */
async function readFindings(saleId: string, now: Date) {
  const { data: row, error } = await supabaseAdmin
    .from("auction_sale_document_findings")
    .select("findings,texts_updated_at")
    .eq("sale_id", saleId)
    .eq("rule_version", FINDINGS_RULE_VERSION)
    .maybeSingle();
  if (error) throw error;
  if (!row?.findings) return null;

  const { data: sale, error: saleError } = await supabaseAdmin
    .from("auction_sales")
    .select("id,source_url,source_urls,sale_date")
    .eq("id", saleId)
    .maybeSingle();
  if (saleError) throw saleError;
  if (!sale?.source_url) return null;

  const [excluded, text] = await Promise.all([
    excludedSaleIds([sale]),
    supabaseAdmin
      .from("auction_extractions")
      .select("updated_at")
      .eq("source_url", sale.source_url)
      .eq("provider", "pdf_text")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (text.error) throw text.error;
  if (excluded.size || (text.data?.updated_at ?? null) !== row.texts_updated_at) return null;

  const today = parisDateKey(now);
  const saleDay = parisDateKeyOrNull(sale.sale_date);
  const days: FindingDays = { today, saleDay: saleDay && saleDay >= today ? saleDay : null };
  return { findings: storedFindings(row.findings), days };
}
