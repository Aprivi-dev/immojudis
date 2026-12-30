/** Demandes de visibilité jointes à une publication : le formulaire les propose, l'espace pro les relit. */
export const PROMOTION_OPTIONS = [
  {
    id: "featured",
    name: "Mise en avant éditoriale",
    label: "Demander une mise en avant éditoriale (sélections et contenus Immojudis)",
    desc: "L'équipe étudie une présentation dans les sélections et contenus éditoriaux d'Immojudis. Cette option n'a aucun effet sur l'ordre des résultats de recherche : le classement ne dépend d'aucune rémunération ni demande. Si une contrepartie est convenue, le contenu concerné est signalé comme publicité.",
  },
  {
    id: "seo",
    name: "Aide au référencement Google",
    label: "Demander une aide au référencement Google",
    desc: "L'équipe peut la préparer après validation du dossier.",
  },
  {
    id: "partners",
    name: "Relais partenaire",
    label: "Demander un relais partenaire",
    desc: "Une diffusion externe éventuelle reste soumise à une validation séparée.",
  },
] as const;

/** Noms des options enregistrées avec une demande ; une option inconnue garde son identifiant. */
export function promotionOptionNames(ids: readonly string[]): string {
  return ids
    .map((id) => PROMOTION_OPTIONS.find((option) => option.id === id)?.name ?? id)
    .join(", ");
}
