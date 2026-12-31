import { normalizeText } from "@/lib/analysis-text";
import type { PdfBlock, PdfCell } from "@/lib/block-pdf";
import { formatDate, formatPrice, formatPricePerM2, formatSurface, upperFirst } from "@/lib/format";
import { counted } from "@/lib/format/counted";
import { asRecord, numberValue, parsedNumberValue, textValue } from "@/lib/guards";
import { aggregateScopeLabel, isAggregateFallbackEstimate } from "@/lib/market-estimate-display";
import { DEVIATION_CHECKPOINT_KEY } from "@/lib/valuation-checkpoint-label";
import { savedCheckpointLabel, WITHHELD_CHECKPOINT_STATUS } from "../saved-wording";
import {
  formatReportMarketGap,
  formatReportPercent,
  normalizeValuationRiskFlags,
  reportPresumedSurfaceNote,
} from "../serialization";
import { STATE_CELLS } from "./checks";
import { type ReportReading, part, records, texts } from "./reading";
import { type Pair, notes, pairIf, sentence, tableOf } from "./writing";

const NOT_COMPUTED = "non calculé";

export function valueBlocks(reading: ReportReading): PdfBlock[] {
  const { analysis, sale, refused, open } = reading;
  const comparables = part(reading, "marketComparablesAnalysis");
  const estimate = asRecord(analysis.valueEstimate);
  const aggregateNote = textValue(estimate.aggregateMedianNote);
  return [
    { type: "pageTitle", text: "La valeur estimée et les ventes voisines" },
    ...notes(reportPresumedSurfaceNote(sale)),
    { type: "pairs", rows: valuePairs(reading) },
    ...(aggregateNote ? [{ type: "paragraph" as const, text: aggregateNote }] : []),
    ...(open("property.soldComparables")
      ? soldTable(
          "Ventes voisines retenues (source : DVF, ventes enregistrées par l’État)",
          comparables.retainedComparables,
        )
      : []),
    ...notes(refused ? null : comparablesNote(comparables)),
    ...(open("property.saleHistory")
      ? soldTable(
          "Ventes passées à cette adresse (peuvent concerner un autre lot)",
          comparables.addressHistory,
        )
      : []),
    ...(open("property.activeComparables")
      ? activeTable(part(reading, "activeComparablesAnalysis").items)
      : []),
    ...valuationCheckBlocks(reading),
  ];
}

function valuePairs(reading: ReportReading): Pair[] {
  const { analysis, opportunity, market, refused, open, wording } = reading;
  const estimate = asRecord(analysis.valueEstimate);
  const value = numberValue(opportunity.estimatedMarketValue);
  const low = numberValue(opportunity.estimatedMarketLow);
  const high = numberValue(opportunity.estimatedMarketHigh);
  const median = numberValue(estimate.medianPricePerM2);
  const p25 = numberValue(estimate.p25PricePerM2);
  const p75 = numberValue(estimate.p75PricePerM2);
  const gap = numberValue(opportunity.apparentDiscountPct);
  const valueRange = textValue(opportunity.estimatedMarketRangeLabel);
  return [
    {
      label: "Valeur médiane estimée",
      value: value
        ? formatPrice(value)
        : upperFirst(
            textValue(opportunity.estimatedMarketValueNote) ?? refused?.value ?? "non calculée",
          ),
    },
    ...pairIf(
      valueRange?.startsWith("Repère P25-P75")
        ? "Valeur du bien au prix de la moitié centrale des ventes"
        : "Fourchette de valeur estimée",
      low && high ? `${formatPrice(low)} à ${formatPrice(high)}` : null,
    ),
    ...pairIf("Prix médian au m²", median ? formatPricePerM2(median) : null),
    ...pairIf(
      "La moitié des ventes comparables se situe entre",
      p25 && p75 ? `${formatPricePerM2(p25)} et ${formatPricePerM2(p75)}` : null,
    ),
    ...pairIf("Ventes comparées", refused ? null : sampleText(estimate, market)),
    ...(refused
      ? []
      : [
          {
            label: wording.marketGapLabel,
            value: upperFirst(
              gap != null
                ? formatReportMarketGap(gap)
                : (textValue(opportunity.apparentDiscountNote) ?? NOT_COMPUTED),
            ),
          },
        ]),
    ...pairIf("Qualité de l’échantillon de ventes", refused ? null : reliabilityText(reading)),
    ...pairIf(
      "Précision passée de l’estimation",
      open("property.soldComparables") && !refused ? pastAccuracyText(reading) : null,
    ),
  ];
}

