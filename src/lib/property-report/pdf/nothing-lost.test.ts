import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeText } from "@/lib/analysis-text";
import { formatDate, formatPrice, formatPricePerM2, formatSurface } from "@/lib/format";
import { asRecord, numberValue, textValue } from "@/lib/guards";
import { pdfBlockLines } from "@/test/pdf-block-lines";
import {
  REPORT_CASE_NAMES,
  REPORT_DATE,
  buildReportCase,
  type ReportCaseName,
} from "@/test/property-report-cases";
import { reportDocument } from "./document";
import { readReport, records } from "./reading";

vi.mock("@/lib/sale-market-estimates", () => ({ getStoredSaleMarketContext: vi.fn() }));

/**
 * Rien ne se perd : chaque texte et chaque montant du rapport enregistré est dans le PDF, sauf les
 * champs ci-dessous. Un champ ajouté au rapport, ou une ligne oubliée, fait échouer ce test.
 */
type Omission = {
  path: RegExp;
  why: string;
  /** Seulement ces valeurs ; les autres valeurs du champ doivent être imprimées. */
  when?: (value: string, parent: Record<string, unknown>) => boolean;
};

const OMITTED: Omission[] = [
  {
    path: /^trace\.entries\[\]\.url$/,
    why: "adresse d'une pièce : un lien « Ouvrir la pièce »",
    when: (_value, { kind }) => String(kind).endsWith("_document"),
  },
  {
    path: /^trace\.limitations\[\]$/,
    why: "le score du dossier n'est pas imprimé",
    when: (value) => value.startsWith("Le score d’opportunité "),
  },
  {
    path: /^analysis\.streetFacadeAnalysis\.limitations\[\]$/,
    why: "limites de vues que le rapport ne montre pas",
  },
  // Même information, écrite autrement.
  { path: /^sale\.department$/, why: "dans le titre du fichier et dans l'adresse" },
  {
    path: /\.(saleDate|audienceDate|visitDates\[\]|capturedAt|generatedAt)$/,
    why: "date en toutes lettres",
  },
  {
    path: /(evidence|items|signals)\[\]\.source$|\.consignation\.source$/,
    why: "nom de champ ou d'analyse, dit « Annonce » ou « Pièces du dossier »",
    when: (value) =>
      /^(Données source|Preuves de risques|Champ occupation|Description annonce|Analyse .*|Annonce.*|Localisation annonce|DVF .*|sources collectées.*|coordonnées du bien|Risques détectés|Pièces.*)$/.test(
        value,
      ),
  },
  {
    path: /Analysis\.sources\[\]$|categories\[\]\.sources\[\]$/,
    why: "sources des extraits imprimés",
  },
  {
    path: /\.(sourceFeeSignals|paymentTerms)\[\]$/,
    why: "la source est dans sa colonne",
    when: (value) => value.startsWith("Données source · "),
  },
  {
    path: /occupancyAnalysis\.summary$|renovationAnalysis\.summary$/,
    why: "sans le nombre d'indices",
    when: (value) => / · \d+ indices?\.$/.test(value),
  },
  {
    path: /^analysis\.dpe\.(summary|impactLabel)$/,
    why: "la classe et le budget de travaux le disent",
  },
  {
    path: /^analysis\.dpe\.confidenceLabel$/,
    why: "dit « Classe lue dans l’annonce »",
    when: (_value, { source }) => source === "source_blocks",
  },
  {
    path: /\.(nextActions\[\]|action)$/,
    why: "même consigne, imprimée dans une autre formulation",
    when: (value) =>
      [
        "Ajouter les frais spécifiques trouvés dans les sources à la simulation de plafond.",
        "Identifier la garantie exigée avant audience.",
        "Identifier le montant de la garantie exigée avant l'audience.",
        "Transformer le risque en budget travaux et délai.",
      ].includes(value),
  },
  {
    path: /^analysis\.dpe\.evidence\[\]\.label$/,
    why: "genre de l'indice ; l'extrait est imprimé",
  },
  {
    path: /checklist\[\]\.detail$/,
    why: "sans le nombre d'indices, ou résumé des points juridiques",
    when: (value, { key, label }) =>
      key === "legal_review" || label === "Points juridiques" || / indices?\.$/.test(value),
  },
  {
    path: /checklist\[\]\.(detail|action)$/,
    why: "plafond dit indisponible en première page",
    when: (_value, { key }) => key === "bid_ceiling",
  },
  {
    path: /audienceReadinessAnalysis\.nextActions\[\]$/,
    why: "sur un droit partiel, la consigne est de vérifier les droits vendus",
    when: (value) => value === "Saisir votre prix au m² pour chiffrer un plafond.",
  },
  {
    path: /checklist\[\]\.action$/,
    why: "tous ses mots sont dans la consigne juridique du même sujet",
    when: (_value, { key, label }) => key === "conditions" || label === "Cahier des conditions",
  },
  {
    path: /(checklist|legalAttentionAnalysis\.items)\[\]\.label$/,
    why: "le point porte le nom de son sujet",
    when: (value) => SUBJECT_ALIASES.includes(value),
  },
  {
    path: /legalAttentionPoints\[\]$/,
    why: "copie des points juridiques : le libellé et la consigne sont imprimés chacun à sa place",
    when: (value) => value.includes(" : "),
  },
  {
    path: /^analysis\.auctionCostAnalysis\.(summary|confidenceLabel)$/,
    why: "tableau des coûts et sa note",
  },
  {
    path: /marketComparablesAnalysis\.(summary|priceRangeLabel)$/,
    why: "ventes comparées, intervalle et note du tableau",
  },
  {
    path: /marketComparablesAnalysis\.confidenceLabel$/,
    why: "vente non estimée : le motif suffit",
    when: (value) => value === "Référence DVF non disponible",
  },
  {
    path: /opportunity\.(estimatedMarketRangeLabel|apparentDiscountNote)$/,
    why: "nom de ligne en mots courants ; motif de refus dit à la valeur",
  },
  {
    path: /cadastralAnalysis\.(summary|confidenceLabel|references\[\]\.raw|structuredParcels\[\]\.\w+)$/,
    why: "référence et surface écrites à la ligne Cadastre",
    when: (value) => !/^Parcelle cadastrale/.test(value),
  },
  {
    path: /trace\.entries\[\]\.confidenceLabel$/,
    why: "espace avant le %",
    when: (value) => /^\d+%$/.test(value),
  },
  {
    path: /urbanPlanningAnalysis\.nextActions\[\]$/,
    why: "contrôles réunis en une phrase",
    when: (value) => value.startsWith("Contrôler : "),
  },
  { path: /missingExpenseFields\[\]$/, why: "clé du poste, imprimée par son nom" },
  {
    path: /valuationAudit\.checkpoints\[\]\.\w+$/,
    why: "écart au marché non indiqué : le motif est à sa ligne",
    when: (_value, { key }) => key === "deviation",
  },
  {
    path: /^ceiling\.steps\[\]\.label$/,
    why: "nommé « Budget total maximal » : ce n'est pas la somme du plafond et de ses postes",
    when: (value) => value === "Coût total maximal",
  },
  {
    path: /^ceiling\.basisLabel$/,
    why: "base d'un plafond qui n'est pas montré",
    when: (_value, { available }) => available !== true,
  },
  {
    path: /rentabilityScore\.reason$/,
    why: "le scénario de location personnel remplace l'estimation indicative",
  },

  // Retiré : ce que le lecteur ne peut pas utiliser, ou qui l'induirait en erreur.
  {
    path: /valuationAudit\.(summary|confidenceLabel|score)$/,
    why: "« 100/100 » se lit comme une certitude",
  },
  {
    path: /valuationAudit\.(decisionImpact|nextActions\[\])$/,
    why: "consigne d'un contrôle passé",
  },
  {
    path: /valuationAudit\.checkpoints\[\]\.\w+$/,
    why: "contrôle passé : seuls les points à surveiller sont imprimés",
    when: (_value, { status }) => status === "ok",
  },
  {
    path: /\.nextActions\[\]$/,
    why: "report dans la simulation : un seul par point, après les vérifications",
    when: (value) =>
      [
        "Prévoir une enveloppe de travaux ou d'amélioration énergétique dans le plafond.",
        "Prévoir une enveloppe de travaux ou d’amélioration énergétique dans votre budget.",
        "Reporter les délais de paiement et de surenchère dans le dossier de suivi.",
      ].includes(value),
  },
  {
    path: /audienceReadinessAnalysis\.(label|summary)$/,
    why: "« 90 % » laisse croire que l'acheteur a accompli ces démarches",
  },
  {
    path: /audienceReadinessAnalysis\.urgencyLabel$/,
    why: "un nombre de jours devient faux sur le papier",
  },
  {
    path: /legalAttentionAnalysis\.(summary|confidenceLabel)$/,
    why: "le compte et l'état se lisent dans la liste",
  },
  {
    path: /^analysis\.demographicAnalysis\./,
    why: "aucune donnée démographique : le rapport n'en parle pas",
    when: (_value, { status }) => status !== "source_signal" && status !== "documented",
  },
  {
    path: /^analysis\.neighborhoodAnalysis\.(?!signals)/,
    why: "reformule le marché et les services, déjà donnés",
  },
  {
    path: /neighborhoodAnalysis\.signals\[\]\.\w+$/,
    why: "marché, services et rue donnés ailleurs",
    when: (_value, { kind }) => ["market", "services", "street"].includes(String(kind)),
  },
  {
    path: /neighborhoodAnalysis\.signals\[\]\.label$/,
    why: "genre du signal ; son texte est imprimé",
  },
  {
    path: /neighborhoodAnalysis\.signals\[\]\.source$/,
    why: "doublon d'un extrait déjà imprimé",
    when: (value) => value === "Description source",
  },
  {
    path: /^analysis\.nearbyServices\.(summary|source|confidenceLabel|nextActions\[\])$/,
    why: "services cités en une ligne ; mesurer les distances n'est pas l'affaire du lecteur",
  },
  {
    path: /nearbyServices\.categories\[\]\.label$/,
    why: "famille à mesurer, citée nulle part",
    when: (_value, { status }) => status !== "mentioned",
  },
  {
    path: /^analysis\.streetFacadeAnalysis\.(label|summary|confidenceLabel|addressLabel|decisionImpact)$/,
    why: "décrit une vue du site",
  },
  {
    path: /streetFacadeAnalysis\.nextActions\[\]$/,
    why: "demande d'ouvrir une vue du site",
    when: (value) => /\bvue\b/.test(value),
  },
  {
    path: /activeComparablesAnalysis\.(nextActions\[\]|confidenceLabel|scopeLabel|decisionImpact)$/,
    why: "renvoie à des écrans du site",
  },
  { path: /activeComparablesAnalysis\.summary$/, why: "les biens repérés sont dans leur tableau" },
  {
    path: /activeComparablesAnalysis\.items\[\]\.(department|reasons\[\])$/,
    why: "la lecture en un mot est dans le tableau",
  },
  {
    path: /renovationAnalysis\.nextActions\[\]$/,
    why: "remplacé par la réserve sous le plafond, ou par le budget travaux imprimé",
    when: (value) => /^(Tester le plafond avec|Comparer votre budget travaux à) /.test(value),
  },
  {
    path: /^trace\.entries\[\]\.url$/,
    why: "chemin interne du site, sans effet dans un fichier",
    when: (value) => value.startsWith("/"),
  },

  // Enregistré pour d'autres écrans, jamais imprimé dans ce PDF.
  {
    path: /^analysis\.(?!streetFacade)\w+\.(limitations\[\]|disclaimer)$/,
    why: "limites propres à une analyse ; celles du rapport sont imprimées",
  },
  { path: /^trace\.entries\[\]\.(detail|limitation)$/, why: "détail de la source" },
  { path: /marketComparablesAnalysis\.surfaceWindowLabel$/, why: "réglage de la comparaison" },
  {
    path: /urbanPlanningAnalysis\.(summary|confidenceLabel|decisionImpact)$/,
    why: "règles et contrôles imprimés un par un",
  },
  { path: /renovationAnalysis\.priorityLabel$/, why: "budget et consignes imprimés" },
  { path: /audienceReadinessAnalysis\.decisionImpact$/, why: "phrase générale sur la préparation" },
  { path: /checklist\[\]\.source$/, why: "nom de l'analyse d'où vient le point" },
  {
    path: /opportunity\.(summary|label|scoreFactors\[\]\.\w+|rentabilityScore\.(label|factors\[\]\.\w+))$/,
    why: "détail des scores",
  },
  {
    path: /^ceiling\.(projectLabel|profileLabel)$/,
    why: "imprimé avec un scénario personnel",
  },
];

