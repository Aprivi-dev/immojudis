import "server-only";
import { formatNumericDateTime } from "@/lib/format/dates";
import { sourceDisplayName } from "@/lib/source-names";

/**
 * Tableau « Ventes masquées et annonces refusées » d'Opérations : mise en forme de
 * `public.admin_withheld_sales_summary` (migration 20270103160000, qui définit les comptes, le nombre
 * habituel et les libellés des motifs).
 */
export type WithheldSalesSummary = {
  rows: Array<{
    source_name: string;
    reason: string;
    /** Libellé français du motif. */
    label: string;
    hidden_sales: number;
    refused_listings: number;
    /** Nuls tant que la source n'a pas assez de clichés quotidiens. */
    usual_hidden: number | null;
    usual_refused: number | null;
    urls: string[];
  }>;
  /** Fin du dernier passage réussi, par source. */
  collected_at: Record<string, string>;
};

export type WithheldSalesRow = {
  key: string;
  source: string;
  collected: string;
  reason: string;
  hidden: number;
  refused: number;
  change: string;
  urls: string[];
};

function changeText(count: number, usual: number, noun: string): string | null {
  const change = count - usual;
  if (change === 0) return null;
  return `${change > 0 ? "+" : "−"}${Math.abs(change)} ${noun}${Math.abs(change) > 1 ? "s" : ""}`;
}

export function withheldSalesRows(summary: WithheldSalesSummary): WithheldSalesRow[] {
  return summary.rows.map((row) => ({
    key: `${row.source_name}:${row.reason}`,
    source: sourceDisplayName(row.source_name) ?? row.source_name,
    collected: formatNumericDateTime(
      summary.collected_at[row.source_name] ?? null,
      "aucun passage réussi récent",
    ),
    reason: row.label,
    hidden: row.hidden_sales,
    refused: row.refused_listings,
    change:
      row.usual_hidden === null || row.usual_refused === null
        ? "Pas encore mesurée"
        : [
            changeText(row.hidden_sales, row.usual_hidden, "masquée"),
            changeText(row.refused_listings, row.usual_refused, "refusée"),
          ]
            .filter(Boolean)
            .join(", ") || "Stable",
    urls: row.urls.filter((url) => /^https?:\/\//i.test(url)),
  }));
}
