/**
 * Réponses « Vu » / « Pas pu voir » aux lignes de « Ma liste pour la visite » qui portent sur le bien
 * et ses abords (N20, palier 1), enregistrées sur la ligne du favori (`user_favorites.visit_checks`).
 *
 * Seule liste des clés et des valeurs : la liste (`visit-checklist.ts`) attache une clé à chaque ligne
 * concernée, le schéma de `/api/favorites/dossier` les reprend ; la contrainte de la base (migration
 * 20261217100000) les répète, et un test vérifie que les deux concordent. Aucune clé pour l'occupation,
 * les démarches d'avant et d'après la visite ni la date ; aucun texte libre, aucune date par réponse.
 *
 * Ces réponses ne vont que vers la personne (sa fiche, la copie de ses données) : ni email, ni journal,
 * ni rapport, ni statistique, ni alerte, ni instantané, ni envoi à l'IA (invariant de sécurité).
 */

/**
 * Le titre de la liste, que le retrait d'un favori cite avec les réponses qu'il efface. Ici plutôt que
 * dans `visit-checklist.ts` : le retrait d'un favori, chargé avec chaque cœur, n'embarque pas les textes
 * de la liste.
 */
export const VISIT_CHECKLIST_TITLE = "Ma liste pour la visite";

export const VISIT_CHECK_KEYS = [
  "surfaces",
  "humidite",
  "fissures",
  "electricite",
  "plomberie",
  "chauffage",
  "fenetres_portes",
  "toiture_facade",
  "cuisine_sdb",
  "sols_murs",
  "parties_communes",
  "bruit_acces",
] as const;
export type VisitCheckKey = (typeof VISIT_CHECK_KEYS)[number];

/** « Vu » : la personne a pu regarder le point ; la réponse ne dit rien de son état. */
export const VISIT_CHECK_VALUES = ["vu", "pas_pu_voir"] as const;
export type VisitCheckValue = (typeof VISIT_CHECK_VALUES)[number];

/** Une clé absente : pas de réponse. `{}` : aucune réponse. */
export type VisitChecks = Partial<Record<VisitCheckKey, VisitCheckValue>>;

/** La réponse d'une ligne ; sans `value`, la réponse est retirée. */
export type VisitCheckChange = { key: VisitCheckKey; value?: VisitCheckValue };

export function withVisitCheck(checks: VisitChecks, { key, value }: VisitCheckChange): VisitChecks {
  const next = { ...checks };
  if (value) next[key] = value;
  else delete next[key];
  return next;
}

/** Une clé ou une valeur inattendue en base compte comme sans réponse. */
export function normalizeVisitChecks(value: unknown): VisitChecks {
  const stored = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const checks: VisitChecks = {};
  for (const key of VISIT_CHECK_KEYS) {
    const answer = stored[key];
    if ((VISIT_CHECK_VALUES as readonly unknown[]).includes(answer)) {
      checks[key] = answer as VisitCheckValue;
    }
  }
  return checks;
}
