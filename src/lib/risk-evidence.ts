import { readableDocumentLabel } from "./document-file-name";
import { safeExternalHttpUrl } from "./external-url";
import { documentTypeLabel } from "./format/documents";
import type { SaleRisk } from "./types";

export function riskEvidence(risk: SaleRisk) {
  const evidence =
    risk.evidence_json &&
    typeof risk.evidence_json === "object" &&
    !Array.isArray(risk.evidence_json)
      ? (risk.evidence_json as Record<string, unknown>)
      : {};
  const text = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.replace(/\p{Cc}/gu, " ").trim() : null;
  const label = (piece: Record<string, unknown>) => {
    const name = text(piece.document_label);
    return name && readableDocumentLabel(name, piece.document_url, piece.document_type);
  };
  const occurrences = risk.occurrences ?? [];
  const proofs = occurrences.map((item) => ({
    label:
      label(item) ||
      (text(item.document_type) ? documentTypeLabel(item.document_type) : "Source du constat"),
    documentType: text(item.document_type),
    url: safeExternalHttpUrl(item.document_url),
    excerpt: text(item.excerpt),
    page: item.page_number,
  }));
  if (!proofs.length) {
    proofs.push({
      label:
        label(evidence) ||
        (text(evidence.document_type)
          ? documentTypeLabel(text(evidence.document_type))
          : "Source non précisée"),
      documentType: text(evidence.document_type),
      url: safeExternalHttpUrl(evidence.document_url),
      excerpt: text(evidence.excerpt) || text(risk.evidence),
      page: typeof evidence.page_number === "number" ? evidence.page_number : null,
    });
  }
  return {
    proofs,
    action: text(evidence.next_action) || "Faire confirmer ce point auprès de l’intermédiaire.",
  };
}
