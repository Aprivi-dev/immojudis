import Link from "next/link";
import { Terme } from "@/components/ceiling/Terme";
import { Breadcrumb } from "@/components/Breadcrumb";
import { DepartmentPointMap } from "@/components/departments/DepartmentPointMap";
import { UpcomingSaleWeeks } from "@/components/departments/UpcomingSaleWeeks";
import { UnderstandBlock } from "@/components/UnderstandBlock";
import { buttonClasses } from "@/components/ui/primitives";
import { nextDaySales, type DepartmentRef, type DepartmentSale } from "@/lib/department-pages";
import { departmentIn } from "@/lib/department-grammar";
import { departmentShape } from "@/lib/department-points.server";
import { formatDate, formatStartingPrice } from "@/lib/format";
import { counted } from "@/lib/format/counted";
import { saleTribunalBar } from "@/lib/lawyer-bar";
import { pathWithSearch } from "@/lib/navigation";
import {
  tribunalPriceFigure,
  tribunalSampleLabel,
  type PublicTribunalActivity,
} from "@/lib/public-tribunal-activity";
import { understandingAndRotatingResources } from "@/lib/resource-related";
import {
  emptyTribunalAnswer,
  nearbySalesArea,
  nearbySalesCount,
  tribunalAnswer,
  type TribunalNearbySales,
} from "@/lib/tribunal-page-content";
import {
  TRIBUNAL_PAGES_PATH,
  atTribunalOf,
  hasReadableTribunalName,
  tribunalLongName,
  tribunalNameInSentence,
  tribunalPagePath,
  tribunalPlaceName,
  type TribunalPage,
} from "@/lib/tribunal-pages";
import { cn } from "@/lib/utils";
import { TribunalAlert } from "./tribunal-alert";
import { BiddingReserves, TribunalBidding, type TribunalLawyersLink } from "./tribunal-bidding";

const count = new Intl.NumberFormat("fr-FR");

const FIGURE_LABEL = "text-sm text-ink-soft";
const FIGURE = "figure mt-1.5 text-3xl sm:text-4xl";

function saleWord(total: number): string {
  return total > 1 ? "ventes" : "vente";
}

/**
 * Contenu de la page d'un tribunal. Les chiffres viennent de l'activité publique des tribunaux
 * (le catalogue public seulement) et la liste des ventes de la même source de visibilité. La page répond
 * d'abord à la recherche (combien de ventes, la prochaine audience), puis liste les ventes ; les réserves
 * sont réunies en bas. Sans vente au tribunal, la liste est celle des ventes proches.
 */
