import { PROPERTY_TAX_NOT_COUNTED } from "@/lib/bid-ceiling-engine";
import type { PdfBlock } from "@/lib/block-pdf";
import { formatPrice, formatStartingPrice, upperFirst } from "@/lib/format";
import { counted } from "@/lib/format/counted";
import { asRecord, numberValue, parsedNumberValue, textValue } from "@/lib/guards";
import { worksNotDeductedNote } from "../ceiling-notes";
import { reportGuarantee, reportGuaranteeText, reportSaleAddress } from "../financing-dossier";
import { MAX_BUDGET_LABEL } from "../max-budget";
import {
  formatRenovationBudgetRange,
  positiveNumber,
  reportPresumedSurfaceNote,
  reportSurfaceLabel,
} from "../serialization";
import { CHECKS_TITLE, type ReportCheck } from "./checks";
import { type ReportReading, announcedGuarantee, part, records } from "./reading";
import { lowerWord, notes, pairIf, sentence, withoutClueCount } from "./writing";
import { reportSaleSchedule } from "@/lib/report-sale-schedule";

/** Au plus ce nombre de points sur la première page, qui doit tenir sur une page. */
const FIRST_PAGE_CHECKS = 6;

export function essentialBlocks(reading: ReportReading, checks: ReportCheck[]): PdfBlock[] {
  const { sale, analysis, ceiling, wording } = reading;
  const maxBid = ceiling.available ? numberValue(ceiling.maxBid) : null;
  const maxBudget = maxBid != null ? positiveNumber(ceiling.targetTotalCost) : null;
  const occupancy = part(reading, "occupancyAnalysis");
  const documents = parsedNumberValue(analysis.documentsCount);
  const dpeClass = textValue(part(reading, "dpe").class);
  // Rapproché par adresse : la réserve suit la classe.
  const dpeNotice =
    part(reading, "dpe").source === "ademe" ? textValue(part(reading, "dpe").notice) : null;
  const works = worksBudget(reading);
  const urgent = checks.filter(({ state, priority }) => state !== "found" && priority !== "low");
  const others = urgent.length - FIRST_PAGE_CHECKS;

  return [
    { type: "documentTitle", text: reading.title },
    { type: "paragraph", text: reportSaleAddress(sale) ?? "Adresse non renseignée" },
    ...notes(reportPresumedSurfaceNote(sale)),
    {
      type: "figure",
      label: reading.ceilingLabel,
      amount: maxBid != null ? formatPrice(maxBid) : undefined,
      asides: [
        {
          label: wording.referencePrice,
          amount: formatStartingPrice(numberValue(sale.startingPrice)),
        },
        ...(maxBudget
          ? [{ label: `${MAX_BUDGET_LABEL} (simulation)`, amount: formatPrice(maxBudget) }]
          : []),
      ],
      notes: maxBid != null ? ceilingReserves(reading, maxBid) : [missingCeiling(ceiling)],
    },
    { type: "heading", text: "Le bien en bref" },
    {
      type: "pairs",
      rows: [
        ...reportSaleSchedule(sale).map(({ label, value }) => ({
          label,
          value: hearingWasPast(reading) ? `${value}. ${PAST_HEARING_NOTE}` : value,
        })),
        { label: wording.venueLabel, value: textValue(sale.tribunal) ?? "Non renseigné" },
        {
          label: "Type et surface",
          value: `${textValue(sale.propertyType) ?? "Bien"}, ${reportSurfaceLabel(sale) ?? "surface non renseignée"}`,
        },
        { label: "Occupation", value: occupationText(sale, occupancy) },
        { label: "Valeur estimée", value: estimatedValueText(reading) },
        ...pairIf("Travaux", works && `Budget indicatif : ${works}`),
        ...pairIf("Classe DPE", dpeClass && [dpeClass, dpeNotice].filter(Boolean).join(". ")),
        {
          label: "Garantie à remettre",
          value:
            reportGuaranteeText(reportGuarantee(sale, announcedGuarantee(reading))) ??
            "Non renseignée",
        },
        {
          label: "Pièces repérées",
          value: documents == null ? "Non renseigné" : counted(documents, "pièce"),
        },
      ],
    },
    { type: "heading", text: "À régler d’abord" },
    urgent.length
      ? {
          type: "list",
          items: [
            ...urgent
              .slice(0, FIRST_PAGE_CHECKS)
              .map(({ subject, actions }) => `${subject} : ${lowerWord(actions[0])}`),
            ...(others > 0
              ? [`et ${counted(others, "autre point")} dans « ${CHECKS_TITLE} ».`]
              : []),
          ],
        }
      : {
          type: "paragraph",
          text: checks.length
            ? "Aucun point prioritaire relevé par Immojudis. Les pièces officielles restent à relire."
            : "Ce rapport n’a pas assez d’informations pour relever des points prioritaires. Les pièces officielles restent à relire.",
        },
  ];
}

