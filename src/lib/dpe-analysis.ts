import {
  ademeGapNotice,
  extractDpe,
  dpeClassFromText,
  type DpeClass,
  type DpeSource,
  type StructuredDpeDiagnostic,
} from "@/lib/dpe";
import type { AuctionSale } from "@/lib/types";
import { asShown, excerpt, type FoundItem } from "@/lib/analysis-text";
import { cleanText } from "@/lib/clean-text";
import { counted } from "@/lib/format/counted";
import {
  collectSaleTextCandidates,
  shownCandidate,
  type SaleTextCandidate,
} from "@/lib/sale-text-candidates";

type DpeImpactLevel = "positive" | "neutral" | "watch" | "risk" | "unknown";

type DpeEvidence = {
  label: string;
  source: string;
  excerpt: string;
  sourceField?: string;
};

export type DpeAnalysis = {
  available: boolean;
  class: DpeClass | null;
  gesClass: DpeClass | null;
  label: string;
  source: DpeSource | null;
  status: "known" | "document_to_read" | "risk_evidence" | "missing";
  confidence: "high" | "medium" | "low";
  confidenceLabel: string;
  diagnostic: StructuredDpeDiagnostic | null;
  /** Phrase de `extractDpe` : DPE ADEME rapproché par adresse, ou écart avec l'annonce. */
  notice: string | null;
  impactLevel: DpeImpactLevel;
  impactLabel: string;
  renovationPriority: "low" | "medium" | "high" | "unknown";
  evidence: DpeEvidence[];
  summary: string;
  nextActions: string[];
  limitations: string[];
};

const IMPACT_WORDS: Record<DpeImpactLevel, string> = {
  positive: "favorable",
  neutral: "neutre",
  watch: "à surveiller",
  risk: "défavorable",
  unknown: "à qualifier",
};

const DPE_CONTEXT =
  /dpe|diagnostic|classe energie|classe energetique|énergie|energie|amiante|plomb|termite|gaz|electricite|électricité|ventilation|isolation/i;

export function buildDpeAnalysis(
  sale: AuctionSale,
  diagnostics: StructuredDpeDiagnostic[] = [],
  piecesClass: DpeClass | null = null,
): DpeAnalysis {
  const fields = diagnosticTexts(sale, {
    sourceFields: ({ path, value }) =>
      DPE_CONTEXT.test(path) || DPE_CONTEXT.test(cleanText(value) ?? ""),
  });
  const documents = diagnosticTexts(sale, { documents: sale.documents_rich });
  // L'extrait d'un risque peut citer l'échelle, une règle ou un autre logement : jamais lu pour la classe.
  const risks = diagnosticTexts(sale, { risks: sale.risks });
  const fileClass = classOf([...fields, ...documents]);
  const withAdeme = extractDpe(sale, diagnostics, piecesClass);
  // Une classe écrite dans le dossier passe, elle aussi, devant celle rapprochée de la base ADEME.
  const extracted = fileClass && withAdeme.source === "ademe" ? extractDpe(sale) : withAdeme;
  const evidence = collectEvidence({ extracted, stated: [...fields, ...documents], risks });
  const dpeClass = extracted.class ?? fileClass;
  const source =
    extracted.class || !fileClass
      ? extracted.source
      : classOf(fields)
        ? "source_blocks"
        : "documents";
  const isStructured = extracted.class != null && extracted.source === "source_blocks";
  const status = resolveStatus({ dpeClass, extractedSource: extracted.source, evidence });
  const impactLevel = impactLevelForClass(dpeClass);
  const renovationPriority = renovationPriorityForClass(dpeClass);

  return {
    available: status !== "missing",
    class: dpeClass,
    gesClass: extracted.diagnostic?.gesClass ?? null,
    label: dpeClass ? `DPE ${dpeClass}` : (extracted.label ?? "DPE à rechercher"),
    source,
    status,
    diagnostic: extracted.diagnostic,
    notice:
      fileClass && withAdeme.source === "ademe"
        ? ademeGapNotice("text", fileClass, withAdeme.class)
        : extracted.notice,
    confidence: confidenceForStatus(status, isStructured),
    confidenceLabel: confidenceLabel(status, isStructured),
    impactLevel,
    impactLabel: impactLabel({ dpeClass, impactLevel }),
    renovationPriority,
    evidence,
    summary: summary({ dpeClass, status, impactLevel, evidence }),
    nextActions: nextActions({ dpeClass, status, renovationPriority }),
    limitations: limitations(status),
  };
}

