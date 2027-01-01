import { affirmed, asShown, excerpt, normalizeText, type FoundItem } from "@/lib/analysis-text";
import type { AuctionSale, SaleDocumentRich, SaleRisk } from "@/lib/types";
import { dedupeStrings } from "@/lib/dedupe-strings";
import { cleanTextDeep as cleanText } from "@/lib/clean-text";
import { shownDocuments } from "@/lib/document-file-name";
import { knownDocumentTypeLabel } from "@/lib/format/documents";
import { matchesAnyPattern as matches } from "@/lib/analysis-text";
import {
  collectSaleTextCandidates,
  shownCandidate,
  type SaleTextCandidate,
} from "@/lib/sale-text-candidates";

type UrbanPlanningSignalKind =
  | "zoning"
  | "permit"
  | "servitude"
  | "coownership"
  | "usage"
  | "public_record";

type UrbanPlanningPriority = "high" | "medium" | "low";

export type UrbanPlanningItem = {
  key: string;
  kind: UrbanPlanningSignalKind;
  label: string;
  priority: UrbanPlanningPriority;
  status: "documented" | "to_verify" | "missing";
  source: string;
  detail: string;
  action: string;
};

export type StructuredUrbanPlanningSignal = {
  signalKey: string;
  signalKind: UrbanPlanningSignalKind;
  label: string | null;
  status: "documented" | "to_verify";
  priority: UrbanPlanningPriority | null;
  sourceName: string | null;
  sourceKind: string | null;
  documentUrl: string | null;
  documentLabel: string | null;
  documentType: string | null;
  pageNumber: number | null;
  excerpt: string | null;
  action: string | null;
  confidence: number | null;
  updatedAt?: string | null;
};

export type UrbanPlanningAnalysis = {
  available: boolean;
  status: "documented" | "source_signals" | "missing";
  confidence: "high" | "medium" | "low";
  confidenceLabel: string;
  items: UrbanPlanningItem[];
  missingChecks: string[];
  summary: string;
  decisionImpact: string;
  nextActions: string[];
  limitations: string[];
};

type SignalDefinition = {
  kind: UrbanPlanningSignalKind;
  label: string;
  priority: UrbanPlanningPriority;
  patterns: RegExp[];
  action: string;
};

/** « Servitudes : néant », « copropriete: non » : le mot est là pour dire qu'il n'y en a pas. */
const NONE_DECLARED =
  "(?! ?: ?(?:(?:neant|false)\\b|(?:non|aucune?|sans objet)(?: ?(?:[.,;()]|$)| (?:connue?|signalee?|declaree?)s?\\b)))";
/** Un accès qui décrit le confort du bien, sauf s'il passe « par » quelque chose. */
const PLAIN_ACCESS =
  "(?! (?:securise|direct|facile|rapide|immediat|pmr|handicapes?|internet|(?:au|aux|a la|a l) (?:jardins?|terrasses?|balcons?|piscine))\\b(?![^.;]{0,60}\\bpar\\b))";

const SIGNAL_DEFINITIONS: SignalDefinition[] = [
  {
    kind: "zoning",
    label: "Urbanisme / PLU",
    priority: "medium",
    patterns: [
      /\bplu\b/i,
      /\burbanisme\b/i,
      /\bzonage\b/i,
      /\bzone\s+(?:urbaine|agricole|naturelle|inondable|constructible)\b/i,
      /\bplan local d urbanisme\b/i,
      /\bpreemption\b/i,
      /\bpréemption\b/i,
    ],
    action: "Contrôler le zonage, les droits de préemption et les contraintes d'usage.",
  },
  {
    kind: "permit",
    label: "Permis et autorisations",
    priority: "medium",
    patterns: [
      /\bpermis\b/i,
      /\bdeclaration prealable\b/i,
      /\bdéclaration préalable\b/i,
      /\bautorisation(?:s)? de travaux\b/i,
      /\bconformite\b/i,
      /\bconformité\b/i,
      /\bregularisation\b/i,
      /\brégularisation\b/i,
    ],
    action: "Vérifier les autorisations, déclarations préalables et conformité des travaux.",
  },
  {
    kind: "servitude",
    label: "Servitudes et accès",
    priority: "high",
    patterns: [
      affirmed(new RegExp(`\\bservitudes?\\b${NONE_DECLARED}`)),
      /\bdroit de passage\b/,
      new RegExp(`\\bacces\\b${PLAIN_ACCESS}`),
      affirmed(/\bmitoyennete\b/),
      affirmed(/\bindivision\b/),
      affirmed(/\benclave\b/),
    ],
    action: "Qualifier l'impact sur l'accès, l'usage, les travaux et la revente.",
  },
  {
    kind: "coownership",
    label: "Copropriété",
    priority: "medium",
    patterns: [
      affirmed(new RegExp(`\\bcopropriete\\b${NONE_DECLARED}`)),
      /\breglement de copro\b/,
      // Les charges d'un loyer et le cahier des charges ne sont pas celles d'une copropriété.
      affirmed(
        /(?<!\b(?:cahiers? des|libres? de(?: toutes)?) )\bcharges\b(?! (?:comprises?|incluses?|recuperables|locatives)\b)/,
      ),
      /\bsyndic\b/,
      /\btantiemes?\b/,
      /\bassemblee generale\b/,
    ],
    action: "Relire règlement, charges, travaux votés, tantièmes et impayés éventuels.",
  },
  {
    kind: "usage",
    label: "Usage et destination",
    priority: "medium",
    patterns: [
      /\bdestination\b/i,
      /\busage\b/i,
      /\bhabitation\b/i,
      /\bcommercial\b/i,
      /\bprofessionnel\b/i,
      /\bchangement d usage\b/i,
      /\bchangement de destination\b/i,
    ],
    action: "Confirmer que l'usage envisagé est compatible avec les pièces et règles locales.",
  },
  {
    kind: "public_record",
    label: "Pièces publiques",
    priority: "low",
    patterns: [
      /\bcadastre\b/i,
      /\bplan cadastral\b/i,
      /\bgeoportail\b/i,
      /\bgéoportail\b/i,
      /\bregistre\b/i,
    ],
    action: "Recouper les pièces publiques avec le cahier des conditions et le cadastre.",
  },
];

