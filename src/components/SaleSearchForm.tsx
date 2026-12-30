import { buttonClasses } from "@/components/ui/primitives";

/** Recherche d'une vente depuis une page « introuvable » : un formulaire HTML, sans JavaScript. */
export function SaleSearchForm() {
  return (
    <form action="/sales" role="search" className="mt-8 flex flex-wrap items-end gap-x-5 gap-y-4">
      <label htmlFor="not-found-search" className="sr-only">
        Rechercher une vente par ville, département ou région
      </label>
      <input
        id="not-found-search"
        name="q"
        type="search"
        autoComplete="off"
        placeholder="Ville, département ou région"
        className="field-line min-h-12 flex-[1_1_16rem]"
      />
      <button type="submit" className={buttonClasses({ size: "lg" })}>
        Rechercher
      </button>
    </form>
  );
}
