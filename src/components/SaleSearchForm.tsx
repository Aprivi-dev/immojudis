import Search from "lucide-react/dist/esm/icons/search.js";
import { buttonClasses } from "@/components/ui/primitives";

/** Recherche d'une vente depuis une page « introuvable » : un formulaire HTML, sans JavaScript. */
export function SaleSearchForm() {
  return (
    <form action="/sales" role="search" className="mx-auto mt-6 flex max-w-md gap-2">
      <label htmlFor="not-found-search" className="sr-only">
        Rechercher une vente par ville, département ou région
      </label>
      <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-line bg-white px-3 focus-within:outline-2 focus-within:outline-gold-soft">
        <Search className="size-4 shrink-0 text-ink-soft" aria-hidden />
        <input
          id="not-found-search"
          name="q"
          type="search"
          autoComplete="off"
          placeholder="Ville, département ou région"
          className="min-h-11 w-full min-w-0 bg-transparent text-sm outline-none"
        />
      </div>
      <button type="submit" className={buttonClasses({ variant: "dark" })}>
        Rechercher
      </button>
    </form>
  );
}
