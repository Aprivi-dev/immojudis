import { counted } from "@/lib/format/counted";
import { knownDocumentTypeLabel, surfaceSourceLabel } from "@/lib/format/documents";
import { sourceDisplayName } from "@/lib/source-names";
import {
  formatDate,
  formatPercent,
  formatPrice,
  formatPricePerM2,
  formatSurface,
  propertyTypeLabel,
} from "@/lib/format";
import { type SourceTraceEntry } from "@/lib/source-traceability";
import type {
  AuctionSale,
  SaleDocumentRich,
  SaleMedia,
  SaleRisk,
  SaleScoreFactor,
} from "@/lib/types";
import type { buildCeilingSnapshot } from "./ceiling-snapshot";
import { AppSaleRow, SavedPropertyReport } from "../property-reports";
import type { SavedReportRow } from "./saved-report";
import type { PlanEntitlements } from "@/lib/plans";
import {
  asRecord,
  numberValue,
  parsedNumberValue,
  stringOrNumberValue,
  stringValue,
} from "@/lib/guards";
import { dedupeStrings } from "@/lib/dedupe-strings";
import { asJson } from "@/lib/supabase-json";
import { redactPersonalText, redactSaleTexts } from "@/lib/personal-data-filter";
import { rentabilityLabel } from "@/lib/profitability";
import { estimatedSurfaceLabel, presumedSurfaceNote } from "@/lib/presumed-surface";
import {
  inCurrentWording,
  savedCheckpointLabel,
  WITHHELD_CHECKPOINT_STATUS,
} from "./saved-wording";
import { redactReportSnapshot } from "./snapshot-redaction";

export function attachPlan(report: SavedReportRow, plan: PlanEntitlements): SavedPropertyReport {
  return {
    ...report,
    report_snapshot: asJson(redactReportSnapshot(asRecord(report.report_snapshot))),
    plan,
  };
}

export function appSaleRowToAuctionSale(row: AppSaleRow): AuctionSale {
  // Les rapports sont figés puis partagés par lien : aucun nom de particulier ne doit y entrer.
  return redactSaleTexts({
    ...(row as AuctionSale),
    id: row.id ?? "",
    documents_rich: Array.isArray(row.documents_rich)
      ? (row.documents_rich as SaleDocumentRich[])
      : null,
    media: Array.isArray(row.media) ? (row.media as SaleMedia[]) : null,
    risks: Array.isArray(row.risks) ? (row.risks as SaleRisk[]) : null,
    score_factors: Array.isArray(row.score_factors)
      ? (row.score_factors as SaleScoreFactor[])
      : null,
    source_blocks:
      row.source_blocks && typeof row.source_blocks === "object"
        ? (row.source_blocks as Record<string, unknown>)
        : null,
    source_blocks_by_source:
      row.source_blocks_by_source && typeof row.source_blocks_by_source === "object"
        ? (row.source_blocks_by_source as Record<string, Record<string, unknown>>)
        : null,
  });
}

export function normalizeRisks(risks: AuctionSale["risks"]) {
  if (!Array.isArray(risks)) return [];
  return risks.map((risk) => ({
    type: risk.risk_type,
    label: risk.risk_label,
    severity: risk.severity,
    evidence: risk.evidence,
    confidence: risk.confidence ?? null,
  }));
}

export function normalizeScoreFactors(factors: AuctionSale["score_factors"]) {
  if (!Array.isArray(factors)) return [];
  return factors
    .map((factor) => ({
      key: factor.factor_key,
      label: factor.label,
      reason: factor.reason,
      delta: factor.delta,
      confidencePct:
        typeof factor.confidence === "number" ? roundPercent(factor.confidence * 100) : null,
      evidence: factor.evidence ?? null,
    }))
    .filter((factor) => factor.label || factor.reason || factor.delta != null);
}

export function deriveOpportunityScore({
  apparentDiscountPct,
  grossYieldPct,
  ceilingSnapshot,
}: {
  apparentDiscountPct: number | null;
  grossYieldPct: number | null;
  ceilingSnapshot: ReturnType<typeof buildCeilingSnapshot>;
}): number | null {
  if (apparentDiscountPct == null && grossYieldPct == null && !ceilingSnapshot.available) {
    return null;
  }

  let score = 50;
  if (apparentDiscountPct != null) {
    if (apparentDiscountPct >= 35) score += 24;
    else if (apparentDiscountPct >= 25) score += 18;
    else if (apparentDiscountPct >= 15) score += 11;
    else if (apparentDiscountPct < 0) score -= 12;
  }
  if (grossYieldPct != null) {
    if (grossYieldPct >= 9) score += 12;
    else if (grossYieldPct >= 6.5) score += 8;
    else if (grossYieldPct < 3) score -= 8;
  }
  if (ceilingSnapshot.available) {
    if ((ceilingSnapshot.marginTotal ?? 0) > 0) score += 7;
    if ((ceilingSnapshot.marginTotal ?? 0) < 0) score -= 10;
  } else {
    score -= 6;
  }

  return clampScore(Math.round(score));
}

