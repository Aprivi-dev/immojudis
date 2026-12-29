"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.js";
import X from "lucide-react/dist/esm/icons/x.js";
import Link from "next/link";
import { useComparisonFacts } from "@/hooks/use-comparison-facts";
import { saleDetailPath } from "@/lib/navigation";
import {
  comparisonGroups,
  onlyDifferences,
  type ComparisonCell,
  type ComparisonFacts,
  type ComparisonGroup,
  type ComparisonViewer,
} from "@/lib/search/comparison-rows";
import { comparedSaleTitle, type SelectedSale } from "@/lib/search/sale-comparison";

/**
 * Largeurs du tableau : colonne des critères de 80 px (140 px dès `sm`), colonnes de biens de 140 px
 * (180 px dès `sm`). À 360 px, deux biens tiennent à côté des critères.
 */
export function SaleComparisonTable({
  items,
  returnTo,
  viewer,
  onRemove,
}: {
  items: SelectedSale[];
  returnTo: string;
  viewer: ComparisonViewer;
  onRemove?: (saleId: string) => void;
}) {
  const [differencesOnly, setDifferencesOnly] = useState(false);
  const tableRegionRef = useRef<HTMLDivElement>(null);
  const overflows = useOverflowsSideways(tableRegionRef, items.length);
  const facts = useComparisonFacts(items, viewer);

  const all = comparisonGroups(items, facts, viewer);
  const filtered = differencesOnly && items.length > 1 ? onlyDifferences(all) : null;
  const groups = filtered?.groups ?? all;

  return (
    <div className="flex min-h-0 min-w-0 flex-col bg-surface">
      {items.length > 1 ? (
        <div className="flex flex-wrap items-center gap-x-6 px-4 py-1 sm:px-(--table-gutter,1.5rem)">
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-semibold">
            <input
              type="checkbox"
              checked={differencesOnly}
              onChange={(event) => setDifferencesOnly(event.target.checked)}
              className="h-5 w-5 shrink-0 accent-[var(--gold)]"
            />
            Seulement les différences
          </label>
          <p role="status" className="text-sm text-ink-soft not-empty:pb-2 sm:not-empty:pb-0">
            {filtered ? differencesText(filtered, facts.pepiteIds) : null}
          </p>
        </div>
      ) : null}
      <div
        ref={tableRegionRef}
        role="region"
        aria-label="Tableau comparatif, défilement horizontal et vertical"
        tabIndex={0}
        className="min-h-0 overflow-auto outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-gold-soft"
      >
        <table
          className="w-full min-w-[calc(80px+var(--compared-count)*140px)] table-fixed border-separate border-spacing-0 text-left text-sm sm:min-w-[calc(140px+var(--compared-count)*180px)]"
          style={{ "--compared-count": items.length } as CSSProperties}
        >
          <caption className="sr-only">Comparaison des {items.length} biens sélectionnés</caption>
          <thead>
            <tr>
              <th
                scope="col"
                className="sticky left-0 top-0 z-20 w-[80px] border-y border-rule bg-surface py-3 pr-1.5 pl-3 align-bottom text-xs font-semibold text-ink-soft sm:w-[140px] sm:pl-(--table-gutter,1.5rem) sm:text-sm"
              >
                Critères
              </th>
              {items.map((sale, index) => (
                <th
                  key={sale.id}
                  scope="col"
                  className="sticky top-0 z-10 w-[140px] border-y border-l border-rule bg-surface px-3 pt-3.5 align-top sm:w-[180px] sm:px-5"
                >
                  <p className="title-row text-[1.35rem] break-words sm:text-[1.6rem]">
                    {index + 1}. {comparedSaleTitle(sale)}
                  </p>
                  {facts.details[index].data === null ? (
                    <p className="mt-1.5 text-sm font-normal text-ink-soft">
                      Vente passée ou retirée du catalogue
                    </p>
                  ) : null}
                  <div className="flex items-center justify-between">
                    <Link
                      href={saleDetailPath(sale.id, returnTo)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-action whitespace-nowrap text-sm"
                      aria-label={`Voir la fiche du bien ${index + 1} (nouvel onglet)`}
                    >
                      Voir la fiche ↗
                    </Link>
                    {onRemove ? (
                      <button
                        type="button"
                        onClick={() => {
                          tableRegionRef.current?.focus({ preventScroll: true });
                          onRemove(sale.id);
                        }}
                        aria-label={`Retirer le bien ${index + 1} de la comparaison`}
                        className="-mr-3 grid size-11 shrink-0 cursor-pointer place-items-center text-ink-soft hover:text-brand-navy focus-visible:outline-2 focus-visible:outline-gold-soft"
                      >
                        <X className="size-4" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          {groups.map((group) => (
            <GroupRows key={group.title} group={group} columns={items.length + 1} />
          ))}
        </table>
      </div>
      <div className="px-4 py-3 text-sm text-ink-soft sm:px-(--table-gutter,1.5rem)">
        {overflows ? (
          <p>Faites défiler le tableau horizontalement pour voir tous les biens.</p>
        ) : null}
        <p>La mise à prix n’est ni le prix final ni le coût total.</p>
      </div>
    </div>
  );
}

function GroupRows({ group, columns }: { group: ComparisonGroup; columns: number }) {
  const [open, setOpen] = useState(!group.folded);
  return (
    <tbody>
      <tr>
        <th
          scope="rowgroup"
          colSpan={columns}
          className="border-b border-rule bg-sand px-3 font-semibold sm:px-(--table-gutter,1.5rem)"
        >
          {/* Collé à gauche : le titre du groupe reste lisible pendant le défilement horizontal. */}
          {group.folded ? (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
              className="sticky left-3 inline-flex min-h-11 cursor-pointer items-center gap-2 focus-visible:outline-2 focus-visible:outline-gold-soft sm:left-(--table-gutter,1.5rem)"
            >
              {group.title}
              <ChevronDown
                aria-hidden="true"
                className={`size-4 transition-transform ${open ? "rotate-180" : ""}`}
              />
            </button>
          ) : (
            <span className="sticky left-3 inline-block py-2 sm:left-(--table-gutter,1.5rem)">
              {group.title}
            </span>
          )}
        </th>
      </tr>
      {open
        ? group.rows.map((row) => (
            <tr key={row.label}>
              <th
                scope="row"
                className="sticky left-0 z-[5] border-b border-rule bg-surface py-3 pr-1.5 pl-3 align-top text-xs font-semibold sm:pl-(--table-gutter,1.5rem) sm:text-sm"
              >
                {row.label}
              </th>
              {row.cells.map((cell, index) => (
                <Cell key={index} cell={cell} />
              ))}
            </tr>
          ))
        : null}
    </tbody>
  );
}

function Cell({ cell }: { cell: ComparisonCell }) {
  return (
    <td className="whitespace-pre-line break-words border-b border-l border-rule px-3 py-3 align-top tabular-nums sm:px-5 sm:text-base">
      {cell.text}
      {[cell.detail, cell.crossReference].map((line) =>
        line ? (
          <span key={line} className="mt-0.5 block text-sm text-ink-soft">
            {line}
          </span>
        ) : null,
      )}
    </td>
  );
}

function differencesText(
  { groups, hiddenRows: count }: ReturnType<typeof onlyDifferences>,
  pepites: ComparisonFacts["pepiteIds"],
): string | null {
  // La ligne « Pépite » n'existe pas tant que sa liste est en attente : elle peut encore différer.
  if (!groups.length && !pepites.data && !pepites.isError) return "Chargement…";
  if (!groups.length) return "Aucune différence dans les informations publiées.";
  if (!count) return null;
  return count > 1 ? `${count} lignes identiques masquées` : "1 ligne identique masquée";
}

/** Le tableau est plus large que sa zone : une partie des biens est hors de l'écran. */
function useOverflowsSideways(
  ref: React.RefObject<HTMLElement | null>,
  columnCount: number,
): boolean {
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const region = ref.current;
    if (!region) return;
    const measure = () => setOverflows(region.scrollWidth > region.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(region);
    return () => observer.disconnect();
  }, [ref, columnCount]);
  return overflows;
}