export function buildUrbanPlanningAnalysis({
  sale,
  documents,
  risks,
  structuredSignals = [],
}: {
  sale: AuctionSale;
  documents: SaleDocumentRich[];
  risks: SaleRisk[];
  structuredSignals?: StructuredUrbanPlanningSignal[];
}): UrbanPlanningAnalysis {
  const candidates = collectTextCandidates({ sale, documents, risks });
  const structuredItems = structuredSignalItems(structuredSignals);
  const detectedItems = SIGNAL_DEFINITIONS.flatMap((definition) =>
    itemsForDefinition(definition, candidates),
  );
  const documentItems = documentEvidenceItems(documents);
  const items = dedupeItems([...structuredItems, ...detectedItems, ...documentItems])
    .slice(0, 12)
    .map(asShown);
  const missingChecks = missingChecksForItems(items);
  const status = resolveStatus(items);
  const confidence = resolveConfidence(status);

  return {
    available: items.length > 0,
    status,
    confidence,
    confidenceLabel: confidenceLabel(status),
    items,
    missingChecks,
    summary: summary({ items, missingChecks }),
    decisionImpact: decisionImpact(status),
    nextActions: nextActions({ items, missingChecks }),
    limitations: [
      "L'analyse détecte des signaux urbanisme/permis dans les sources collectées ; elle ne remplace pas une consultation PLU ou notariale.",
      "Les servitudes, autorisations et règles de copropriété doivent être confirmées dans les pièces officielles avant enchère.",
    ],
  };
}

