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
