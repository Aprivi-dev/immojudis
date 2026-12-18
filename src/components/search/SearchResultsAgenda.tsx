import { useId } from "react";
import { agendaGroupCount, salesAgenda } from "@/lib/search/sales-agenda";
import type { CompactResultsProps } from "./CompactResults";
import { SearchResultsDenseList } from "./SearchResultsDenseList";

/**
 * Vue « Agenda » (`?view=agenda`) : les ventes de la page regroupées par jour de vente (`salesAgenda`),
 * un titre par jour, puis les lignes de la liste dense, telles quelles : mêmes faits, même relecture,
 * mêmes règles d'accès, même favori. Le titre ne donne que le jour, que la ligne montre déjà.
 *
 * `paged` : la recherche a plusieurs pages, un jour peut continuer sur la page voisine.
 */
export function SearchResultsAgenda({ paged, ...props }: CompactResultsProps & { paged: boolean }) {
  const id = useId();
  if (props.isLoading) {
    return (
      <div aria-hidden="true" className="grid gap-2">
        <div className="h-7 w-64 max-w-full animate-pulse rounded bg-surface-tint motion-reduce:animate-none" />
        <SearchResultsDenseList {...props} />
      </div>
    );
  }
  const groups = salesAgenda(props.sales, {
    aiReviewBySaleId: props.aiReviewBySaleId,
    aiReviewStatus: props.aiReviewStatus ?? "disabled",
  });
  return (
    <div className="grid gap-6">
      {groups.map((group) => {
        const headingId = `${id}-${group.key}`;
        return (
          <div key={group.key} className="grid gap-2">
            <h3 id={headingId} className="font-display text-lg font-semibold text-brand-navy">
              {group.day ? <time dateTime={group.day}>{group.label}</time> : group.label}{" "}
              <span className="text-sm font-normal text-ink-soft">
                {`· ${agendaGroupCount(group.sales.length, paged)}`}
              </span>
            </h3>
            <SearchResultsDenseList {...props} sales={group.sales} labelledBy={headingId} />
          </div>
        );
      })}
    </div>
  );
}
