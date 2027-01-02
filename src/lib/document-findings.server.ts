import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { storedFindings } from "@/lib/document-findings-stored";
import { pointsBesideFindings } from "@/lib/document-findings-points";
import { shownFinding, type FindingDays } from "@/lib/document-findings-text";
import type { DocumentReadingResponse } from "@/lib/document-reading";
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

/** Les constats en vigueur : la vue écarte une vente exclue, et une ligne dont le texte ou l'annonce a changé. */
async function readFindings(saleId: string, now: Date) {
  const [current, sale] = await Promise.all([
    supabaseAdmin
      .from("auction_sale_current_document_findings")
      .select("findings")
      .eq("sale_id", saleId)
      .eq("rule_version", FINDINGS_RULE_VERSION)
      .maybeSingle(),
    supabaseAdmin.from("auction_sales").select("sale_date").eq("id", saleId).maybeSingle(),
  ]);
  if (current.error) throw current.error;
  if (sale.error) throw sale.error;
  if (!current.data || !sale.data) return null;

  const today = parisDateKey(now);
  const saleDay = parisDateKeyOrNull(sale.data.sale_date);
  const days: FindingDays = { today, saleDay: saleDay && saleDay >= today ? saleDay : null };
  return { findings: storedFindings(current.data.findings), days };
}