export function TribunalView({
  tribunal,
  nextAudience,
  sales,
  salesAvailable,
  countMayIncludeDuplicates = false,
  department,
  nearbySales,
  nearbyTribunals,
  generatedAt,
  pagePath,
}: {
  tribunal: PublicTribunalActivity;
  /** Prochaine audience hors vente reportée (voir `nextAudienceDate`). */
  nextAudience: string | null;
  sales: readonly DepartmentSale[];
  /** Faux quand la liste n'a pas pu être lue : la page garde ses chiffres et renvoie vers la recherche. */
  salesAvailable: boolean;
  /** Vrai quand le total vient de l'activité publique, qui peut compter deux fois une vente à deux sources. */
  countMayIncludeDuplicates?: boolean;
  department: DepartmentRef | null;
  /** Ventes du département et des départements limitrophes : vide quand le tribunal a des ventes. */
  nearbySales: TribunalNearbySales;
  /** Autres tribunaux à ventes du département, au besoin complétés par ceux des départements limitrophes. */
  nearbyTribunals: { pages: readonly TribunalPage[]; beyondDepartment: boolean };
  generatedAt: Date;
  /** Adresse de la page (celle du canonical) ; à défaut, l'adresse déduite du nom du tribunal. */
  pagePath?: string;
}) {
  const total = tribunal.upcomingCount;
  const priceFigure = tribunalPriceFigure(tribunal);
  const place = tribunalPlaceName(tribunal.searchName || tribunal.name);
  const longName = tribunalLongName(tribunal);
  const updated = formatDate(generatedAt.toISOString(), null);
  const nextSales = nextDaySales(sales, generatedAt);
  const returnTo = pagePath ?? tribunalPagePath(tribunal.code, tribunal);
  const hasNearbySales = nearbySalesCount(nearbySales) > 0;
  // Un tribunal sans nom lisible : la recherche par nom ne le trouverait pas (le « nom » est son code).
  const searchHref = hasReadableTribunalName(tribunal)
    ? pathWithSearch("/sales", { tribunal: tribunal.searchName })
    : "/sales";
  const listed = sales.length;
  const searchLabel = !hasReadableTribunalName(tribunal)
    ? "Voir les ventes"
    : listed < total
      ? `Voir ${total > 1 ? `les ${count.format(total)} ventes` : "la vente"} du tribunal`
      : `Voir ${total > 1 ? "les ventes" : "la vente"} sur la carte`;
  // L'annuaire filtré sur le barreau du tribunal (« Tribunal judiciaire de Bobigny » → Bobigny,
  // « Tribunal de première instance de Papeete » → Papeete). À défaut de barreau lisible (tribunal
  // sans nom, nom dont le siège ne se lit pas), le département, sinon l'annuaire entier.
  const bar = hasReadableTribunalName(tribunal) ? saleTribunalBar(longName) : null;
  // Format de l'annuaire : `/avocats?bar=<barreau encodé>` (voir `lawyer-directory-search.ts`).
  const lawyers: TribunalLawyersLink = bar
    ? { href: `/avocats?bar=${encodeURIComponent(bar)}`, scope: "bar" }
    : {
        href: pathWithSearch("/avocats", { department: department?.code }),
        scope: department ? "department" : "all",
      };
  const where = department ? departmentIn(department) : null;

  const departmentLink =
    department && where ? (
      <Link href={department.path} className="text-action">
        Ventes aux enchères {where}
      </Link>
    ) : null;
  const types = [
    { count: tribunal.houseCount, word: "maison" },
    { count: tribunal.apartmentCount, word: "appartement" },
    { count: tribunal.otherCount, word: "autre bien" },
  ].filter((type) => type.count > 0);
  const shape = department ? departmentShape(department.code) : null;

  return (
    <main id="contenu" data-flush-footer>
      <header className="grid gap-x-10 gap-y-8 px-(--page-gutter) pb-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.6fr)] lg:pb-14">
        <div className="min-w-0">
          <Breadcrumb trail={[{ label: "Tribunaux", href: TRIBUNAL_PAGES_PATH }]} current={place} />
          <h1 className="title-page mt-6 lg:mt-8">
            {`Ventes aux enchères immobilières ${atTribunalOf(tribunal)}`}
          </h1>
          <p className="mt-4 max-w-[42rem] text-lg text-ink-soft">
            {total > 0
              ? tribunalAnswer(tribunal, nextSales)
              : emptyTribunalAnswer(tribunal, department, nearbySales, generatedAt)}
          </p>
          {total > 0 ? (
            <dl className="mt-8 grid gap-x-11 gap-y-6 sm:flex sm:flex-wrap">
              {/* La phrase d'ouverture donne déjà cette date quand la liste des ventes est lue. */}
              {nextAudience && nextSales.length === 0 ? (
                <div>
                  <dt className={FIGURE_LABEL}>Prochaine audience</dt>
                  <dd className={FIGURE}>{formatDate(nextAudience, null)}</dd>
                </div>
              ) : null}
              {priceFigure.kind === "none" ? null : (
                <div>
                  <dt className={FIGURE_LABEL}>
                    <Terme terme="mise-a-prix">
                      {priceFigure.kind === "median"
                        ? "Mise à prix médiane"
                        : "Mise à prix observée"}
                    </Terme>
                  </dt>
                  <dd className={FIGURE}>
                    {priceFigure.kind === "median"
                      ? formatStartingPrice(priceFigure.median)
                      : `${formatStartingPrice(priceFigure.min)} – ${formatStartingPrice(priceFigure.max)}`}
                  </dd>
                  {priceFigure.kind === "range" ? (
                    <dd className="mt-1.5 text-caption text-ink-soft">
                      fourchette sur {tribunalSampleLabel(priceFigure.sampleSize)}
                    </dd>
                  ) : null}
                </div>
              )}
              {types.length > 0 ? (
                <div>
                  <dt className={FIGURE_LABEL}>Types de bien</dt>
                  <dd className="mt-1.5 font-semibold">
                    {types.map((type) => counted(type.count, type.word)).join(", ")}
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : null}
        </div>
        {shape ? (
          <figure className="grid justify-items-center max-lg:hidden">
            <DepartmentPointMap
              shape={shape}
              tribunals={[{ activity: tribunal, path: returnTo }]}
              className="[--map-height:22rem]"
            />
          </figure>
        ) : null}
      </header>

      {total > 0 ? (
        <section
          aria-labelledby="ventes"
          className="border-t border-rule px-(--page-gutter) py-10 lg:py-14"
        >
          <h2 id="ventes" className="title-section">
            Calendrier des ventes à venir
          </h2>
          {listed > 0 ? (
            <UpcomingSaleWeeks sales={sales} now={generatedAt} returnTo={returnTo} showDepartment />
          ) : (
            <p className="mt-5 max-w-[45rem] text-lg text-ink-soft">
              {!salesAvailable
                ? "La liste des ventes est momentanément indisponible."
                : // Les chiffres et la liste viennent de deux lectures, mises à jour séparément : ne pas affirmer qu'il n'y a rien.
                  "Le détail des ventes n’est pas disponible pour le moment."}
            </p>
          )}
          {countMayIncludeDuplicates ? (
            <p className="mt-6 text-note text-ink-soft">
              Le total peut compter une même vente publiée par deux sources.
            </p>
          ) : null}
          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
            <Link href={searchHref} className={buttonClasses({ variant: "primary", size: "lg" })}>
              {searchLabel}
            </Link>
            {departmentLink}
          </div>
        </section>
      ) : (
        <section
          aria-labelledby={hasNearbySales ? "ventes" : undefined}
          className="border-t border-rule px-(--page-gutter) py-10 lg:py-14"
        >
          {department && hasNearbySales ? (
            <h2 id="ventes" className="title-section">
              {`Ventes à venir relevées ${nearbySalesArea(department, nearbySales)}`}
            </h2>
          ) : null}
          {nearbySales.own.length > 0 ? (
            <UpcomingSaleWeeks
              sales={nearbySales.own}
              now={generatedAt}
              returnTo={returnTo}
              showDepartment
            />
          ) : null}
          {nearbySales.own.length > 0 && nearbySales.neighbors.length > 0 ? (
            <h3 className="title-row mt-12">Dans les départements voisins</h3>
          ) : null}
          {nearbySales.neighbors.length > 0 ? (
            <UpcomingSaleWeeks
              sales={nearbySales.neighbors}
              now={generatedAt}
              returnTo={returnTo}
              showDepartment
            />
          ) : null}
          <div
            className={cn("flex flex-wrap items-center gap-x-6 gap-y-3", hasNearbySales && "mt-8")}
          >
            <Link href="/sales" className={buttonClasses({ variant: "primary", size: "lg" })}>
              Voir les ventes
            </Link>
            {departmentLink}
          </div>
        </section>
      )}

      <div className="px-(--page-gutter)">
        <TribunalBidding tribunal={tribunal} lawyers={lawyers} department={department} />
        <UnderstandBlock articles={understandingAndRotatingResources(tribunal.code)}>
          {nearbyTribunals.pages.length > 0 ? (
            <>
              <h3 className="title-row mt-10 mb-4">
                {nearbyTribunals.beyondDepartment || !where
                  ? "Tribunaux proches"
                  : `Autres tribunaux ${where}`}
              </h3>
              <ul className="border-b border-rule">
                {nearbyTribunals.pages.map(({ activity, path }) => (
                  <li key={path}>
                    <Link href={path} className="ruled-link">
                      <span>
                        {tribunalLongName(activity)}{" "}
                        <span className="font-normal text-ink-soft">
                          ({count.format(activity.upcomingCount)} {saleWord(activity.upcomingCount)}
                          )
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </UnderstandBlock>
        <p className="flex flex-wrap gap-x-8 border-t border-rule py-6">
          <Link href={TRIBUNAL_PAGES_PATH} className="text-action">
            Tous les tribunaux
          </Link>
          <Link href="/audiences-a-venir" className="text-action">
            Audiences des 30 prochains jours
          </Link>
          <Link href={lawyers.href} className="text-action">
            Avocats
          </Link>
        </p>
        {/* Réserves relues juridiquement : elles se déplacent, elles ne se réécrivent pas ici. */}
        <section
          aria-label="Réserves"
          className="grid max-w-[45rem] gap-3 pb-10 text-sm text-ink-soft"
        >
          <p>
            Dates relevées dans les annonces ; une vente peut être reportée ou annulée. Cette page
            rassemble les ventes immobilières aux enchères à venir référencées par Immojudis pour le{" "}
            {tribunalNameInSentence(tribunal)}. Les chiffres sont calculés sur le catalogue public
            {updated ? ` au ${updated}` : ""} et peuvent évoluer ; seuls le cahier des conditions de
            vente et les pièces officielles font foi. Ces informations ne constituent pas un conseil
            juridique.
          </p>
          <BiddingReserves tribunal={tribunal} />
        </section>
      </div>

      <TribunalAlert
        tribunal={
          hasReadableTribunalName(tribunal) ? { searchName: tribunal.searchName, longName } : null
        }
        department={department && where ? { code: department.code, where } : null}
      />
    </main>
  );
}