/** Libellé du score d'opportunité : les mêmes paliers et les mêmes mots que le score de rentabilité. */
export function opportunityScoreLabel(score: number | null): string {
  if (score == null) return "À compléter";
  return rentabilityLabel(score);
}

export function opportunitySummary({
  apparentDiscountPct,
  grossYieldPct,
  score,
  ceilingAvailable,
  marketRefusal = null,
}: {
  apparentDiscountPct: number | null;
  grossYieldPct: number | null;
  score: number | null;
  ceilingAvailable: boolean;
  /** Pourquoi la vente n'est pas estimée, quand elle ne le sera pas. */
  marketRefusal?: string | null;
}): string {
  const parts: string[] = [];
  if (score != null) parts.push(`score ${score}/100`);
  if (apparentDiscountPct != null) {
    const direction = reportMarketGapDirection(apparentDiscountPct);
    parts.push(
      direction
        ? `mise à prix ${direction}`
        : `écart avec le marché ${formatReportPercent(apparentDiscountPct)}`,
    );
  }
  if (grossYieldPct != null)
    parts.push(`rendement brut estimé ${formatReportPercent(grossYieldPct)}`);
  if (!ceilingAvailable) {
    parts.push(marketRefusal ? `plafond non calculé (${marketRefusal})` : "plafond à compléter");
  }
  return parts.length ? parts.join(" · ") : "Données à compléter avant décision.";
}

/** Titre d'un rapport enregistré, construit de la vente de son instantané. */
export function snapshotReportTitle(snapshotSale: Record<string, unknown>): string {
  const propertyType = propertyTypeLabel(stringValue(snapshotSale.propertyType));
  const place = [stringValue(snapshotSale.city), stringValue(snapshotSale.department)]
    .filter(Boolean)
    .join(" ");
  return `Rapport ${propertyType}${place ? ` - ${place}` : ""}`;
}

export function saleLocation(sale: AuctionSale): string | null {
  const value = [sale.address, sale.postal_code, sale.city].filter(Boolean).join(", ");
  return value || null;
}

/** Un rapport enregistré peut porter un code (« cahier_conditions_vente », « licitor ») comme nom de source. */
function savedCodeLabel(kind: string, value: string): string {
  if (!/^[a-z_ ]+$/.test(value)) return value;
  const code = value.replaceAll(" ", "_");
  if (kind === "surface_evidence") return surfaceSourceLabel(code);
  return knownDocumentTypeLabel(code) ?? sourceDisplayName(code) ?? value;
}

export function normalizeSourceTrace(value: unknown): SourceTraceEntry[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      const record = asRecord(inCurrentWording(entry));
      const id = stringOrNumberValue(record.id, "");
      const kind = stringOrNumberValue(record.kind, "judicial_listing");
      const label = savedCodeLabel(kind, stringOrNumberValue(record.label, ""));
      const sourceName = savedCodeLabel(kind, stringOrNumberValue(record.sourceName, "Source"));
      const url = stringOrNumberValue(record.url, "");
      const capturedAt = stringOrNumberValue(record.capturedAt, "");
      const confidenceLabel = stringOrNumberValue(record.confidenceLabel, "À confirmer");
      const detail = stringOrNumberValue(record.detail, "");
      const limitation = stringOrNumberValue(record.limitation, "");

      if (!label && !sourceName && !url) return null;

      return {
        id: id || `${kind}-${label || sourceName}`,
        kind: kind as SourceTraceEntry["kind"],
        label: label || "Source",
        sourceName,
        url: url || null,
        capturedAt: capturedAt || null,
        confidenceLabel,
        detail,
        limitation,
      };
    })
    .filter((entry): entry is SourceTraceEntry => Boolean(entry));
}

/** Une quantité du rapport et ses mots accordés (PDF et rapport partagé), ou `missing`. */
export function formatReportQuantity(value: unknown, words: string, missing: string): string {
  const count = parsedNumberValue(value);
  return count == null ? missing : counted(count, words);
}

