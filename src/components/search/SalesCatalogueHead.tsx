import type { ReactNode } from "react";
import { departmentFromCode } from "@/lib/department-pages";
import type { SalesSearchParams } from "@/lib/search/search-url-state";

const FRANCE = "France entière";

/**
 * Zone de la recherche, telle que le fil et le titre la nomment : la ville, le département par
 * son nom (« Bouches-du-Rhône (13) », pas « 13 »), la saisie libre, sinon la France entière.
 */
export function catalogueZone(search: SalesSearchParams): {
  /** Fil au-dessus du titre : « Catalogue / <label> ». */
  label: string;
  /** Complément du titre (« à Pau », « dans le département Gironde (33) »), vide pour la France. */
  phrase: string;
} {
  const department = search.city ? null : departmentFromCode(search.department);
  const departmentName = department ? `${department.name} (${department.code})` : null;
  const location = search.city || departmentName || search.department || search.query || FRANCE;
  const phrase =
    location === FRANCE
      ? ""
      : departmentName
        ? ` dans le département ${departmentName}`
        : ` à ${location}`;
  // La carte borne la recherche : le fil le dit, le titre garde le lieu choisi.
  return { label: search.viewport ? "Zone choisie sur la carte" : location, phrase };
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
  const { phrase } = catalogueZone(search);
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
 * En-tête du catalogue : le fil de la zone, le titre en phrase, et à droite (dessous sur mobile) le
 * chapô court pour qui n'a pas l'offre Analyse, puis les actions de la recherche (alerte, export CSV),
 * avec leurs droits inchangés. Le bandeau « Votre suivi » d'un abonné vient sous le titre.
 */
export function SalesCatalogueHead({
  search,
  total,
  week,
  lede = false,
  followed,
  actions,
}: {
  search: SalesSearchParams;
  total: number | null;
  week: number | null;
  /** Chapô court (visiteur et offre Découverte). */
  lede?: boolean;
  /** Bandeau « Votre suivi » (offre Analyse). */
  followed?: ReactNode;
  actions?: ReactNode;
}) {
  const { label } = catalogueZone(search);
  return (
    <div className="grid items-end gap-x-14 gap-y-5 px-(--page-gutter) pb-5 pt-1 lg:grid-cols-[minmax(0,1fr)_22.5rem] lg:pb-10 lg:pt-8">
      <div className="min-w-0">
        <p className="text-sm text-ink-soft">
          Catalogue <span className="mx-1.5 opacity-60">/</span> {label}
        </p>
        <h1 className="title-page mt-4 text-brand-navy lg:mt-7">
          <CatalogueTitle search={search} total={total} week={week} />
        </h1>
        {followed}
      </div>
      {lede || actions ? (
        <div className="grid justify-items-start gap-3">
          {lede ? (
            <p className="hidden text-ink-soft sm:block">
              Au tribunal, chez le notaire et ventes de l’État, réunies au même endroit, avec leur
              position sur la carte.
            </p>
          ) : null}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
