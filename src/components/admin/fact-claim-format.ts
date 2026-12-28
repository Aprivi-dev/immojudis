/** Libellés et mises en forme des observations (`auction_fact_claims`) pour les écrans d'administration. */

import { FACT_CLAIM_RESERVED_EVIDENCE_KINDS } from "@/lib/fact-claim-decisions";

const FIELD_LABELS: Record<string, string> = {
  "sale.sale_date": "Date de vente",
  "sale.starting_price_eur": "Mise à prix",
  "sale.visit_dates": "Dates de visite",
  "property.surface_m2": "Surface",
  "property.habitable_surface_m2": "Surface habitable",
  "property.carrez_surface_m2": "Surface Carrez",
  "property.land_surface_m2": "Surface terrain",
  "property.rooms_count": "Nombre de pièces",
  "property.occupancy_status": "Occupation",
};

export function factFieldLabel(fieldKey: string): string {
  return FIELD_LABELS[fieldKey] ?? fieldKey;
}

const EVIDENCE_LABELS: Record<string, string> = {
  ...FACT_CLAIM_RESERVED_EVIDENCE_KINDS,
  source_listing: "Annonce",
  source_document: "Document de la vente",
  source_record: "Fiche de la source",
  email_attachment: "Pièce jointe d’un e-mail",
  portal_upload: "Dépôt sur le portail",
  manual_review: "Relecture manuelle",
  agent_research: "Recherche de l’agent",
};

/** Origine d'une observation (`evidence_kind`). */
export function factEvidenceLabel(evidenceKind: string): string {
  return EVIDENCE_LABELS[evidenceKind] ?? "Autre origine";
}

export function formatFactValue(value: unknown): string {
  if (value == null || value === "") return "—";
  if (typeof value === "number") {
    return new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(value);
  }
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return "Valeur non affichable";
  }
}
