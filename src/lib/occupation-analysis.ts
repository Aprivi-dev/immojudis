import { occupancyLabel } from "@/lib/format";
import { counted } from "@/lib/format/counted";
import { listingOccupation } from "@/lib/listing-evidence";
import { LEASE } from "@/lib/lease-mention";
import { readOccupancy, type OccupancyReading } from "@/lib/occupancy-reading";
import { occupancyClass, occupancyDetail, type OccupancyClass } from "@/lib/occupancy-status";
import type { AuctionSale } from "@/lib/types";
import {
  asShown,
  dedupeEvidence,
  excerpt,
  normalizeText,
  type FoundItem,
} from "@/lib/analysis-text";
import { cleanText } from "@/lib/clean-text";
import {
  collectSaleTextCandidates,
  shownCandidate,
  type SaleTextCandidate,
} from "@/lib/sale-text-candidates";

type OccupancyStatusKind = "free" | "occupied" | "rented" | "to_confirm" | "conflicting";

type OccupancyEvidence = {
  status: Exclude<OccupancyStatusKind, "conflicting">;
  label: string;
  excerpt: string;
  source: string;
};

export type OccupancyAnalysis = {
  available: boolean;
  status: OccupancyStatusKind;
  label: string;
  confidence: "high" | "medium" | "low";
  confidenceLabel: string;
  hasLeaseSignal: boolean;
  hasEvictionSignal: boolean;
  evidence: OccupancyEvidence[];
  sources: string[];
  summary: string;
  decisionImpact: string;
  nextActions: string[];
  limitations: string[];
};

const OCCUPANCY_KEY =
  /occup|occupation|occupancy|bail|locataire|locative|tenant|rented|lease|vacant|libre/i;

/** Pièce du dossier qui est un bail : son type (`bail`) ou son libellé (« Bail commercial du… »). */
const LEASE_DOCUMENT = new RegExp(String.raw`^(?:contrat\s+de\s+)?${LEASE}\b`);

export function buildOccupancyAnalysis(sale: AuctionSale): OccupancyAnalysis {
  const readings = collectReadings(sale);
  const fieldEvidence = evidenceFromOccupancyStatus(sale.occupancy_status);
  const textEvidence = [
    ...collectTextEvidence(readings),
    ...leaseDocumentEvidence(sale.documents_rich),
  ];
  const allEvidence = dedupeEvidence([...fieldEvidence, ...textEvidence]);
  // Keep each distinct status visible, including contradictions found after the display cap.
  const seenStatuses = new Set<OccupancyEvidence["status"]>();
  const firstByStatus = allEvidence.filter((item) => {
    if (seenStatuses.has(item.status)) return false;
    seenStatuses.add(item.status);
    return true;
  });
  const foundEvidence = [
    ...firstByStatus,
    ...allEvidence.filter((item) => !firstByStatus.includes(item)),
  ].slice(0, 8);
  const evidence = foundEvidence.map(asShown);
  const atConstat = listingOccupation(sale) === "Inoccupé au constat";
  const withoutLease =
    occupancyDetail(sale.occupancy_status) !== null ||
    readings.some(({ reading }) => reading.withoutLease);
  const resolvedStatus = resolveStatus(allEvidence, withoutLease);
  const doubtful = atConstat || readings.some(({ reading }) => reading.reported);
  const status = doubtful && resolvedStatus === "free" ? "to_confirm" : resolvedStatus;
  const sources = [...new Set(evidence.map((item) => item.source))].slice(0, 8);
  const hasLeaseSignal =
    evidence.some((item) => item.status === "rented") ||
    readings.some(({ reading }) => reading.leaseSignal);
  const hasEvictionSignal = readings.some(({ reading }) => reading.evictionSignal);
  const confidence = resolveConfidence({ status, evidence: foundEvidence, fieldEvidence });

  return {
    available: status !== "to_confirm" || evidence.length > 0,
    status,
    label: atConstat && status === "to_confirm" ? "Inoccupé au constat" : statusLabel(status),
    confidence,
    confidenceLabel: confidenceLabel({ status, confidence }),
    hasLeaseSignal,
    hasEvictionSignal,
    evidence,
    sources,
    summary:
      atConstat && status === "to_confirm"
        ? "Inoccupé au constat. La disponibilité actuelle reste à confirmer."
        : summary({ status, evidence, hasLeaseSignal, hasEvictionSignal }),
    decisionImpact: decisionImpact({ status, hasLeaseSignal, hasEvictionSignal }),
    nextActions: nextActions({ status, hasLeaseSignal, hasEvictionSignal }),
    limitations: limitations(status, sources),
  };
}

