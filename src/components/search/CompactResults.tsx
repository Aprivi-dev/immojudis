import type { ComponentProps } from "react";
import { SearchResultsDenseList } from "./SearchResultsDenseList";
import { SearchResultsTable } from "./SearchResultsTable";

/**
 * Vue compacte des résultats (`?view=list`) : le tableau sur écran large, la liste dense en
 * dessous. Un seul module pour les deux, chargé à la demande par `SearchResultsList` : passer de
 * l'un à l'autre (rotation, fenêtre redimensionnée) ne télécharge rien de plus, et une seule des
 * deux vues est rendue à la fois (les identifiants `sale-card-<id>` restent uniques).
 */
export function CompactResults({
  layout,
  ...props
}: { layout: "dense" | "table" } & ComponentProps<typeof SearchResultsTable>) {
  return layout === "table" ? (
    <SearchResultsTable {...props} />
  ) : (
    <SearchResultsDenseList {...props} />
  );
}
