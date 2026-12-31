import { normalizeText } from "@/lib/analysis-text";
import type { PdfBlock } from "@/lib/block-pdf";
import { upperFirst } from "@/lib/format";
import { asRecord, textValue } from "@/lib/guards";
import type { ReportWording } from "../report-wording";
import {
  normalizeCadastralReferences,
  normalizeNearbyCategoryLabels,
  normalizeSourceTrace,
} from "../serialization";
import { CHECKS_TITLE, type ReportCheck, STATE_CELLS } from "./checks";
import { type ReportReading, part, records, texts } from "./reading";
import { prefixed, tableOf, withoutClueCount, worksSummary } from "./writing";

type Finding = { text: string | null; source: string | null };

export function findingBlocks(reading: ReportReading): PdfBlock[] {
  const { sale, open } = reading;
  const occupancy = part(reading, "occupancyAnalysis");
  const renovation = part(reading, "renovationAnalysis");
  const dpe = part(reading, "dpe");
  const cadastral = part(reading, "cadastralAnalysis");
  const urbanPlanning = part(reading, "urbanPlanningAnalysis");
  const neighborhood = part(reading, "neighborhoodAnalysis");
  const services = part(reading, "nearbyServices");
  const evidence = (value: unknown) =>
    records(value).map(({ excerpt, source }) => ({
      text: textValue(excerpt),
      source: sourceLabel(source),
    }));

  const subjects: { subject: string; findings: Finding[] }[] = [
    {
      subject: "Occupation",
      findings: [
        { text: textValue(sale.occupancy), source: textValue(occupancy.confidenceLabel) },
        ...evidence(occupancy.evidence),
      ],
    },
    {
      subject: "Travaux et état",
      findings: [
        {
          text: worksSummary(textValue(renovation.summary)),
          source: textValue(renovation.confidenceLabel),
        },
        ...evidence(renovation.evidence),
      ],
    },
    {
      subject: "DPE et diagnostics",
      findings: [
        {
          text: dpeText(dpe),
          source:
            dpe.source === "source_blocks"
              ? "Classe lue dans l’annonce"
              : textValue(dpe.confidenceLabel),
        },
        { text: textValue(dpe.notice), source: null },
        ...evidence(dpe.evidence).filter(
          ({ text }) => !/^(?:Classe )?DPE ?:? ?[A-G]$/i.test(text ?? ""),
        ),
      ],
    },
    {
      subject: "Frais",
      findings: texts(part(reading, "auctionCostAnalysis").sourceFeeSignals).map((signal) => {
        const [source, ...text] = signal.split(" · ");
        return text.length
          ? { text: text.join(" · "), source: sourceLabel(source) }
          : { text: signal, source: null };
      }),
    },
    {
      subject: "Cadastre",
      findings: [{ text: cadastreText(cadastral), source: textValue(cadastral.confidenceLabel) }],
    },
    {
      subject: "Urbanisme",
      findings: open("property.urbanPlanning")
        ? records(urbanPlanning.items).map(({ label, detail, source }) => ({
            text: [label, detail].flatMap((item) => textValue(item) ?? []).join(" : "),
            source: sourceLabel(source),
          }))
        : [],
    },
    {
      subject: "Services cités",
      findings: [
        {
          text: normalizeNearbyCategoryLabels(services.categories).join(", "),
          source: textValue(services.confidenceLabel),
        },
      ],
    },
    {
      subject: "Quartier",
      findings: open("property.neighborhoodAnalysis")
        ? records(neighborhood.signals)
            // Marché, services et rue sont donnés ailleurs dans le rapport.
            .filter(({ kind }) => kind === "source" || kind === "environment")
            .map(({ detail, source }) => ({ text: textValue(detail), source: sourceLabel(source) }))
        : [],
    },
    {
      subject: "Population",
      findings: populationSignals(reading).map(({ label, detail, source }) => ({
        text: [label, detail].flatMap((item) => textValue(item) ?? []).join(" : "),
        source: sourceLabel(source),
      })),
    },
  ];

  // Le seul nom d'une pièce ou d'un point n'apprend rien : la pièce est dans les sources, le point
  // dans la liste qui suit.
  const printed = new Set(namesPrintedElsewhere(reading));
  const rows = subjects.flatMap(({ subject, findings }) =>
    findings
      .filter(({ text }) => {
        const key = nameKey(text);
        return key && !printed.has(key) && printed.add(key);
      })
      .map(({ text, source }, index) => [
        { text: index ? "" : subject, bold: true },
        text ?? "",
        source ?? "",
      ]),
  );
  return [
    { type: "pageTitle", text: "Le bien, et ce qu’il faut vérifier" },
    ...tableOf({
      title: "Ce qu’Immojudis a relevé",
      minRows: 4,
      compact: true,
      columns: [
        { header: "Sujet", width: 95 },
        { header: "Ce qui est relevé", width: 265 },
        { header: "Source ou précision", width: 135 },
      ],
      rows,
    }),
  ];
}

