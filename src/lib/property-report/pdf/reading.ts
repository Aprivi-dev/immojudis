import type { SaleFeatureDoor } from "@/lib/entitlements.server";
import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import { asRecord, textValue } from "@/lib/guards";
import type { FeatureKey, PlanEntitlements } from "@/lib/plans";
import { cleanSaleTitle } from "@/lib/sale-title";
import { featureOpenFor, sanitizeReportSnapshotForPlan } from "../entitlements";
import { unreliableEstimateNotes } from "../market-snapshot-reading";
import { type ReportWording, reportWording } from "../report-wording";
import type { SavedReportRow } from "../saved-report";
import { savedReportForDisplay } from "../saved-report-reading";
import { snapshotReportTitle } from "../serialization";
import { redactReportSnapshot } from "../snapshot-redaction";

/** Le rapport enregistré, filtré selon l'offre et dans les mots courants, tel que le PDF le lit. */
export type ReportReading = {
  title: string;
  generatedAt: string;
  sale: Record<string, unknown>;
  analysis: Record<string, unknown>;
  opportunity: Record<string, unknown>;
  ceiling: Record<string, unknown>;
  market: Record<string, unknown>;
  traceability: Record<string, unknown>;
  wording: ReportWording;
  ceilingLabel: string;
  /** Pourquoi la vente n'est pas estimée (droit partiel), sinon `null`. */
  refused: { gap: string; value: string } | null;
  open: (feature: FeatureKey) => boolean;
  /** L'adresse de l'annonce se donne avec l'offre, jamais par le déblocage (`unlockedSaleProjection`). */
  listingOpen: boolean;
};

export function readReport(
  report: SavedReportRow,
  plan: PlanEntitlements,
  regimes: readonly FeeRegimeKey[],
  door: SaleFeatureDoor,
): ReportReading {
  const snapshot = redactReportSnapshot(
    sanitizeReportSnapshotForPlan(asRecord(report.report_snapshot), plan, door),
  );
  const market = asRecord(report.market_snapshot);
  const sale = asRecord(snapshot.sale);
  const { analysis, traceability, ceiling } = savedReportForDisplay({
    analysis: snapshot.analysis,
    traceability: snapshot.sourceTraceability,
    sale,
    ceiling: report.ceiling_snapshot,
    market,
    regimes,
  });
  const opportunity = asRecord(analysis.opportunity);
  const wording = reportWording(ceiling.regime, sale.venueType);
  const refusal = textValue(opportunity.marketRefusal);
  return {
    title: cleanSaleTitle(textValue(sale.title)) || snapshotReportTitle(sale),
    generatedAt: textValue(snapshot.generatedAt) ?? report.updated_at,
    sale,
    analysis,
    opportunity,
    ceiling,
    market,
    traceability,
    wording,
    ceilingLabel: textValue(ceiling.label) ?? wording.ceilingLabel,
    refused: refusal ? unreliableEstimateNotes(refusal) : null,
    open: (feature) => featureOpenFor(plan, door, feature),
    listingOpen: door === "plan",
  };
}

export const part = ({ analysis }: ReportReading, key: string) => asRecord(analysis[key]);
export const announcedGuarantee = (reading: ReportReading) =>
  asRecord(part(reading, "auctionCostAnalysis").consignation);

/** Les objets d'une liste enregistrée. */
export function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

/** Les textes d'une liste enregistrée, sans les vides. */
export function texts(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap((item) => textValue(item) ?? []) : [];
}