function resolveStatus({
  dpeClass,
  extractedSource,
  evidence,
}: {
  dpeClass: DpeClass | null;
  extractedSource: DpeSource | null;
  evidence: DpeEvidence[];
}): DpeAnalysis["status"] {
  if (dpeClass) return "known";
  if (extractedSource === "documents") return "document_to_read";
  if (evidence.length) return "risk_evidence";
  return "missing";
}

function confidenceForStatus(
  status: DpeAnalysis["status"],
  isStructured: boolean,
): DpeAnalysis["confidence"] {
  if (status !== "known") return "low";
  return isStructured ? "high" : "medium";
}

function confidenceLabel(status: DpeAnalysis["status"], isStructured: boolean): string {
  if (status === "known")
    return isStructured ? "Classe DPE structurée" : "Classe DPE détectée à confirmer";
  if (status === "document_to_read") return "Diagnostic repéré, classe à lire";
  if (status === "risk_evidence") return "Indice diagnostic dans les preuves";
  return "DPE non identifié";
}

function impactLevelForClass(dpeClass: DpeClass | null): DpeImpactLevel {
  if (!dpeClass) return "unknown";
  if (dpeClass === "A" || dpeClass === "B") return "positive";
  if (dpeClass === "C" || dpeClass === "D") return "neutral";
  if (dpeClass === "E") return "watch";
  return "risk";
}

function renovationPriorityForClass(dpeClass: DpeClass | null): DpeAnalysis["renovationPriority"] {
  if (!dpeClass) return "unknown";
  if (dpeClass === "A" || dpeClass === "B" || dpeClass === "C") return "low";
  if (dpeClass === "D" || dpeClass === "E") return "medium";
  return "high";
}

function impactLabel({
  dpeClass,
  impactLevel,
}: {
  dpeClass: DpeClass | null;
  impactLevel: DpeImpactLevel;
}): string {
  if (!dpeClass) return "Impact énergétique à qualifier.";
  if (impactLevel === "positive") return "Signal énergétique favorable à préserver.";
  if (impactLevel === "neutral") return "Signal énergétique exploitable, travaux à calibrer.";
  if (impactLevel === "watch") return "Point de vigilance énergétique à chiffrer.";
  return "Risque énergétique fort à transformer en budget et calendrier.";
}

function summary({
  dpeClass,
  status,
  impactLevel,
  evidence,
}: {
  dpeClass: DpeClass | null;
  status: DpeAnalysis["status"];
  impactLevel: DpeImpactLevel;
  evidence: DpeEvidence[];
}): string {
  if (dpeClass) {
    return dpeSummary(dpeClass, impactLevel, evidence.length);
  }
  if (status === "document_to_read") return "Diagnostic repéré dans les pièces, classe DPE à lire.";
  if (status === "risk_evidence") return "Indice diagnostic ou énergie détecté dans les preuves.";
  return "DPE et diagnostics à rechercher ou confirmer.";
}

export function isDpeImpactLevel(value: string): value is DpeImpactLevel {
  return Object.hasOwn(IMPACT_WORDS, value);
}

/** La phrase d'une classe connue, reprise pour un rapport enregistré avec le code de l'impact. */
export function dpeSummary(dpeClass: string, impact: DpeImpactLevel, clues: number): string {
  return `DPE ${dpeClass} · impact énergétique ${IMPACT_WORDS[impact]} · ${counted(clues, "indice")} dans les sources.`;
}

