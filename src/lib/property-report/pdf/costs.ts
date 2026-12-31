import type { PdfBlock } from "@/lib/block-pdf";
import { formatPrice, formatPricePerM2, upperFirst } from "@/lib/format";
import { asRecord, numberValue, textValue } from "@/lib/guards";
import { BUDGET_STEP_LABEL } from "@/lib/ceiling-step-labels";
import { rentabilityLabel } from "@/lib/profitability";
import { RENT_SOURCE_URL, rentSourceNotice } from "@/lib/rent-source-notice";
import {
  REPORT_RENTAL_EXPENSE_FIELD_LABELS,
  describeReportSimulation,
} from "@/lib/report-simulation";
import { acquisitionCostBasis } from "../ceiling-notes";
import { reportGuarantee } from "../financing-dossier";
import { MAX_BUDGET_LABEL, bidRoundingText, ceilingTotal } from "../max-budget";
import { reportRentReference } from "../rent-notice";
import { formatReportPercent, positiveNumber } from "../serialization";
import { type ReportReading, announcedGuarantee, records, texts } from "./reading";
import { type Pair, notes, pairIf, round, section, lowerWord } from "./writing";

const COST_TITLE = "Ce que coûte l’achat";

type CeilingStep = { key: string | null; label: string; amount: number; kind: string | null };

/** Les étapes du plafond affiché. Une étape sans montant ne s'écrit pas. */
function ceilingSteps(ceiling: Record<string, unknown>): CeilingStep[] {
  if (!ceiling.available) return [];
  return records(ceiling.steps).flatMap(({ key, label, amount, kind }) => {
    const value = numberValue(amount);
    return value == null
      ? []
      : [
          {
            key: textValue(key),
            label: label === BUDGET_STEP_LABEL ? MAX_BUDGET_LABEL : (textValue(label) ?? ""),
            amount: Math.abs(value),
            kind: textValue(kind),
          },
        ];
  });
}

export function ceilingBlocks(reading: ReportReading): PdfBlock[] {
  const steps = ceilingSteps(reading.ceiling);
  const blocks = [
    ...calculationBlocks(reading, steps),
    ...hypothesisBlocks(reading),
    ...costBlocks(reading, steps),
    ...rentalBlocks(reading),
  ];
  if (!blocks.length) return [];
  return [
    {
      type: "pageTitle",
      text: steps.length
        ? `Comment ${reading.wording.ceilingTermWithArticle} est calculée`
        : COST_TITLE,
    },
    ...blocks,
  ];
}

function calculationBlocks(reading: ReportReading, steps: CeilingStep[]): PdfBlock[] {
  const { ceiling, opportunity, ceilingLabel } = reading;
  const maxBid = numberValue(ceiling.maxBid);
  if (!steps.length) return [];
  const isResult = ({ kind }: CeilingStep) => kind === "result";
  const start = steps.find(({ key }) => key === "value");
  const estimate = numberValue(opportunity.estimatedMarketValue);
  const roundedStart =
    start && estimate && start.amount !== estimate && round(estimate, 1_000) === start.amount;
  const rounding = bidRoundingText(ceiling);
  return [
    {
      type: "table",
      title: "Le calcul",
      columns: [
        { header: "Étape", width: 375 },
        { header: "Montant", width: 120, align: "right" },
      ],
      rows: steps
        .filter((step) => !isResult(step))
        .map(({ label, amount, kind }) => {
          const sign = kind === "minus" ? "-\u00a0" : kind === "add" ? "+\u00a0" : "";
          const bold = kind === "subtotal";
          return [
            { text: label, bold },
            { text: `${sign}${formatPrice(amount)}`, bold },
          ];
        }),
      total:
        maxBid != null || steps.some(isResult)
          ? [ceilingLabel, formatPrice(maxBid ?? steps.find(isResult)?.amount ?? null)]
          : undefined,
    },
    ...notes(
      [
        roundedStart
          ? `La valeur de départ est arrondie : la valeur médiane estimée est de ${formatPrice(estimate)}.`
          : null,
        rounding && `${upperFirst(rounding)}.`,
        steps.some(({ key }) => key === "carrying")
          ? "Portage : dépenses courantes et coût de l’argent pendant la libération, les travaux ou la revente."
          : null,
      ]
        .filter(Boolean)
        .join(" "),
    ),
  ];
}

function hypothesisBlocks({ ceiling }: ReportReading): PdfBlock[] {
  const simulation = describeReportSimulation(ceiling.personalSimulation);
  const margin = numberValue(ceiling.safetyDiscountPct);
  const reference = numberValue(ceiling.marketReferencePricePerM2);
  const shown = ceiling.available || simulation;
  return section(simulation ? "Scénario personnel sauvegardé" : "Hypothèses", [
    ...(simulation ?? []).map(([label, value]) => ({ label, value })),
    ...pairIf("Base retenue", shown ? textValue(ceiling.basisLabel) : null),
    ...pairIf("Marge de sécurité", margin != null ? formatReportPercent(margin) : null),
    ...pairIf("Référence au m²", reference ? formatPricePerM2(reference) : null),
  ]);
}