export function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean)
    .slice(0, 12);
}

export function normalizeCadastralReferences(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = asRecord(item);
      const section = stringOrNumberValue(record.section, "");
      const number = stringOrNumberValue(record.number, "");
      const raw = stringOrNumberValue(record.raw, "");
      const prefix = stringOrNumberValue(record.prefix, "");
      if (section && number) return `Section ${prefix ? `${prefix} ` : ""}${section} n° ${number}`;
      return raw;
    })
    .filter(Boolean)
    .slice(0, 8);
}

export function normalizeNearbyCategoryLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = asRecord(item);
      const status = stringOrNumberValue(record.status, "");
      if (status !== "mentioned") return "";
      return stringOrNumberValue(record.label, "");
    })
    .filter(Boolean)
    .slice(0, 8);
}

/**
 * Pièces justificatives d'une analyse (occupation, DPE, travaux) : « libellé | source | extrait ». Deux
 * publications de la même source se montrent sous le même nom : une ligne identique ne s'écrit qu'une
 * fois, ici et dans les autres listes d'indices ; les comptes restent ceux de l'analyse.
 */
export function normalizeEvidence(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const lines = value
    .map((item) => {
      const record = asRecord(item);
      const label = stringOrNumberValue(record.label, "");
      const source = stringOrNumberValue(record.source, "");
      const excerpt = stringOrNumberValue(record.excerpt, "");
      return [label, source, excerpt].filter(Boolean).join(" | ");
    })
    .filter(Boolean);
  return dedupeStrings(lines).slice(0, 8);
}

export function normalizeNeighborhoodSignals(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const lines = value
    .map((item) => {
      const record = asRecord(item);
      const label = stringOrNumberValue(record.label, "");
      const status = stringOrNumberValue(record.status, "");
      const source = stringOrNumberValue(record.source, "");
      const detail = stringOrNumberValue(record.detail, "");
      return [label, status ? reportStatusLabel(status) : null, source, detail]
        .filter(Boolean)
        .join(" | ");
    })
    .filter(Boolean);
  return dedupeStrings(lines).slice(0, 10);
}

export function normalizeDemographicSignals(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const lines = value
    .map((item) => {
      const record = asRecord(item);
      const status = stringOrNumberValue(record.status, "");
      const label = stringOrNumberValue(record.label, "");
      const source = stringOrNumberValue(record.source, "");
      const detail = stringOrNumberValue(record.detail, "");
      const impact = stringOrNumberValue(record.impact, "");
      return [status ? reportStatusLabel(status) : null, label, source, detail, impact]
        .filter(Boolean)
        .join(" | ");
    })
    .filter(Boolean);
  return dedupeStrings(lines).slice(0, 10);
}

export function normalizeLegalAttentionItems(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = asRecord(item);
      const priority = stringOrNumberValue(record.priority, "");
      const label = stringOrNumberValue(record.label, "");
      const reason = stringOrNumberValue(record.reason, "");
      const action = stringOrNumberValue(record.action, "");
      return [
        priority ? reportPriorityLabel(priority) : null,
        label,
        reason,
        action ? `Action: ${action}` : null,
      ]
        .filter(Boolean)
        .join(" | ");
    })
    .filter(Boolean);
}

export function normalizeUrbanPlanningItems(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const lines = value
    .map((item) => {
      const record = asRecord(item);
      const priority = stringOrNumberValue(record.priority, "");
      const status = stringOrNumberValue(record.status, "");
      const label = stringOrNumberValue(record.label, "");
      const source = stringOrNumberValue(record.source, "");
      const detail = stringOrNumberValue(record.detail, "");
      const action = stringOrNumberValue(record.action, "");
      return [
        priority ? reportPriorityLabel(priority) : null,
        status ? reportStatusLabel(status) : null,
        label,
        source,
        detail,
        action ? `Action: ${action}` : null,
      ]
        .filter(Boolean)
        .join(" | ");
    })
    .filter(Boolean);
  return dedupeStrings(lines).slice(0, 10);
}

export function normalizeMarketComparableRows(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = asRecord(item);
      const date = stringOrNumberValue(record.date, "");
      const type = stringOrNumberValue(record.type, "Bien");
      const totalPrice = numberValue(record.totalPriceEur);
      const pricePerM2 = numberValue(record.pricePerM2);
      const surface = numberValue(record.surfaceM2);
      const distance = numberValue(record.distanceM);
      return [
        date ? formatDate(date) : null,
        type,
        totalPrice != null ? formatPrice(totalPrice) : null,
        pricePerM2 != null ? formatPricePerM2(pricePerM2) : null,
        surface != null ? formatSurface(surface) : null,
        distance != null ? `${Math.round(distance)} m` : null,
      ]
        .filter(Boolean)
        .join(" | ");
    })
    .filter(Boolean)
    .slice(0, 10);
}

