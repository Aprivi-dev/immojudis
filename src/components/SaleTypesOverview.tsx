import Link from "next/link";
import { pathWithSearch } from "@/lib/navigation";
import { visibleSaleFamilies } from "@/lib/sale-types";

/** Les trois familles de ventes, en colonnes sous un filet. */
export function SaleTypesOverview() {
  return (
    <>
      <div className="mt-9 grid gap-x-10 gap-y-10 lg:grid-cols-3">
        {visibleSaleFamilies().map((family) => (
          <article key={family.type} className="flex flex-col border-t border-rule pt-5">
            <h3 className="title-row mt-0">{family.title}</h3>
            <p className="mt-2 text-sm font-semibold text-ink-soft">{family.subtitle}</p>
            <p className="mt-4 text-note leading-relaxed">{family.description}</p>
            <p className="mt-3 text-note leading-relaxed font-semibold">{family.participation}</p>
            <p className="mt-3 mb-4 text-note leading-relaxed text-ink-soft">{family.nextStep}</p>
            <Link
              href={pathWithSearch("/sales", { saleType: family.type })}
              className="text-action mt-auto text-note"
            >
              {family.linkLabel}
            </Link>
          </article>
        ))}
      </div>
      <p className="text-note leading-relaxed text-ink-soft">
        Immojudis rassemble les annonces de ses sources référencées, sans garantir une couverture
        exhaustive. La présence d’une catégorie ne signifie pas qu’une vente y est disponible
        aujourd’hui. Sur place ou en ligne : les modalités de participation sont précisées pour
        chaque dossier.
      </p>
    </>
  );
}
