import { normalizeText } from "@/lib/analysis-text";
import type { PdfBlock } from "@/lib/block-pdf";
import { upperFirst } from "@/lib/format";
import { asRecord, numberValue, stringOrNumberValue, textValue } from "@/lib/guards";
import { REPORT_COMPLIANCE_NOTICE, type SourceTraceEntry } from "@/lib/source-traceability";
import { acquisitionCostBasis } from "../ceiling-notes";
import {
  normalizeCadastralReferences,
  normalizeNearbyCategoryLabels,
  normalizeSourceTrace,
  positiveNumber,
} from "../serialization";
import { worksBudget } from "./essential";
import { populationSignals } from "./findings";
import { type ReportReading, part, records, texts } from "./reading";
import { pastAccuracyText } from "./value";
import { lowerWord, pairIf, section, sentence, tableOf } from "./writing";

export function unknownBlocks(reading: ReportReading): PdfBlock[] {
  const { opportunity, refused, open } = reading;
  const dpe = part(reading, "dpe");
  const diagnostic = asRecord(dpe.diagnostic);
  const cadastral = part(reading, "cadastralAnalysis");
  const services = part(reading, "nearbyServices");
  const active = part(reading, "activeComparablesAnalysis");
  const costs = asRecord(opportunity.acquisitionCosts);
  const unknownFees = textValue(costs.unknownFeesReason);
  const personalRental = asRecord(reading.ceiling.personalRentalScenario);
  const missingDpe = missingWords([
    ["classe", dpe.class],
    ["classe GES", dpe.gesClass],
    ["consommation", diagnostic.energyConsumptionKwhM2Year],
    ["émissions", diagnostic.emissionsKgCo2M2Year],
    ["numéro", diagnostic.diagnosticNumber],
  ]);
  const missingCadastre = missingWords([
    ["référence", normalizeCadastralReferences(cadastral.references)[0]],
    ["surface du terrain", cadastral.landSurfaceM2],
  ]);
  const rental = Object.keys(asRecord(personalRental.result)).length
    ? null
    : missingRental(reading);
  const estimate = asRecord(reading.analysis.valueEstimate);
  const missingEstimate = missingWords(
    [
      ["prix médian au m²", estimate.medianPricePerM2],
      ["fourchette de valeur", opportunity.estimatedMarketLow && opportunity.estimatedMarketHigh],
    ],
    "Non calculés",
  );
  // Un rapport sans aucune donnée de population n'en parle pas.
  const population = populationSignals(reading).length
    ? texts(part(reading, "demographicAnalysis").missingData)
    : [];
  return section("Ce que ce rapport ne sait pas", [
    // Une vente non estimée : le motif est déjà à la place de la valeur.
    ...pairIf("Estimation", refused ? null : missingEstimate),
    ...pairIf("Frais et rendement", unknownFees && `Non calculés (${unknownFees})`),
    ...pairIf("Rendement et trésorerie", unknownFees ? null : rental),
    ...pairIf(
      `Frais et coût ${acquisitionCostBasis(reading.ceiling)}`,
      unknownFees || (positiveNumber(costs.acquisitionFeesTotal) && positiveNumber(costs.totalCost))
        ? null
        : "Non calculés",
    ),
    ...pairIf(
      "Précision passée de l’estimation",
      open("property.soldComparables") && !refused && !pastAccuracyText(reading)
        ? sentence(
            [
              "Non mesurée",
              textValue(asRecord(part(reading, "valuationBacktest").summary).interpretation),
            ]
              .filter(Boolean)
              .join(" : "),
          )
        : null,
    ),
    ...pairIf(
      "Biens comparables en vente",
      open("property.activeComparables") && !records(active.items).length
        ? (textValue(active.summary) ?? "Aucun repéré")
        : null,
    ),
    ...pairIf("Travaux", worksBudget(reading) ? null : "Budget non chiffré"),
    ...pairIf("DPE", missingDpe),
    ...pairIf("Cadastre", missingCadastre),
    ...pairIf(
      "Services de proximité",
      normalizeNearbyCategoryLabels(services.categories).length
        ? null
        : "Aucun service cité dans les sources",
    ),
    ...pairIf(
      "Population et ménages",
      population.length ? `Non renseignés : ${population.map(lowerWord).join(", ")}` : null,
    ),
  ]).map((block) => (block.type === "heading" ? { type: "pageTitle", text: block.text } : block));
}

/** Les chiffres de location absents, avec leur motif ; `null` : tous sont donnés. */
function missingRental({ opportunity }: ReportReading): string | null {
  const rentability = asRecord(opportunity.rentabilityScore);
  const missing = [
    ["rendement brut", opportunity.grossYieldPct],
    ["rendement net", rentability.netYieldPct],
    ["reste mensuel", rentability.cashflowMonthly],
    ["score de rentabilité", rentability.score],
  ].flatMap(([name, value]) => (numberValue(value) == null ? String(name) : []));
  if (!missing.length) return null;
  const reason = textValue(rentability.reason);
  return `Non calculés : ${missing.join(", ")}${reason ? ` (${reason})` : ""}`;
}

function missingWords(fields: [string, unknown][], missingLabel = "Non renseignés"): string | null {
  const missing = fields.flatMap(([name, value]) => (value ? [] : name));
  return missing.length ? `${missingLabel} : ${missing.join(", ")}` : null;
}

/** Liens nommés au lieu de leur adresse : un nom de fichier peut porter celui d'une partie. */
const LINK_TEXTS: Partial<Record<SourceTraceEntry["kind"], string>> = {
  judicial_document: "Ouvrir la pièce",
  risk_evidence: "Ouvrir la pièce",
  urban_planning_context: "Ouvrir la pièce",
  surface_evidence: "Ouvrir l’annonce",
};

/** Sources dont l'adresse est celle de l'annonce. */
const LISTING_LINKS: ReadonlySet<SourceTraceEntry["kind"]> = new Set([
  "judicial_listing",
  "surface_evidence",
]);

export function sourceBlocks({ traceability, listingOpen }: ReportReading): PdfBlock[] {
  const entries = normalizeSourceTrace(traceability.entries);
  // Le score du dossier n'est pas imprimé ici : sa limite n'a pas d'objet.
  const limitations = texts(traceability.limitations).filter(
    (limitation) => !limitation.startsWith("Le score d’opportunité "),
  );
  return [
    ...tableOf({
      title: "D’où viennent ces informations",
      intro:
        "Un pourcentage indique la fiabilité du relevé automatique, pas l’exactitude de l’information.",
      compact: true,
      columns: [
        { header: "Information", width: 235 },
        { header: "Source", width: 175 },
        { header: "Confiance", width: 85 },
      ],
      rows: entries.map(({ label, sourceName, confidenceLabel }) => [
        label,
        normalizeText(label) === normalizeText(sourceName) ? "" : sourceName,
        upperFirst(confidenceLabel).replace(/(\d)%$/, "$1\u00a0%"),
      ]),
      // Un chemin interne du site ne mène nulle part depuis un fichier.
      links: entries.map(({ kind, url }) =>
        url && /^https?:/i.test(url) && (listingOpen || !LISTING_LINKS.has(kind))
          ? { url, text: LINK_TEXTS[kind] }
          : null,
      ),
    }),
    ...(limitations.length
      ? [
          { type: "heading" as const, text: "Limites" },
          { type: "list" as const, items: limitations },
        ]
      : []),
    { type: "heading", text: "Avertissement" },
    {
      type: "paragraph",
      text: stringOrNumberValue(traceability.complianceNotice, REPORT_COMPLIANCE_NOTICE),
    },
  ];
}
