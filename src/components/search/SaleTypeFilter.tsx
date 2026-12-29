import Link from "next/link";
import { visibleSaleTypeOptions, type SaleTypeFilter as SaleTypeValue } from "@/lib/sale-types";
import { FORCED_COLORS_SELECTED } from "./forced-colors";

/**
 * Types de vente (« Toutes », « Au tribunal », « Chez le notaire »…), un point devant chacun : plein
 * pour le type choisi (`aria-pressed`). Chaque bouton mesure 44 px de haut.
 *
 * `bar` : la rangée de la barre de filtres de /sales, sans légende visible, qui défile sur mobile au
 * lieu de passer à la ligne.
 *
 * Aucun nombre par type : le compter demanderait une recherche de plus par type à chaque changement
 * de filtre. Le total de la recherche est dans le titre et la barre de liste.
 */
export function SaleTypeFilter({
  value,
  onChange,
  bar = false,
}: {
  value: SaleTypeValue | "";
  bar?: boolean;
  onChange: (value: SaleTypeValue | "") => void;
}) {
  return (
    <fieldset className="min-w-0 border-0 p-0">
      <legend className={bar ? "sr-only" : "mb-2 text-xs font-semibold text-ink-soft"}>
        Type de vente
      </legend>
      <div
        className={
          bar
            ? "-mx-(--page-gutter) flex items-center gap-x-6 overflow-x-auto px-(--page-gutter) [scrollbar-width:none] lg:mx-0 lg:overflow-visible lg:px-0"
            : "flex flex-wrap items-center gap-x-6"
        }
      >
        {[{ value: "" as const, label: "Toutes" }, ...visibleSaleTypeOptions()].map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={value === option.value}
            onClick={() => onChange(option.value)}
            className={`point-tab ${value === option.value ? FORCED_COLORS_SELECTED : ""}`}
          >
            {option.label}
          </button>
        ))}
        <Link
          href="/ventes-immobilieres-judiciaires#differences"
          // Affiché sur chaque visite de /sales : pas de préchargement de la page d'explication.
          prefetch={false}
          className={`text-action shrink-0 whitespace-nowrap text-sm ${bar ? "ml-auto" : ""}`}
        >
          Quelle différence ?
        </Link>
      </div>
    </fieldset>
  );
}