const SUPPLEMENTARY_COSTS = [
  { key: "contingency", missing: null },
  { key: "release", missing: "non comptée" },
  { key: "carrying", missing: "non compté" },
] as const;
const COST_LABELS: Record<string, string> = {
  contingency: "Imprévus de chantier",
  release: "Libération du bien",
  carrying: "Portage",
};
/**
 * Ce que coûte l'achat, au prix de départ et au plafond : les montants enregistrés, et seulement les
 * colonnes dont chaque ligne est connue. Au prix de départ, le total est celui du rapport ; au plafond,
 * il n'en garde pas : c'est la somme des lignes, un peu sous le budget dont part le calcul.
 */
function costBlocks(reading: ReportReading, steps: CeilingStep[]): PdfBlock[] {
  const { ceiling, opportunity, wording } = reading;
  // Sans calcul au-dessus, c'est déjà le titre de la page.
  const title = steps.length ? COST_TITLE : undefined;
  const costs = asRecord(opportunity.acquisitionCosts);
  const basis = acquisitionCostBasis(ceiling);
  const fees = positiveNumber(costs.acquisitionFeesTotal);
  const total = positiveNumber(costs.totalCost);
  const price = positiveNumber(costs.price);
  const works = numberValue(costs.works);
  const maxBid = numberValue(ceiling.maxBid);
  const budget = numberValue(ceiling.targetTotalCost);

  const amounts = new Map(steps.map(({ key, amount }) => [key, amount]));
  const ceilingFees = amounts.get("fees");
  const totalAtCeiling = ceilingTotal(ceiling);
  const atCeiling =
    maxBid != null && budget != null && ceilingFees != null && totalAtCeiling != null;
  const incomplete = steps.length && !atCeiling ? INCOMPLETE_CEILING_NOTE : null;
  // Un total enregistré qui ne se retrouve pas compte autre chose que ces lignes.
  const atStart =
    price != null &&
    fees != null &&
    total != null &&
    works != null &&
    Math.abs(price + fees + works - total) <= 2;

  const startAmounts = [
    ...pairIf(`Frais estimés hors travaux, ${basis}`, fees && formatPrice(fees)),
    ...pairIf(`Coût complet ${basis}`, total && formatPrice(total)),
  ];
  if (!atCeiling && !atStart)
    return section(title ?? null, startAmounts, [...notes(incomplete), ...feeNotes(reading)]);

  const row = (label: string, start: string, ceilingText: string) => [
    label,
    ...(atStart ? [start] : []),
    ...(atCeiling ? [ceilingText] : []),
  ];
  const amountOr = (value: number | null | undefined, missing: string) =>
    value ? formatPrice(value) : missing;
  return [
    {
      type: "table",
      title,
      columns: [
        { header: "", width: 495 - 140 * (Number(atStart) + Number(atCeiling)) },
        ...(atStart ? [{ header: upperFirst(basis), width: 140, align: "right" as const }] : []),
        ...(atCeiling
          ? [
              {
                header: `À ${wording.ceilingTermWithArticle}`,
                width: 140,
                align: "right" as const,
              },
            ]
          : []),
      ],
      rows: [
        row("Prix", formatPrice(price), formatPrice(maxBid)),
        row("Frais de la vente", formatPrice(fees), formatPrice(ceilingFees ?? null)),
        row(
          "Travaux",
          amountOr(works, "non comptés"),
          amountOr(amounts.get("works"), "non comptés"),
        ),
        ...SUPPLEMENTARY_COSTS.filter(({ key }) => atCeiling && amounts.get(key)).map(
          ({ key, missing }) =>
            row(COST_LABELS[key], missing ?? "non comptés", formatPrice(amounts.get(key) ?? null)),
        ),
      ],
      total: row("Total des postes comptés", formatPrice(total), formatPrice(totalAtCeiling)),
    },
    ...notes(atCeiling ? maxBudgetNote(ceiling, budget) : incomplete),
    ...notes(atCeiling && amounts.get("release") ? RELEASE_NOTE : null),
    ...(atStart ? [] : section(null, startAmounts)),
    ...feeNotes(reading),
  ];
}

const INCOMPLETE_CEILING_NOTE =
  "Le total au plafond n’est pas affiché : le détail enregistré est incomplet.";

const RELEASE_NOTE =
  "Libération : coût estimé du départ de l’occupant (commissaire de justice, serrurier, garde-meubles). Un bail en cours peut rester opposable à l’acheteur : à vérifier avec votre avocat.";

function maxBudgetNote(ceiling: Record<string, unknown>, budget: number): string {
  const rounding = bidRoundingText(ceiling);
  return `${MAX_BUDGET_LABEL} : ${formatPrice(budget)}.${
    rounding ? ` Les montants de la dernière colonne totalisent un peu moins, car ${rounding}.` : ""
  }`;
}