function nextActions({
  dpeClass,
  status,
  renovationPriority,
}: {
  dpeClass: DpeClass | null;
  status: DpeAnalysis["status"];
  renovationPriority: DpeAnalysis["renovationPriority"];
}): string[] {
  const actions: string[] = [];
  if (dpeClass) {
    actions.push(`Vérifier la classe DPE ${dpeClass} dans le diagnostic complet et sa date.`);
  } else if (status === "document_to_read") {
    actions.push("Ouvrir le diagnostic technique repéré pour extraire la classe DPE.");
  } else {
    actions.push("Rechercher DPE, amiante, plomb, termites, gaz et électricité dans les pièces.");
  }
  if (renovationPriority === "high") {
    actions.push(
      "Chiffrer un scénario de rénovation énergétique avant de fixer l’enchère plafond.",
    );
  } else if (renovationPriority === "medium") {
    actions.push("Prévoir une enveloppe de travaux ou d'amélioration énergétique dans le plafond.");
  }
  actions.push("Comparer le DPE avec les risques travaux et le budget de remise en état.");
  return actions.slice(0, 4);
}

function limitations(status: DpeAnalysis["status"]): string[] {
  const items = [
    "Le DPE doit être relu dans le diagnostic complet : la classe seule ne suffit pas à chiffrer les travaux.",
    "Les diagnostics techniques peuvent être anciens, partiels ou incomplets dans les sources collectées.",
  ];
  if (status !== "known") {
    items.unshift("La classe DPE n'est pas encore structurée dans les données du rapport.");
  }
  return items;
}

function collectEvidence({
  extracted,
  stated,
  risks,
}: {
  extracted: ReturnType<typeof extractDpe>;
  stated: SaleTextCandidate[];
  risks: SaleTextCandidate[];
}): DpeEvidence[] {
  const evidence: FoundItem<DpeEvidence>[] = [];
  if (extracted.source) {
    evidence.push({
      label: extracted.label ?? "DPE repéré",
      source:
        extracted.source === "ademe"
          ? "ADEME DPE Open Data"
          : extracted.source === "source_blocks"
            ? "Données source"
            : "Pièces du dossier",
      excerpt:
        extracted.source === "ademe" && extracted.diagnostic?.diagnosticNumber
          ? `Diagnostic ${extracted.diagnostic.diagnosticNumber} · DPE ${extracted.class}`
          : (extracted.label ?? "Diagnostic énergétique à confirmer"),
    });
  }
  const clues = [
    ...stated.map((candidate) => ({ candidate, dpeClass: dpeClassFromText(candidate.text) })),
    ...risks.map((candidate) => ({ candidate, dpeClass: null })),
  ];
  for (const { candidate, dpeClass } of clues) {
    evidence.push({
      label: dpeClass ? `DPE ${dpeClass}` : "Indice diagnostic",
      source: candidate.source,
      excerpt: excerpt(candidate.field ? (cleanText(candidate.field.value) ?? "") : candidate.text),
      shown: shownCandidate(candidate, (sentence) => DPE_CONTEXT.test(sentence)),
      ...(candidate.field ? { sourceField: candidate.field.path } : {}),
    });
  }
  return dedupeEvidence(evidence).slice(0, 8).map(asShown);
}

function diagnosticTexts(
  sale: AuctionSale,
  sources: Parameters<typeof collectSaleTextCandidates>[1],
): SaleTextCandidate[] {
  return collectSaleTextCandidates(sale, sources).filter(({ text }) => DPE_CONTEXT.test(text));
}

function classOf(texts: SaleTextCandidate[]): DpeClass | null {
  return dpeClassFromText(texts.map(({ text }) => text).join("\n"));
}

function dedupeEvidence(evidence: FoundItem<DpeEvidence>[]): FoundItem<DpeEvidence>[] {
  const seen = new Set<string>();
  return evidence.filter((item) => {
    const key = `${item.label}-${item.source}-${item.excerpt}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
