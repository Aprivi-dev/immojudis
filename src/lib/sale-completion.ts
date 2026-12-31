import { formatDate } from "@/lib/format/dates";

/**
 * Ce qui complète la fiche d'une vente débloquée : les types d'information que la base relève
 * (`app_private.sale_present_information`), dans l'ordre où l'email et la fiche les nomment. Le type, jamais la valeur.
 */
const INFORMATION_LABELS = {
  surface: "surface",
  occupation: "occupation",
  adresse: "adresse précise",
  visites: "dates de visite",
  piece: "première pièce",
  cahier_conditions: "cahier des conditions",
  proces_verbal: "procès-verbal",
  diagnostics: "diagnostics",
  lecture: "lecture des pièces",
  estimation: "estimation",
} as const;

export type SaleInformationKind = keyof typeof INFORMATION_LABELS;
export const SALE_INFORMATION_KINDS = Object.keys(INFORMATION_LABELS) as SaleInformationKind[];

/** Les pièces nommées par leur type : la « première pièce » arrivée avec elles n'ajoute rien. */
const NAMED_PIECES = ["cahier_conditions", "proces_verbal", "diagnostics"];

/** « surface, procès-verbal ». Un type inconnu de cette version du site n'est pas nommé. */
export function completionText(kinds: readonly string[]): string {
  const named = kinds.some((kind) => NAMED_PIECES.includes(kind));
  return SALE_INFORMATION_KINDS.filter(
    (kind) => kinds.includes(kind) && !(kind === "piece" && named),
  )
    .map((kind) => INFORMATION_LABELS[kind])
    .join(", ");
}

/** « Complété le 3 janvier 2027 : surface, procès-verbal », depuis `get_sale_completion` ; `null` sans complément. */
export function saleCompletionSentence(raw: unknown): string | null {
  const row = raw as { completed_at?: unknown; kinds?: unknown } | null;
  if (typeof row?.completed_at !== "string" || !Array.isArray(row.kinds)) return null;
  const day = formatDate(row.completed_at, null);
  const added = completionText(row.kinds);
  return day && added ? `Complété le ${day} : ${added}` : null;
}