function sampleText(
  estimate: Record<string, unknown>,
  market: Record<string, unknown>,
): string | null {
  const count = parsedNumberValue(estimate.sampleSize);
  if (count == null) return null;
  // Un repli agrégé n'a pas de rayon : ses ventes sont celles d'une commune ou d'une intercommunalité.
  if (isAggregateFallbackEstimate(market)) {
    const scope = aggregateScopeLabel(market);
    return scope ? `${counted(count, "vente")} ${scope}` : null;
  }
  const radius = numberValue(market.radiusM) ?? numberValue(estimate.radiusM);
  return `${counted(count, "vente comparable")}${radius ? `, dans un rayon de ${radius} m` : ""}`;
}

function reliabilityText(reading: ReportReading): string | null {
  const quality = textValue(asRecord(reading.analysis.valueEstimate).qualityLabel);
  const confidence = textValue(part(reading, "marketComparablesAnalysis").confidenceLabel);
  return (
    [quality, confidence].flatMap((text) => (text ? sentence(upperFirst(text)) : [])).join(" ") ||
    null
  );
}

/** La précision mesurée sur des ventes déjà connues ; `null` : jamais mesurée. */
export function pastAccuracyText(reading: ReportReading): string | null {
  const summary = asRecord(part(reading, "valuationBacktest").summary);
  const error = numberValue(summary.medianAbsoluteErrorPct);
  if (error == null) return null;
  const tests = numberValue(summary.usableTests);
  const within = numberValue(summary.within20Pct);
  const measures = [
    `écart médian constaté de ${formatReportPercent(error)}`,
    tests != null ? `sur ${counted(tests, "vente")}` : null,
  ].filter(Boolean);
  return [
    sentence(upperFirst(measures.join(" "))),
    within != null
      ? `${formatReportPercent(within)} des estimations à moins de ${formatReportPercent(20)} du prix réel.`
      : null,
    textValue(summary.interpretation),
  ]
    .filter(Boolean)
    .join(" ");
}

function soldTable(title: string, value: unknown): PdfBlock[] {
  return tableOf({
    title,
    columns: [
      { header: "Date", width: 105 },
      { header: "Type", width: 90 },
      { header: "Prix", width: 80, align: "right" },
      { header: "Prix au m²", width: 80, align: "right" },
      { header: "Surface", width: 65, align: "right" },
      { header: "Distance", width: 75, align: "right" },
    ],
    rows: records(value).map((sale) => {
      const date = textValue(sale.date);
      const distance = numberValue(sale.distanceM);
      return [
        (date && formatDate(date)) || "",
        textValue(sale.type) ?? "Bien",
        ...priceCells(sale.totalPriceEur, sale),
        distance != null ? `${Math.round(distance)} m` : "",
      ];
    }),
  });
}

