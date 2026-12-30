/** Précision sous le choix de la source, avant de lancer une collecte. */
export function collectionScopeNote(source: string): string | null {
  return source === "all"
    ? "Comprend Petites Affiches et Cessions de l’État : un seul lancement suffit."
    : null;
}

export function collectionSourceResults(summary: Record<string, unknown>) {
  const coverage = summary.scrape_coverage;
  if (!coverage || typeof coverage !== "object" || Array.isArray(coverage)) return [];
  return Object.entries(coverage).flatMap(([source, value]) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const row = value as Record<string, unknown>;
    return [
      {
        source,
        transport:
          row.fetch_transport === "supabase"
            ? "Supabase"
            : row.fetch_transport === "direct"
              ? "Direct"
              : "Non renseigné",
        listings: typeof row.listings_emitted === "number" ? row.listings_emitted : null,
        failed: typeof row.errors === "number" && row.errors > 0,
      },
    ];
  });
}