export function normalizeValuationCheckpoints(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = asRecord(item);
      const status = stringOrNumberValue(record.status, "");
      const label = savedCheckpointLabel(record);
      const detail = stringOrNumberValue(record.detail, "");
      const action = stringOrNumberValue(record.action, "");
      return [
        record.withheld === true
          ? WITHHELD_CHECKPOINT_STATUS
          : status
            ? reportStatusLabel(status)
            : null,
        label,
        detail,
        action ? `Action: ${action}` : null,
      ]
        .filter(Boolean)
        .join(" | ");
    })
    .filter(Boolean)
    .slice(0, 10);
}

/**
 * Points à risque de l'audit enregistré : les libellés des contrôles, sans leur clé. Un contrôle
 * volontairement non indiqué n'y est pas : son rang dirait le sens de l'écart.
 */
export function normalizeValuationRiskFlags(audit: Record<string, unknown>): string[] {
  const checkpoints = Array.isArray(audit.checkpoints) ? audit.checkpoints.map(asRecord) : [];
  const withheld = checkpoints
    .filter((checkpoint) => checkpoint.withheld === true)
    .map(savedCheckpointLabel);
  return normalizeStringList(audit.riskFlags)
    .map((label) => savedCheckpointLabel({ label }))
    .filter((label) => !withheld.includes(label));
}

export function normalizeActiveComparableItems(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = asRecord(item);
      const title = stringOrNumberValue(record.title, "Bien actif");
      const city = stringOrNumberValue(record.city, "");
      const saleDate = stringOrNumberValue(record.saleDate, "");
      const startingPrice = numberValue(record.startingPriceEur);
      const pricePerM2 = numberValue(record.pricePerM2);
      const surface = numberValue(record.surfaceM2);
      const matchLabel = stringOrNumberValue(record.matchLabel, "");
      const matchScore = numberValue(record.matchScore);
      return [
        matchLabel && matchScore != null ? `${matchLabel} (${matchScore}/100)` : matchLabel,
        title,
        city,
        saleDate ? formatDate(saleDate) : null,
        startingPrice != null ? formatPrice(startingPrice) : null,
        pricePerM2 != null ? formatPricePerM2(pricePerM2) : null,
        surface != null ? formatSurface(surface) : null,
      ]
        .filter(Boolean)
        .join(" | ");
    })
    .filter(Boolean)
    .slice(0, 10);
}

export function normalizeAudienceChecklistItems(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const statuses: Record<string, string> = {
    done: "Repéré",
    watch: "À vérifier",
    to_do: "À compléter",
  };
  const priorities: Record<string, string> = { high: "haute", medium: "moyenne", low: "basse" };
  return value
    .map((item) => {
      const record = asRecord(item);
      const label = stringOrNumberValue(record.label, "");
      const status = stringOrNumberValue(record.status, "");
      const priority = stringOrNumberValue(record.priority, "");
      const detail = stringOrNumberValue(record.detail, "");
      const action = stringOrNumberValue(record.action, "");
      return [
        status ? (statuses[status] ?? "À vérifier") : null,
        priority ? `Priorité ${priorities[priority] ?? "à confirmer"}` : null,
        label,
        detail,
        action ? `Action: ${action}` : null,
      ]
        .filter(Boolean)
        .join(" | ");
    })
    .filter(Boolean);
}

export function positiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export function roundedNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
}

export function roundPercent(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10) / 10 : null;
}

export function clampScore(value: number): number {
  return Math.max(0, Math.min(100, value));
}

/**
 * Mention de la surface présumée d'un rapport (PDF et lien partagé), lue dans `sale.surface` et
 * `sale.surfaceKind` de l'instantané (`./analysis.ts`) : la valeur estimée, l'écart et le rendement
 * sont calculés sur cette surface. `null` pour une surface mesurée, et pour un rapport enregistré
 * sans la nature de sa surface (avant le 15/11/2026).
 */
export function reportPresumedSurfaceNote(sale: Record<string, unknown>): string | null {
  return presumedSurfaceNote({
    kind: stringValue(sale.surfaceKind),
    value: numberValue(sale.surface),
  });
}

