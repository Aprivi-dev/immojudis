const KEPT_MS = 5 * 60_000;

/**
 * Une liste publique lue par la recherche, gardée 5 minutes dans le navigateur : une lecture pour tous les
 * appels, jamais une par carte. Une panne est levée à l'appelant et n'est pas gardée : il ne la prend pas
 * pour une liste vide, et l'appel suivant relit.
 */
export function keptList<TList>(read: () => Promise<TList>) {
  let kept: { at: number; list: Promise<TList> } | null = null;
  return {
    get(now: number): Promise<TList> {
      if (kept && now - kept.at < KEPT_MS) return kept.list;
      const entry = { at: now, list: read() };
      kept = entry;
      entry.list.catch(() => {
        if (kept === entry) kept = null;
      });
      return entry.list;
    },
    /** Pour les tests : oublie la liste gardée. */
    reset(): void {
      kept = null;
    },
  };
}

/** Les identifiants d'une réponse, en minuscules ; ce qui n'est pas une liste de textes est ignoré. */
export function saleIdSet(value: unknown): ReadonlySet<string> {
  return new Set(
    (Array.isArray(value) ? value : [])
      .filter((id): id is string => typeof id === "string")
      .map((id) => id.toLowerCase()),
  );
}