/** Autres noms d'un sujet du tableau, sans rien de plus à dire. */
const SUBJECT_ALIASES: readonly string[] = [
  "Audience",
  "Date d'audience",
  "Conditions de vente",
  "Diagnostics techniques",
  "Frais particuliers",
  "Occupation à confirmer",
  "Points juridiques",
  "Procédure de saisie",
  "Travaux à chiffrer",
  "Visite ou accès au bien",
];

const flat = (text: string) =>
  normalizeText(text.replaceAll(" · ", ", ").replace(/ ([:;%€])/g, "$1")).replace(/\.+$/, "");
/** Champs qui portent une clé ou un code, jamais imprimés : les autres textes sont tous contrôlés. */
const CODE_FIELDS = new RegExp(
  `\\.(${[
    "key|kind|status|id|type|origin|sourceField|project|scenario|regime|taxRegime",
    "confidence|priority|urgency|impactLevel|renovationPriority|budgetLevel",
    "comparableMode|locationQuality|rentSource|surfaceKind",
    "legalFramework|venueType|venueVerificationStatus",
    "dpe\\.source|items\\[\\]\\.propertyType",
    // Contrôlées en toutes lettres avec les montants.
    "(retainedComparables|addressHistory)\\[\\]\\.date",
  ].join("|")})$`,
);

