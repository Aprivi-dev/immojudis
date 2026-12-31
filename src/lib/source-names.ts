/**
 * Noms lisibles des sources de ventes, par nom de source (`source_name` des ventes et de la supervision
 * des sources). Seule table : les liens des fiches publiques (`sale-source-links`) et l'administration
 * (libellés des alertes, accueil) la lisent. Module sans dépendance : il entre dans les pages publiques
 * comme dans l'administration sans rien y ajouter d'autre.
 */
const SOURCE_NAMES: Readonly<Record<string, string>> = {
  agrasc: "AGRASC",
  avoventes: "Avoventes",
  cessions_etat: "Cessions de l'Etat",
  encheres_immobilieres: "Enchères Immobilières",
  encheres_publiques: "Enchères Publiques",
  info_encheres: "Info-Enchères",
  licitor: "Licitor",
  notaires: "Immobilier.notaires",
  petites_affiches: "Petites Affiches",
  vench: "Vench",
};

/** Sources dont le nom est aussi un terme courant d'une annonce (« vente aux enchères publiques »). */
const COMMON_TERM_SOURCES: ReadonlySet<string> = new Set([
  "cessions_etat",
  "encheres_immobilieres",
  "encheres_publiques",
  "petites_affiches",
]);

/** Les noms qui, dans un texte, ne peuvent désigner que la source. */
export function distinctiveSourceNames(): string[] {
  return Object.entries(SOURCE_NAMES)
    .filter(([source]) => !COMMON_TERM_SOURCES.has(source))
    .map(([, name]) => name);
}

/** Nom lisible d'une source connue, `null` sinon (jamais une clé héritée comme `constructor`). */
export function sourceDisplayName(sourceName: string): string | null {
  return Object.hasOwn(SOURCE_NAMES, sourceName) ? SOURCE_NAMES[sourceName] : null;
}