/**
 * Surface d'un rapport (PDF, dossier de financement, lien partagé), mise en forme à l'affichage depuis
 * la valeur et la nature de l'instantané. Un rapport sans l'une ou l'autre garde le texte enregistré :
 * lui seul dit alors si la surface était estimée. `null` : aucune surface.
 */
export function reportSurfaceLabel(sale: Record<string, unknown>): string | null {
  const value = numberValue(sale.surface);
  const kind = stringValue(sale.surfaceKind);
  if (value == null || !kind) return stringValue(sale.surfaceLabel);
  return kind === "estimated" ? estimatedSurfaceLabel(value) : formatSurface(value);
}

/** Pourcentage d'un rapport (PDF et lien partagé), de 0 à 100, une décimale au plus ; « — » s'il manque. */
export function formatReportPercent(value: unknown): string {
  return formatPercent(numberValue(value), 1);
}

/**
 * Sens de l'écart signé du rapport (`apparentDiscountPct`, positif quand la mise à prix est sous la
 * valeur estimée : convention de `market-gap.ts`), en valeur absolue : « 20 % sous la valeur
 * estimée », « 15 % au-dessus de la valeur estimée ». Zéro : `null`, il n'y a pas de sens à dire.
 */
export function reportMarketGapDirection(discountPct: number): string | null {
  if (discountPct === 0) return null;
  const amount = formatReportPercent(Math.abs(discountPct));
  return `${amount} ${discountPct > 0 ? "sous" : "au-dessus de"} la valeur estimée`;
}

/** Valeur de la ligne « Écart avec le marché » du PDF et du lien partagé. Zéro : « 0 % ». */
export function formatReportMarketGap(discountPct: number): string {
  const direction = reportMarketGapDirection(discountPct);
  return direction ? `${direction} (base DVF)` : formatReportPercent(discountPct);
}

export function formatRenovationBudgetRange(
  range: Record<string, unknown>,
  separator = " - ",
): string {
  const lowEur = numberValue(range.lowEur);
  const highEur = numberValue(range.highEur);
  if (lowEur != null && highEur != null) {
    return `${formatPrice(lowEur)}${separator}${formatPrice(highEur)}`;
  }
  const lowPerM2 = numberValue(range.lowPerM2);
  const highPerM2 = numberValue(range.highPerM2);
  if (lowPerM2 != null && highPerM2 != null) {
    return `${formatPricePerM2(lowPerM2)}${separator}${formatPricePerM2(highPerM2)}`;
  }
  return "";
}

export function slugify(value: string): string {
  return (
    value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "rapport-immojudis"
  );
}

/** Titre et nom de fichier (en ASCII) d'un PDF de rapport, construits de la vente de l'instantané. */
export function reportPdfIdentity(report: Pick<SavedReportRow, "id" | "report_snapshot">): {
  title: string;
  filename: string;
} {
  // Refiltré comme le reste du PDF : un instantané ancien n'est pas passé par le filtre actuel.
  const title = redactPersonalText(
    snapshotReportTitle(asRecord(asRecord(report.report_snapshot).sale)),
  );
  return { title, filename: `${slugify(title)}-${report.id.slice(0, 8)}.pdf` };
}

export function normalizeShareExpiresAt(value: string | null | undefined): string | null {
  const now = new Date();
  const date = value ? new Date(value) : new Date(now.getTime() + 30 * 24 * 60 * 60 * 1_000);
  if (!Number.isFinite(date.getTime())) throw new Error("Date d'expiration invalide.");
  if (date <= now) throw new Error("La date d'expiration doit être future.");
  if (date.getTime() > now.getTime() + 90 * 24 * 60 * 60 * 1_000) {
    throw new Error("La durée maximale d'un partage est de 90 jours.");
  }
  return date.toISOString();
}

export { shareIsExpired } from "./share-notice";

function reportStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    done: "Repéré",
    watch: "À vérifier",
    to_do: "À compléter",
    positive: "Favorable",
    to_enrich: "À compléter",
    source_signal: "Mention dans la source",
    proxy: "Indice indirect",
    documented: "Documenté",
    to_verify: "À vérifier",
    missing: "Non renseigné",
    pass: "Vérifié",
    fail: "Point à résoudre",
    // Points de contrôle de l'estimation (`valuation-audit.ts`).
    ok: "OK",
    risk: "Risque",
  };
  return labels[status] ?? "À vérifier";
}

function reportPriorityLabel(priority: string): string {
  const labels: Record<string, string> = { high: "haute", medium: "moyenne", low: "basse" };
  return `Priorité ${labels[priority] ?? "à confirmer"}`;
}