function savedTexts(value: unknown, path: string, parent: Record<string, unknown> = {}): Saved[] {
  if (typeof value === "string")
    return !value || CODE_FIELDS.test(path) ? [] : [{ path, value, parent }];
  if (Array.isArray(value)) return value.flatMap((item) => savedTexts(item, `${path}[]`, parent));
  const record = asRecord(value);
  return Object.entries(record).flatMap(([key, item]) =>
    savedTexts(item, `${path}.${key}`, record),
  );
}
type Saved = { path: string; value: string; parent: Record<string, unknown> };

function readCase(name: ReportCaseName) {
  const { report, plan, regimes, door } = buildReportCase(name);
  const reading = readReport(report, plan, regimes, door);
  const lines = pdfBlockLines(reportDocument(report, plan, regimes, door).blocks);
  const saved = [
    ...savedTexts(reading.sale, "sale"),
    ...savedTexts(reading.analysis, "analysis"),
    ...savedTexts(reading.ceiling, "ceiling"),
    ...savedTexts(reading.traceability, "trace"),
  ];
  const text = lines.map(flat).join(" | ");
  return {
    reading,
    lines,
    text,
    missing: saved.filter(({ value }) => !text.includes(flat(value))),
  };
}

const omissionOf = ({ path, value, parent }: Saved) =>
  OMITTED.find((omission) => omission.path.test(path) && (omission.when?.(value, parent) ?? true));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(REPORT_DATE), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("rien ne se perd entre le rapport enregistré et son PDF", () => {
  it.each(REPORT_CASE_NAMES)("textes : %s", (name) => {
    const lost = readCase(name).missing.filter((saved) => !omissionOf(saved));
    expect(lost.map(({ path, value }) => `${path} : ${value}`)).toEqual([]);
  });

  it.each(REPORT_CASE_NAMES)("chaque signal du résumé d'occupation : %s", (name) => {
    const { reading, text } = readCase(name);
    const summary = textValue(asRecord(reading.analysis.occupancyAnalysis).summary) ?? "";
    const signals = summary
      .replace(/\.$/, "")
      .split(" · ")
      .filter((part) => part && !/^\d+ indices?$/.test(part));
    expect(signals.filter((signal) => !text.includes(flat(signal)))).toEqual([]);
  });

  it("chaque omission annoncée sert encore", () => {
    const used = new Set(
      REPORT_CASE_NAMES.flatMap((name) => readCase(name).missing.map(omissionOf)),
    );
    expect(OMITTED.filter((omission) => !used.has(omission)).map(({ path }) => path)).toEqual([]);
  });

  it.each(REPORT_CASE_NAMES)("montants, surfaces et dates : %s", (name) => {
    const { reading, text } = readCase(name);
    const { sale, analysis, opportunity, ceiling } = reading;
    const costs = asRecord(opportunity.acquisitionCosts);
    const estimate = asRecord(analysis.valueEstimate);
    const comparables = asRecord(analysis.marketComparablesAnalysis);
    const rental = asRecord(ceiling.personalRentalScenario);
    const sold = [
      ...records(comparables.retainedComparables),
      ...records(comparables.addressHistory),
    ];
    const active = records(asRecord(analysis.activeComparablesAnalysis).items);
    const written = <T>(values: unknown[], format: (value: number) => T) =>
      values.flatMap((value) => {
        const number = numberValue(value);
        return number ? [format(Math.abs(number))] : [];
      });
    const expected = [
      ...written(
        [
          sale.startingPrice,
          ceiling.maxBid,
          ceiling.targetTotalCost,
          ...records(ceiling.steps).map(({ amount }) => amount),
          opportunity.estimatedMarketValue,
          opportunity.estimatedMarketLow,
          opportunity.estimatedMarketHigh,
          costs.acquisitionFeesTotal,
          costs.totalCost,
          asRecord(asRecord(analysis.auctionCostAnalysis).consignation).amountEur,
          asRecord(asRecord(analysis.renovationAnalysis).budgetRange).lowEur,
          asRecord(asRecord(analysis.renovationAnalysis).budgetRange).highEur,
          asRecord(rental.inputs).acquisitionCost,
          asRecord(rental.inputs).monthlyRent,
          asRecord(rental.inputs).monthlyDebtService,
          asRecord(rental.result).annualOperatingIncome,
          asRecord(rental.result).monthlyCashFlow,
          ...sold.map(({ totalPriceEur }) => totalPriceEur),
          ...active.map(({ startingPriceEur }) => startingPriceEur),
        ],
        formatPrice,
      ),
      ...written(
        [
          estimate.medianPricePerM2,
          estimate.p25PricePerM2,
          estimate.p75PricePerM2,
          ...[...sold, ...active].map(({ pricePerM2 }) => pricePerM2),
        ],
        formatPricePerM2,
      ),
      ...written(
        [sale.surface, ...[...sold, ...active].map(({ surfaceM2 }) => surfaceM2)],
        formatSurface,
      ),
      ...[sale.saleDate, ...sold.map(({ date }) => date), ...active.map(({ saleDate }) => saleDate)]
        .flatMap((date) => textValue(date) ?? [])
        .map((date) => formatDate(date)),
    ].flatMap((value) => (value ? [flat(value)] : []));
    expect(expected.filter((value) => !text.includes(value))).toEqual([]);
  });

  it.each(REPORT_CASE_NAMES)("limites et avertissement mot pour mot, une fois : %s", (name) => {
    const { reading, lines } = readCase(name);
    const { limitations, complianceNotice } = reading.traceability;
    for (const limitation of Array.isArray(limitations) ? limitations : []) {
      if (String(limitation).startsWith("Le score d’opportunité ")) continue;
      expect(lines.filter((line) => line === `- ${limitation}`)).toHaveLength(1);
    }
    const notice = textValue(complianceNotice);
    if (notice) expect(lines.filter((line) => line === notice)).toHaveLength(1);
  });
});
