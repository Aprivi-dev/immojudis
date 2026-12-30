import type { ReactNode } from "react";
import { departmentFromCode } from "@/lib/department-pages";
import type { SalesSearchParams } from "@/lib/search/search-url-state";

/**
 * Complément du titre selon la zone cherchée : la ville, le département par son nom (« dans le
 * département Gironde (33) », pas « 33 »), la saisie libre, et la zone de la carte quand elle borne la
 * recherche ; vide pour la France entière.
 */
export function cataloguePlacePhrase(search: SalesSearchParams): string {
  const department = search.city ? null : departmentFromCode(search.department);
  const location = search.city || search.department || search.query;
  const place = department
    ? ` dans le département ${department.name} (${department.code})`
    : location
      ? ` à ${location}`
      : "";
  return search.viewport ? `${place} dans la zone de la carte` : place;
}

function Figure({ children }: { children: ReactNode }) {
  return <span className="whitespace-nowrap">{children}</span>;
}

/**
 * Titre de /sales, en phrase : « 833 ventes immobilières aux enchères à venir, dont 41 cette
 * semaine. » Les chiffres sont des données : le total de la recherche (le compteur de la liste)
 * et le comptage des sept prochains jours (`upcomingWeekScope`). Sans total connu (chargement,
 * panne), le titre reste une phrase sans chiffre ; sans comptage de la semaine (ou zéro), il
 * s'arrête au total. Jamais de chiffre de remplacement.
 *
 * Sur mobile, « immobilières » est retiré de la phrase (titre de quatre lignes sinon).
 */
function CatalogueTitle({
  search,
  total,
  week,
}: {
  search: SalesSearchParams;
  total: number | null;
  week: number | null;
}) {
  const phrase = cataloguePlacePhrase(search);
  if (total == null) {
    return <>Ventes immobilières aux enchères{phrase}</>;
  }
  const one = total === 1;
  const lead =
    total === 0 ? (
      <>
        Aucune vente<span className="hidden sm:inline"> immobilière</span> aux enchères à venir
      </>
    ) : (
      <>
        <Figure>{total.toLocaleString("fr-FR")}</Figure> {one ? "vente" : "ventes"}
        <span className="hidden sm:inline">{one ? " immobilière" : " immobilières"}</span> aux
        enchères à venir
      </>
    );
  const showWeek = total > 0 && week != null && week > 0 && week <= total;
  return (
    <>
      {lead}
      {phrase}
      {showWeek ? (
        <>
          , dont <Figure>{week.toLocaleString("fr-FR")}</Figure> cette semaine
        </>
      ) : null}
      .
    </>
  );
}

/**
 * En-tête du catalogue, court pour laisser la place aux ventes : le titre en phrase, à droite (dessous
 * sur mobile) les actions de la recherche (alerte, export CSV), et le suivi d'un abonné sous le titre.
 */
export function SalesCatalogueHead({
  search,
  total,
  week,
  followed,
  actions,
}: {
  search: SalesSearchParams;
  total: number | null;
  week: number | null;
  /** « Votre suivi » (offre Analyse). */
  followed?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-10 gap-y-3 px-(--page-gutter) pb-3 pt-2 lg:flex-nowrap lg:pt-4">
      <div className="min-w-0">
        <h1 className="title-item text-brand-navy">
          <CatalogueTitle search={search} total={total} week={week} />
        </h1>
        {followed}
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-2 max-sm:w-full">
          {actions}
        </div>
      ) : null}
    </div>
  );
}
