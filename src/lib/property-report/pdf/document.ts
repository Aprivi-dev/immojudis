import type { BlockPdfInput } from "@/lib/block-pdf";
import type { SaleFeatureDoor } from "@/lib/entitlements.server";
import { DEFAULT_OPEN_FEE_REGIMES, type FeeRegimeKey } from "@/lib/fee-regime-open";
import { formatDate } from "@/lib/format";
import { asRecord } from "@/lib/guards";
import type { PlanEntitlements } from "@/lib/plans";
import type { SavedReportRow } from "../saved-report";
import { worksNotDeductedNote } from "../ceiling-notes";
import { reportPdfIdentity } from "../serialization";
import { reportChecks } from "./checks";
import { ceilingBlocks } from "./costs";
import { essentialBlocks } from "./essential";
import { checkBlocks, findingBlocks } from "./findings";
import { announcedGuarantee, readReport } from "./reading";
import { sourceBlocks, unknownBlocks } from "./sources";
import { valueBlocks } from "./value";
import { financingDossierBlocks } from "../financing-dossier";

/**
 * Le PDF d'un rapport enregistré. Aucun montant n'est calculé ici : une valeur absente est dite à sa
 * place sur la première page, et ailleurs réunie sous « Ce que ce rapport ne sait pas ».
 */
export function reportDocument(
  report: SavedReportRow,
  plan: PlanEntitlements,
  /** Régimes de frais ouverts (`openFeeRegimesFromEnv`) ; absent : tous ceux qui sont définis. */
  regimes: readonly FeeRegimeKey[] = DEFAULT_OPEN_FEE_REGIMES,
  /** Comment la vente est ouverte : l'offre, ou le déblocage de cette vente (toutes les sections). */
  door: SaleFeatureDoor = "plan",
): BlockPdfInput {
  const reading = readReport(report, plan, regimes, door);
  const checks = reportChecks(
    reading.analysis,
    reading.wording,
    reading.ceiling.available === true,
  );
  return {
    title: reportPdfIdentity(report).title,
    firstPageHeader: "Immojudis · Rapport indicatif",
    headerRight: `Établi le ${formatDate(reading.generatedAt)}`,
    footer: reading.wording.footerSentence,
    blocks: [
      ...essentialBlocks(reading, checks),
      { type: "pageBreak" },
      ...ceilingBlocks(reading),
      ...valueBlocks(reading),
      ...findingBlocks(reading),
      ...checkBlocks(checks, reading.wording),
      ...unknownBlocks(reading),
      ...sourceBlocks(reading),
      { type: "pageBreak", dense: true },
      ...financingDossierBlocks({
        title: reading.title,
        generatedAt: reading.generatedAt,
        sale: reading.sale,
        ceiling: reading.ceiling,
        acquisitionCosts: asRecord(reading.opportunity.acquisitionCosts),
        announcedGuarantee: announcedGuarantee(reading),
        worksNote: worksNotDeductedNote(reading.analysis, reading.ceiling),
        occupancy: asRecord(reading.analysis.occupancyAnalysis),
        documentsCount: reading.analysis.documentsCount,
      }),
    ],
  };
}