/** Les données de population ; un indice indirect reformule le marché ou les services. */
export function populationSignals(reading: ReportReading): Record<string, unknown>[] {
  return records(part(reading, "demographicAnalysis").signals).filter(
    ({ status }) => status === "source_signal" || status === "documented",
  );
}

function namesPrintedElsewhere({ analysis, traceability }: ReportReading): string[] {
  const pieces = normalizeSourceTrace(traceability.entries)
    .filter(({ kind }) => kind === "judicial_document")
    .flatMap(({ label, sourceName }) => [label, sourceName]);
  const points = [
    ...records(asRecord(analysis.audienceReadinessAnalysis).checklist),
    ...records(asRecord(analysis.legalAttentionAnalysis).items),
  ].map(({ label }) => textValue(label));
  return [...pieces, ...points].map(nameKey).filter(Boolean);
}

function nameKey(text: string | null): string {
  return normalizeText(text ?? "").replace(/\.$/, "");
}

/** Les noms de champ d'un relevé, dits comme le lecteur les connaît. */
function sourceLabel(source: unknown): string | null {
  const text = textValue(source);
  if (text === "Preuves de risques") return "Pièces du dossier";
  if (text && ["Champ occupation", "Données source", "Description annonce"].includes(text)) {
    return "Annonce";
  }
  return text;
}

function dpeText(dpe: Record<string, unknown>): string | null {
  const diagnostic = asRecord(dpe.diagnostic);
  const dpeClass = textValue(dpe.class);
  const facts = [
    dpeClass ? `Classe ${dpeClass}` : null,
    prefixed("classe GES ", dpe.gesClass),
    prefixed("consommation ", diagnostic.energyConsumptionKwhM2Year, " kWhEP/m²/an"),
    prefixed("émissions ", diagnostic.emissionsKgCo2M2Year, " kgCO2/m²/an"),
    prefixed("numéro ", diagnostic.diagnosticNumber),
  ].filter(Boolean);
  return facts.length
    ? upperFirst(facts.join(", "))
    : dpe.available
      ? withoutClueCount(textValue(dpe.summary))
      : null;
}

function cadastreText(cadastral: Record<string, unknown>): string | null {
  const references = normalizeCadastralReferences(cadastral.references);
  return (
    [references.join(", ") || null, prefixed("surface du terrain ", cadastral.landSurfaceM2, " m²")]
      .filter(Boolean)
      .join(", ") || null
  );
}

export function checkBlocks(checks: ReportCheck[], wording: ReportWording): PdfBlock[] {
  if (!checks.length) {
    return [
      { type: "heading", text: CHECKS_TITLE },
      { type: "paragraph", text: `Relire les pièces officielles ${wording.beforeAnyBid}.` },
    ];
  }
  return tableOf({
    title: CHECKS_TITLE,
    intro:
      "« Trouvé » ne veut pas dire vérifié ; « Manquant » veut dire non trouvé par Immojudis. Cette liste ne constitue pas un avis juridique.",
    // Des rangées hautes : en exiger deux laisserait un grand blanc avant le tableau.
    minRows: 1,
    compact: true,
    columns: [
      { header: "État", width: 72 },
      { header: "Point", width: 78 },
      { header: "Constat", width: 150 },
      { header: "À faire", width: 195 },
    ],
    rows: checks.map(({ subject, state, priority, findings, actions }) => {
      const { text, mark } = STATE_CELLS[state];
      return [
        { text: state !== "found" && priority === "high" ? [text, "Prioritaire"] : text, mark },
        { text: subject, bold: true },
        findings.join(" "),
        { text: actions },
      ];
    }),
  });
}