function activeTable(value: unknown): PdfBlock[] {
  return tableOf({
    title: "Biens comparables en vente",
    columns: [
      { header: "Bien", width: 132 },
      { header: "Date de vente", width: 98 },
      { header: "Prix de départ", width: 80, align: "right" },
      { header: "Prix au m²", width: 65, align: "right" },
      { header: "Surface", width: 50, align: "right" },
      { header: "Lecture", width: 70 },
    ],
    rows: records(value).map((sale) => {
      const title = textValue(sale.title) ?? "Bien";
      const city = textValue(sale.city);
      const date = textValue(sale.saleDate);
      return [
        city && !normalizeText(title).includes(normalizeText(city)) ? `${title}, ${city}` : title,
        (date && formatDate(date)) || "",
        ...priceCells(sale.startingPriceEur, sale),
        textValue(sale.matchLabel) ?? "",
      ];
    }),
  });
}

function priceCells(price: unknown, sale: Record<string, unknown>): string[] {
  const total = numberValue(price);
  const pricePerM2 = numberValue(sale.pricePerM2);
  const surface = numberValue(sale.surfaceM2);
  return [
    total != null ? formatPrice(total) : "",
    (pricePerM2 != null && formatPricePerM2(pricePerM2)) || "",
    (surface != null && formatSurface(surface)) || "",
  ];
}

function comparablesNote(comparables: Record<string, unknown>): string | null {
  const nearby = numberValue(comparables.totalNearbySampleSize);
  const excluded = numberValue(comparables.outliersRemoved);
  const facts = [
    nearby != null ? `${counted(nearby, "transaction")} à proximité` : null,
    excluded != null ? counted(excluded, "valeur écartée") : null,
    textValue(comparables.comparableModeLabel)?.toLowerCase(),
  ].filter(Boolean);
  return [facts.length ? sentence(facts.join(", ")) : null, ...texts(comparables.nextActions)]
    .filter(Boolean)
    .join(" ");
}

function valuationCheckBlocks(reading: ReportReading): PdfBlock[] {
  const audit = part(reading, "valuationAudit");
  const gapNote = textValue(reading.opportunity.apparentDiscountNote);
  const checkpoints = records(audit.checkpoints);
  const open = checkpoints.filter(
    ({ key, status, detail, withheld }) =>
      // Un contrôle volontairement non indiqué est montré quel que soit son état, qui dirait le sens de l'écart.
      (withheld === true || (status !== "ok" && status !== "pass")) &&
      // Déjà dit à la ligne de l'écart.
      !(key === DEVIATION_CHECKPOINT_KEY && detail === gapNote),
  );
  const labels = new Set(checkpoints.map(savedCheckpointLabel));
  // Une vente non estimée : pourquoi la médiane du secteur ne sert pas de repère.
  const impact = notes(reading.refused ? textValue(audit.decisionImpact) : null);
  const flags = normalizeValuationRiskFlags(audit).filter((label) => !labels.has(label));
  if (!checkpoints.length && !flags.length) return [];
  if (!open.length && !flags.length) {
    return [
      { type: "heading", text: "Contrôles de l’estimation" },
      {
        type: "paragraph",
        text: "Aucun point à surveiller relevé dans les contrôles automatiques, qui portent sur les ventes comparées et non sur l’état ou l’occupation du bien.",
      },
    ];
  }
  return [
    ...tableOf({
      title: "Contrôles de l’estimation",
      columns: [
        { header: "État", width: 80 },
        { header: "Contrôle", width: 115 },
        { header: "Constat", width: 145 },
        { header: "À faire", width: 155 },
      ],
      rows: [
        ...open.map((checkpoint): PdfCell[] => [
          checkpoint.withheld === true
            ? WITHHELD_CHECKPOINT_STATUS
            : checkpoint.status === "missing"
              ? STATE_CELLS.missing
              : checkpoint.status === "risk"
                ? { text: "Risque", mark: "full" }
                : STATE_CELLS.verify,
          savedCheckpointLabel(checkpoint),
          textValue(checkpoint.detail) ?? "",
          textValue(checkpoint.action) ?? "",
        ]),
        ...flags.map((label): PdfCell[] => [STATE_CELLS.verify, label, "", ""]),
      ],
    }),
    ...impact,
  ];
}