const PAST_HEARING_NOTE =
  "Cette date était passée quand ce rapport a été établi. Vérifiez si la vente a eu lieu ou a été reportée.";

function hearingWasPast(reading: ReportReading): boolean {
  return part(reading, "audienceReadinessAnalysis").status === "past";
}

/** « Occupé. Statut repéré, à confirmer. », sans dire deux fois que le statut est à confirmer. */
function occupationText(sale: Record<string, unknown>, occupancy: Record<string, unknown>): string {
  const status = textValue(sale.occupancy) ?? withoutClueCount(textValue(occupancy.summary));
  const confidence = textValue(occupancy.confidenceLabel);
  if (!status) return confidence ?? "Non renseignée";
  if (!confidence) return `${status} (à confirmer)`;
  return /confirmer/i.test(status) ? confidence : `${sentence(status)} ${sentence(confidence)}`;
}

function estimatedValueText(reading: ReportReading): string {
  const { opportunity, refused } = reading;
  const value = numberValue(opportunity.estimatedMarketValue);
  const low = numberValue(opportunity.estimatedMarketLow);
  const high = numberValue(opportunity.estimatedMarketHigh);
  const range = low && high ? `entre ${formatPrice(low)} et ${formatPrice(high)}` : null;
  if (!value) {
    const reason = textValue(opportunity.estimatedMarketValueNote) ?? refused?.value;
    return upperFirst(reason ?? "non calculée");
  }
  const status = part(reading, "occupancyAnalysis").status;
  const basis =
    status === "occupied" || status === "rented"
      ? ", calculée sans tenir compte de l’occupation"
      : "";
  return `${formatPrice(value)}${range ? ` (${range})` : ""}${basis}`;
}

export function worksBudget(reading: ReportReading): string | null {
  return (
    formatRenovationBudgetRange(asRecord(part(reading, "renovationAnalysis").budgetRange), " à ") ||
    null
  );
}

/** Les réserves d'un plafond affiché, dans l'ordre où elles changent la lecture du montant. */
function ceilingReserves(reading: ReportReading, maxBid: number): string[] {
  const { analysis, ceiling, sale, wording } = reading;
  const startingPrice = numberValue(sale.startingPrice);
  const estimatedFees = records(ceiling.estimatedFees).flatMap(
    ({ label }) => textValue(label) ?? [],
  );
  return [
    textValue(ceiling.reserveNotice),
    startingPrice != null && maxBid < startingPrice ? wording.belowStartSentence : null,
    worksNotDeductedNote(analysis, ceiling),
    ceiling.propertyTaxMissing === true ? PROPERTY_TAX_NOT_COUNTED : null,
    textValue(ceiling.scopeNote),
    estimatedFees.length ? `Frais estimés, à confirmer : ${estimatedFees.join(", ")}` : null,
  ].flatMap((note) => (note ? sentence(note) : []));
}

function missingCeiling(ceiling: Record<string, unknown>): string {
  const reason = textValue(ceiling.reason) ?? "données incomplètes";
  // Une raison enregistrée est soit une phrase, soit la cause à placer après « non calculé ».
  return sentence(/^\p{Lu}/u.test(reason) ? reason : `Montant non calculé : ${reason}`);
}
