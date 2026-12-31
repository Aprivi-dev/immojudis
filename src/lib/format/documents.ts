/** Le nom d'un type de pièce connu ; `null` pour tout autre type. */
export function knownDocumentTypeLabel(type: string | null | undefined): string | null {
  const labels: Record<string, string> = {
    source_listing: "Page de l'annonce",
    annonce_vente: "Annonce / insertion",
    pv_huissier: "PV de commissaire de justice",
    pv_descriptif: "PV descriptif",
    pv_notaire: "PV de notaire",
    proces_verbal: "Procès-verbal",
    cahier_conditions_vente: "Cahier des conditions",
    cahier_conditions: "Cahier des conditions",
    conditions_vente: "Conditions de vente",
    diagnostics_techniques: "Diagnostics techniques",
    diagnostics: "Diagnostics techniques",
    bail: "Bail / occupation",
    procedure_saisie: "Procédure de saisie",
    cadastre: "Cadastre / plan",
    copropriete: "Copropriété",
    titre_propriete: "Titre de propriété",
    urbanisme: "Urbanisme",
    pdf: "Document PDF",
  };
  return (type && labels[type.toLowerCase()]) || null;
}

export function documentTypeLabel(type: string | null | undefined): string {
  if (!type) return "Document";
  return knownDocumentTypeLabel(type) ?? type.replaceAll("_", " ");
}

/** États de lecture d'une pièce que la collecte enregistre (`extraction_status`, `download_status`). */
const READING_LABELS: Readonly<Record<string, string>> = {
  extracted: "Texte lu",
  partial: "Texte lu en partie",
  incomplete: "Texte lu en partie",
  pending: "Lecture à venir",
  failed: "Texte non lu",
  empty: "Texte non lu",
  verified: "Pièce téléchargée",
  downloaded: "Pièce téléchargée",
};

/** Où en est la lecture d'une pièce ; un état inconnu dit seulement qu'elle est référencée. */
export function documentReadingLabel(status: string | null | undefined): string {
  return status && Object.hasOwn(READING_LABELS, status)
    ? READING_LABELS[status]
    : "Pièce référencée";
}

/** D'où vient la surface retenue (`surface_source`) : le type de la pièce, ou l'annonce. */
export function surfaceSourceLabel(source: string | null): string {
  if (!source) return "Pièce du dossier";
  if (source === "source_text") return "Texte de l’annonce";
  return knownDocumentTypeLabel(source) ?? "Annonce ou pièce du dossier";
}