function feeNotes(reading: ReportReading): PdfBlock[] {
  const { opportunity, sale, wording } = reading;
  if (!positiveNumber(asRecord(opportunity.acquisitionCosts).acquisitionFeesTotal)) return [];
  const consignation = announcedGuarantee(reading);
  const guarantee = reportGuarantee(sale, consignation);
  const readInListing =
    guarantee.amountEur != null && !guarantee.rule && consignation.origin === "published";
  return notes(
    `Frais simulés : ${wording.feesCoverage}.${readInListing ? " Garantie lue dans l’annonce." : ""}`,
  );
}

function rentalBlocks(reading: ReportReading): PdfBlock[] {
  const scenario = asRecord(reading.ceiling.personalRentalScenario);
  const inputs = asRecord(scenario.inputs);
  const result = asRecord(scenario.result);
  if (Object.keys(inputs).length && Object.keys(result).length) {
    return section("Hypothèses de location de l’acheteur", personalRentalPairs(inputs, result));
  }
  const { rows, notice } = indicativeRental(reading);
  if (!rows.length) return [];
  return section("Location : estimation indicative", rows, [
    ...(notice ? [...notes(notice), { type: "link" as const, url: RENT_SOURCE_URL }] : []),
    ...notes(
      "Hypothèses : loyer estimé par défaut et paramètres de vacance, charges, taxe foncière, assurance et financement du modèle.",
    ),
  ]);
}

function indicativeRental({ opportunity }: ReportReading): { rows: Pair[]; notice: string | null } {
  const rentability = asRecord(opportunity.rentabilityScore);
  const grossYield = numberValue(opportunity.grossYieldPct);
  const score = numberValue(rentability.score);
  const netYield = numberValue(rentability.netYieldPct);
  const cashflow = numberValue(rentability.cashflowMonthly);
  const notice = rentSourceNotice(reportRentReference(opportunity.rentReference));
  return {
    notice,
    rows: [
      ...pairIf(
        notice ? "Rendement brut potentiel, charges comprises" : "Rendement brut potentiel",
        grossYield != null ? formatReportPercent(grossYield) : null,
      ),
      ...pairIf(
        notice ? "Rendement estimé, charges comprises" : "Rendement net estimé",
        netYield != null ? formatReportPercent(netYield) : null,
      ),
      ...pairIf("Reste mensuel estimé", cashflow != null ? formatPrice(cashflow) : null),
      ...pairIf(
        "Score de rentabilité",
        score != null ? `${score}/100, ${lowerWord(rentabilityLabel(score))}` : null,
      ),
    ],
  };
}

function personalRentalPairs(
  inputs: Record<string, unknown>,
  result: Record<string, unknown>,
): Pair[] {
  const amount = (value: unknown, unit = "") => {
    const number = numberValue(value);
    return number != null ? `${formatPrice(number)}${unit}` : "non renseigné";
  };
  const percent = (value: unknown) =>
    numberValue(value) != null ? formatReportPercent(value) : "non renseigné";
  const debtService = numberValue(inputs.monthlyDebtService);
  const cashFlow = numberValue(result.monthlyCashFlow);
  return [
    { label: "Coût complet retenu", value: amount(inputs.acquisitionCost) },
    { label: "Loyer hors charges", value: amount(inputs.monthlyRent, " / mois") },
    { label: "Vacance locative", value: percent(inputs.vacancyRatePct) },
    {
      label: "Charges non récupérables",
      value: amount(inputs.annualNonRecoverableCharges, " / an"),
    },
    { label: "Taxe foncière", value: amount(inputs.annualPropertyTax, " / an") },
    { label: "Assurance propriétaire", value: amount(inputs.annualLandlordInsurance, " / an") },
    { label: "Postes de charges à 0 €", value: zeroExpenses(inputs) },
    {
      label: "Mensualité de financement",
      value: debtService != null ? amount(debtService, " / mois") : "aucune mensualité saisie",
    },
    {
      label: "Revenu net d’exploitation avant impôts",
      value: amount(result.annualOperatingIncome, " / an"),
    },
    { label: "Rendement brut", value: percent(result.grossYieldPct) },
    { label: "Rendement net d’exploitation", value: percent(result.netOperatingYieldPct) },
    {
      label: "Reste mensuel après charges et crédit, avant impôts",
      value: cashFlow != null ? amount(cashFlow) : "non calculable sans mensualité de financement",
    },
  ];
}

/** D'où viennent les postes de charges à zéro : laissés vides, saisis à zéro, ou non conservé. */
function zeroExpenses(inputs: Record<string, unknown>): string {
  if (!Object.hasOwn(inputs, "missingExpenseFields")) {
    return "origine non conservée pour ce rapport antérieur";
  }
  const labels: Record<string, string> = REPORT_RENTAL_EXPENSE_FIELD_LABELS;
  const missing = texts(inputs.missingExpenseFields).flatMap((field) => labels[field] ?? []);
  return missing.length
    ? `laissés vides, comptés à 0 € : ${missing.join(", ")}`
    : "valeurs saisies explicitement";
}
