import { counted } from "@/lib/format/counted";

/** « 12 ventes à venir », sur la carte des départements comme dans leur liste. */
export function upcomingSalesPhrase(total: number): string {
  return total === 0 ? "aucune vente à venir" : `${counted(total, "vente")} à venir`;
}