const FIELD_STATUS_BY_CLASS: Record<OccupancyClass, OccupancyEvidence["status"]> = {
  vacant: "free",
  occupied: "occupied",
  rented: "rented",
};

function evidenceFromOccupancyStatus(status: AuctionSale["occupancy_status"]): OccupancyEvidence[] {
  const normalized = normalizeText(status ?? "");
  if (!normalized || normalized === "unknown" || normalized === "inconnu") {
    return [
      {
        status: "to_confirm",
        label: "Statut non renseigné",
        excerpt: occupancyLabel(status),
        source: "Champ occupation",
      },
    ];
  }
  // Le champ est un code de la base (owner_occupied, squatted…) : il se lit par sa classe, comme
  // l'écart au marché et le plafond ; les motifs de `readOccupancy` sont faits pour les textes.
  const occupancy = occupancyClass(status);
  return [
    {
      status: occupancy ? FIELD_STATUS_BY_CLASS[occupancy] : "to_confirm",
      label: occupancyLabel(status),
      excerpt: occupancyLabel(status),
      source: "Champ occupation",
    },
  ];
}

/** « Bail d'habitation au profit de… » : la suite nomme le preneur, l'extrait s'arrête avant. */
const withoutLeaseHolder = (text: string): string =>
  text.replace(
    /(\bbail\b[^.;\n]{0,80}?\bau\s+(?:profit|bénéfice)\s+)d(?:e|u|es|['’]).*$/is,
    "$1d'un locataire",
  );

function collectTextEvidence(readings: ReadCandidate[]): FoundItem<OccupancyEvidence>[] {
  return readings.flatMap(({ candidate, reading }) => {
    const text = withoutLeaseHolder(candidate.text);
    const displayText = candidate.displayText && withoutLeaseHolder(candidate.displayText);
    return reading.statuses.map((status) => ({
      status,
      label: statusLabel(status),
      excerpt: excerpt(text),
      source: candidate.source,
      shown: shownCandidate({ ...candidate, text, displayText }),
    }));
  });
}

/**
 * Une pièce dont le type ou le libellé désigne un bail est un indice de location, lu sur la pièce et
 * non dans son texte : « bail bail Bail », texte de la pièce, n'est pas une phrase.
 */
function leaseDocumentEvidence(documents: AuctionSale["documents_rich"]): OccupancyEvidence[] {
  return (documents ?? [])
    .filter((document) =>
      [document.type, document.document_type, document.label].some((value) =>
        LEASE_DOCUMENT.test(normalizeText(value ?? "")),
      ),
    )
    .map((document) => ({
      status: "rented",
      label: statusLabel("rented"),
      excerpt: excerpt(cleanText(document.label) ?? "Bail"),
      source: "Pièces du dossier",
    }));
}

type ReadCandidate = { candidate: SaleTextCandidate; reading: OccupancyReading };

function resolveStatus(evidence: OccupancyEvidence[], withoutLease: boolean): OccupancyStatusKind {
  const statuses = new Set(
    evidence.map((item) => item.status).filter((status) => status !== "to_confirm"),
  );
  if (statuses.has("free") && (statuses.has("rented") || statuses.has("occupied")))
    return "conflicting";
  // Un locataire et un occupant sont compatibles, sauf si l'occupant connu n'a pas de bail.
  if (statuses.has("rented")) return withoutLease ? "conflicting" : "rented";
  if (statuses.has("occupied")) return "occupied";
  if (statuses.has("free")) return "free";
  return "to_confirm";
}

function resolveConfidence({
  status,
  evidence,
  fieldEvidence,
}: {
  status: OccupancyStatusKind;
  evidence: OccupancyEvidence[];
  fieldEvidence: OccupancyEvidence[];
}): OccupancyAnalysis["confidence"] {
  if (status === "conflicting" || status === "to_confirm") return "low";
  const fieldStatus = fieldEvidence[0]?.status;
  const corroboratingSources = new Set(
    evidence.filter((item) => item.status === status).map((item) => item.source),
  );
  // Field labels do not establish independent provenance: several fields may come from one publication.
  if (fieldStatus === status || corroboratingSources.size >= 2) return "medium";
  return "low";
}

function confidenceLabel({
  status,
  confidence,
}: {
  status: OccupancyStatusKind;
  confidence: OccupancyAnalysis["confidence"];
}): string {
  if (status === "conflicting") return "Signaux contradictoires à arbitrer";
  if (status === "to_confirm") return "Occupation à confirmer dans les pièces";
  if (confidence === "high") return "Indices concordants, occupation à confirmer";
  if (confidence === "medium") return "Statut repéré, à confirmer";
  return "Indice faible";
}

function summary({
  status,
  evidence,
  hasLeaseSignal,
  hasEvictionSignal,
}: {
  status: OccupancyStatusKind;
  evidence: OccupancyEvidence[];
  hasLeaseSignal: boolean;
  hasEvictionSignal: boolean;
}): string {
  const parts = [statusLabel(status)];
  if (hasLeaseSignal) parts.push("signal de bail ou loyer");
  if (hasEvictionSignal) parts.push("signal de délai de libération");
  if (evidence.length) parts.push(counted(evidence.length, "indice"));
  return `${parts.join(" · ")}.`;
}

function decisionImpact({
  status,
  hasLeaseSignal,
  hasEvictionSignal,
}: {
  status: OccupancyStatusKind;
  hasLeaseSignal: boolean;
  hasEvictionSignal: boolean;
}): string {
  if (status === "conflicting") {
    return "Ne pas figer l’enchère plafond avant d'avoir levé la contradiction entre les sources (annonce, PV descriptif, cahier des conditions).";
  }
  if (status === "free") {
    return "Hypothèse favorable pour la jouissance et les travaux, sous réserve de confirmation au PV.";
  }
  if (status === "rented" || hasLeaseSignal) {
    return "Le plafond dépend du bail, du loyer, des impayés éventuels et des conditions de sortie.";
  }
  if (status === "occupied" || hasEvictionSignal) {
    return "Anticiper délai de libération, accès au bien, trésorerie immobilisée et calendrier travaux.";
  }
  return "Statut bloquant pour le plafond : une occupation inconnue peut déplacer le risque et le calendrier.";
}

function nextActions({
  status,
  hasLeaseSignal,
  hasEvictionSignal,
}: {
  status: OccupancyStatusKind;
  hasLeaseSignal: boolean;
  hasEvictionSignal: boolean;
}): string[] {
  const actions = [
    "Relire le PV descriptif et le cahier des conditions pour confirmer qui occupe le bien.",
  ];
  if (status === "rented" || hasLeaseSignal) {
    actions.push("Relever bail, loyer, dépôt, impayés, durée restante et clauses de sortie.");
  }
  if (status === "occupied" || hasEvictionSignal || status === "conflicting") {
    actions.push("Chiffrer le délai de libération et son impact sur travaux, revente ou location.");
  }
  if (status === "free") {
    actions.push(
      "Confirmer l'absence d'occupation le jour de la visite ou auprès de votre avocat.",
    );
  }
  actions.push("Demander à votre avocat les conséquences pratiques avant de déposer la garantie.");
  return actions.slice(0, 4);
}

function limitations(status: OccupancyStatusKind, sources: string[]): string[] {
  const items = [
    "L'analyse repose sur les champs collectés et les extraits disponibles, pas sur une consultation juridique.",
    "Le statut réel doit être confirmé dans les pièces officielles et, si possible, lors de la visite.",
  ];
  if (status === "conflicting" || status === "to_confirm") {
    items.unshift("Le dossier ne permet pas encore de qualifier fermement l'occupation.");
  }
  if (sources.length === 1 && sources[0] === "Champ occupation") {
    items.push(
      "Le statut provient des données collectées sur la vente ; aucun extrait de pièce ne le confirme dans ce rapport.",
    );
  }
  if (status === "occupied") {
    items.push(
      "Le délai de libération dépend du statut de l'occupant et de la procédure d'expulsion applicable ; il est à faire estimer par un avocat.",
    );
  }
  return items;
}

function statusLabel(status: OccupancyStatusKind): string {
  const labels: Record<OccupancyStatusKind, string> = {
    free: "Libre",
    occupied: "Occupé",
    rented: "Loué",
    to_confirm: "À confirmer",
    conflicting: "Signaux contradictoires",
  };
  return labels[status];
}

function collectReadings(sale: AuctionSale): ReadCandidate[] {
  return collectSaleTextCandidates(sale, {
    descriptions: "each",
    sourceFields: ({ path, value }) => OCCUPANCY_KEY.test(path) || hasOccupancyText(value),
    documents: sale.documents_rich,
    risks: sale.risks,
  })
    .map((candidate) => ({ candidate, reading: readOccupancy(candidate.lines ?? candidate.text) }))
    .filter(({ reading }) => reading.statuses.length > 0);
}

function hasOccupancyText(value: unknown): boolean {
  const text = cleanText(value);
  return Boolean(text && readOccupancy(text).statuses.length);
}
