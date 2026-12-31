import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { chunks } from "@/lib/chunks";
import { mapDocumentReading } from "@/lib/document-reading";
import { piecesDpeClass, type DpeClass } from "@/lib/dpe";

/**
 * La classe DPE que donnent les pièces de ces ventes (`piecesDpeClass`), par vente ; absente : les pièces n'en donnent
 * pas. Rôle de service : l'appelant a vérifié le droit du compte. Une erreur de lecture est levée : une pièce non lue ne
 * doit pas laisser passer la classe d'une base publique à sa place.
 */
export async function readPiecesDpeClasses(
  saleIds: readonly string[],
): Promise<Map<string, DpeClass>> {
  const classes = new Map<string, DpeClass>();
  for (const ids of chunks([...new Set(saleIds)])) {
    const [sales, readings] = await Promise.all([
      supabaseAdmin
        .from("auction_sales")
        .select("id, extracted_class:raw_payload->pdf_energy_diagnostics->>dpe_class")
        .in("id", ids),
      supabaseAdmin
        .from("auction_document_readings")
        .select("sale_id, status, points")
        .eq("status", "completed")
        .in("sale_id", ids),
    ]);
    if (sales.error) throw sales.error;
    if (readings.error) throw readings.error;
    const points = new Map(
      readings.data.map((row) => [row.sale_id, mapDocumentReading(row).points]),
    );
    for (const { id, extracted_class: extractedClass } of sales.data) {
      const dpeClass = piecesDpeClass({ extractedClass, readingPoints: points.get(id) ?? null });
      if (dpeClass) classes.set(id, dpeClass);
    }
  }
  return classes;
}
