import type { Database } from "@/integrations/supabase/types";

type SavedReportTableRow = Database["public"]["Tables"]["saved_property_reports"]["Row"];

/**
 * Un rapport enregistré tel que le code le lit. Sans `title` ni `user_notes` : anciennes saisies
 * libres, vouées à disparaître, que le code ne lit plus ni ne renvoie (le titre affiché vient de
 * l'instantané). Seules la copie des données remise à la personne et l'effacement les couvrent
 * encore, par leur lecture de chaque table entière.
 */
export type SavedReportRow = Omit<SavedReportTableRow, "title" | "user_notes">;

/** Les colonnes de `SavedReportRow` : toute lecture de la ligne d'un rapport les nomme. */
export const SAVED_REPORT_COLUMNS =
  "id,user_id,sale_id,report_kind,report_snapshot,market_snapshot,environmental_snapshot,ceiling_snapshot,export_count,last_exported_at,share_enabled,share_token,share_token_hash,shared_at,share_expires_at,share_view_count,created_at,updated_at";