export function isPrimaryUrbanPlanningSignal(signal: StructuredUrbanPlanningSignal): boolean {
  if (["llm", "score_factor", "risk"].includes(signal.sourceKind ?? "")) return false;
  return !/(?:asset_normalization|score_factors|investment_analysis|investment_summary|llm_display_description|about_description)(?:\b|\[)/i.test(
    signal.excerpt ?? "",
  );
}

function structuredSignalItems(signals: StructuredUrbanPlanningSignal[]): UrbanPlanningItem[] {
  return signals.filter(isPrimaryUrbanPlanningSignal).map((signal): UrbanPlanningItem => {
    const definition = SIGNAL_DEFINITIONS.find((item) => item.kind === signal.signalKind);
    const source =
      cleanText(signal.sourceName) ?? cleanText(signal.documentLabel) ?? "Signal structuré";
    const page = typeof signal.pageNumber === "number" ? ` · page ${signal.pageNumber}` : "";
    return {
      key: `structured_${signal.signalKey}`,
      kind: signal.signalKind,
      label: cleanText(signal.label) ?? definition?.label ?? "Signal urbanisme",
      priority: signal.priority ?? definition?.priority ?? "medium",
      status: signal.status,
      source: `${source}${page}`,
      detail:
        cleanText(signal.excerpt) ??
        cleanText(signal.documentLabel) ??
        knownDocumentTypeLabel(signal.documentType) ??
        definition?.label ??
        "Signal urbanisme structuré",
      action:
        cleanText(signal.action) ??
        definition?.action ??
        "Contrôler le point dans les pièces officielles.",
    };
  });
}

function itemsForDefinition(
  definition: SignalDefinition,
  candidates: SaleTextCandidate[],
): FoundItem<UrbanPlanningItem>[] {
  return candidates
    .filter((candidate) => matches(definition, candidate.text))
    .slice(0, 3)
    .map((candidate, index) => {
      const { excerpt: detail, source } = shownCandidate(candidate, (sentence) =>
        matches(definition, sentence),
      );
      return {
        key: `${definition.kind}_${index}_${candidate.source}`,
        kind: definition.kind,
        label: definition.label,
        priority: definition.priority,
        status: "to_verify",
        source: candidate.source,
        detail: excerpt(candidate.text),
        action: definition.action,
        shown: { detail, source },
      };
    });
}

function documentEvidenceItems(documents: SaleDocumentRich[]): FoundItem<UrbanPlanningItem>[] {
  return documents
    .map((document): FoundItem<UrbanPlanningItem> | null => {
      const text = `${document.type ?? ""} ${document.document_type ?? ""} ${document.label ?? ""}`;
      const definition = SIGNAL_DEFINITIONS.find((item) => matches(item, text));
      if (!definition) return null;
      return {
        key: `document_${definition.kind}_${document.label ?? document.type ?? ""}`,
        kind: definition.kind,
        label: definition.label,
        priority: definition.priority,
        status: "to_verify",
        source: "Pièces du dossier",
        detail: document.label ?? document.type ?? definition.label,
        shown: { detail: shownDocuments([document])[0].label },
        action: definition.action,
      };
    })
    .filter((item): item is FoundItem<UrbanPlanningItem> => Boolean(item));
}

function resolveStatus(items: UrbanPlanningItem[]): UrbanPlanningAnalysis["status"] {
  if (items.some((item) => item.status === "documented")) return "documented";
  if (items.length) return "source_signals";
  return "missing";
}

function resolveConfidence(
  status: UrbanPlanningAnalysis["status"],
): UrbanPlanningAnalysis["confidence"] {
  // A number of mentions is not independent corroboration.
  if (status === "documented") return "medium";
  return "low";
}

function confidenceLabel(status: UrbanPlanningAnalysis["status"]): string {
  if (status === "documented") return "Pièce urbanisme ou contrainte repérée";
  if (status === "source_signals") return "Signaux urbanisme à confirmer";
  return "Urbanisme, permis et servitudes non qualifiés";
}

function missingChecksForItems(items: UrbanPlanningItem[]): string[] {
  const kinds = new Set(items.map((item) => item.kind));
  const missing: string[] = [];
  if (!kinds.has("zoning")) missing.push("Zonage PLU ou règles locales");
  if (!kinds.has("permit")) missing.push("Permis, autorisations ou conformité des travaux");
  if (!kinds.has("servitude")) missing.push("Servitudes, accès et droits de passage");
  if (!kinds.has("coownership")) missing.push("Règlement de copropriété, charges et travaux votés");
  return missing.slice(0, 5);
}

function summary({
  items,
  missingChecks,
}: {
  items: UrbanPlanningItem[];
  missingChecks: string[];
}): string {
  if (!items.length) {
    return "Urbanisme, permis, servitudes et copropriété à vérifier dans les pièces.";
  }
  const labels = [...new Set(items.map((item) => item.label))].slice(0, 4);
  const familyLabel = labels.length > 1 ? "familles repérées" : "famille repérée";
  const suffix = missingChecks.length
    ? ` · ${missingChecks.length} contrôle${missingChecks.length > 1 ? "s" : ""} manquant${missingChecks.length > 1 ? "s" : ""}`
    : "";
  return `${labels.length} ${familyLabel} : ${labels.join(", ")}${suffix}.`;
}

function decisionImpact(status: UrbanPlanningAnalysis["status"]): string {
  if (status === "documented") {
    return "Transformer les contraintes repérées en impact sur usage, travaux, délai ou revente avant de figer le plafond.";
  }
  if (status === "source_signals") {
    return "Les signaux doivent être confirmés dans les pièces officielles avant d'influencer la stratégie d'enchère.";
  }
  return "Prévoir une réserve tant que zonage, permis, servitudes et copropriété ne sont pas qualifiés.";
}

function nextActions({
  items,
  missingChecks,
}: {
  items: UrbanPlanningItem[];
  missingChecks: string[];
}): string[] {
  const actions = [
    ...items.filter((item) => item.priority === "high").map((item) => item.action),
    ...items.filter((item) => item.priority === "medium").map((item) => item.action),
    ...missingChecks.map((check) => `Contrôler : ${check}.`),
  ];
  if (!actions.length) actions.push("Récupérer les pièces urbanisme, copropriété et cadastre.");
  return dedupeStrings(actions).slice(0, 6);
}

function collectTextCandidates({
  sale,
  documents,
  risks,
}: {
  sale: AuctionSale;
  documents: SaleDocumentRich[];
  risks: SaleRisk[];
}): SaleTextCandidate[] {
  return collectSaleTextCandidates(sale, {
    descriptions: "one",
    sourceFields: isDedicatedSourceField,
    documents,
    risks,
    riskOptions: { withType: true },
  }).filter((candidate) =>
    SIGNAL_DEFINITIONS.some((definition) => matches(definition, candidate.text)),
  );
}

function isDedicatedSourceField({ path }: { path: string }): boolean {
  return (
    !/(?:^|\.)(?:page_text|description|sale_procedure|related|similar|autres_annonces)(?:$|\.|\[)/i.test(
      path,
    ) &&
    /plu|urbanisme|zoning|zonage|permit|permis|servitude|coownership|copropriete|copropriété|usage|cadastre/i.test(
      path,
    )
  );
}

function dedupeItems(items: FoundItem<UrbanPlanningItem>[]): FoundItem<UrbanPlanningItem>[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.kind}-${normalizeText(item.detail)}-${item.source}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
