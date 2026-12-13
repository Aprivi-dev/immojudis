import type { Database } from "@/integrations/supabase/types";

type SavedReportTableRow = Database["public"]["Tables"]["saved_property_reports"]["Row"];

/**
 * Colonnes que le code ne lit jamais. `title` : a porté une saisie libre autrefois ; le code y écrit
 * aujourd'hui un titre automatique qu'il ne lit jamais (le titre affiché vient de l'instantané), et
 * la colonne est vouée à disparaître. `share_token` et `share_token_hash` : le lien en clair n'est
 * rendu qu'à sa création, et la page partagée lit l'empreinte par sa propre requête. Seules la copie
 * des données remise à la personne et l'effacement les couvrent encore, par leur lecture de chaque
 * table entière.
 */
type UnreadColumn = "title" | "share_token" | "share_token_hash";

/**
 * Colonnes de toute lecture de la ligne complète rendue au propriétaire (liste, détail,
 * enregistrement, activation du partage). La page partagée et `getReportSaleId` ont leurs propres
 * listes. Un littéral, pour que supabase-js en déduise le type des lignes lues.
 */
export const SAVED_REPORT_COLUMNS =
  "id,user_id,sale_id,report_kind,report_snapshot,market_snapshot,environmental_snapshot,ceiling_snapshot,export_count,last_exported_at,share_enabled,shared_at,share_expires_at,share_view_count,created_at,updated_at";

type ListedColumns<List extends string> = List extends `${infer Column},${infer Rest}`
  ? Column | ListedColumns<Rest>
  : List;

/**
 * Un rapport enregistré tel que le code le lit : exactement les colonnes de `SAVED_REPORT_COLUMNS`.
 * tsc refuse une colonne de la liste absente de la table ou dans `UnreadColumn`.
 */
export type SavedReportRow = Pick<
  Omit<SavedReportTableRow, UnreadColumn>,
  ListedColumns<typeof SAVED_REPORT_COLUMNS>
>;
