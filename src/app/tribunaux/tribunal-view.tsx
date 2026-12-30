import Link from "next/link";
import { Terme } from "@/components/ceiling/Terme";
import { Breadcrumb } from "@/components/Breadcrumb";
import { DepartmentPointMap } from "@/components/departments/DepartmentPointMap";
import { UpcomingSaleWeeks } from "@/components/departments/UpcomingSaleWeeks";
import { PointCounts } from "@/components/PointCounts";
import { UnderstandBlock } from "@/components/UnderstandBlock";
import { buttonClasses } from "@/components/ui/primitives";
import { nextDaySales, type DepartmentRef, type DepartmentSale } from "@/lib/department-pages";
import { departmentIn } from "@/lib/department-grammar";
import { departmentShape } from "@/lib/department-points.server";
import { formatDate, formatStartingPrice } from "@/lib/format";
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
import { TribunalBidding, type TribunalLawyersLink } from "./tribunal-bidding";

const count = new Intl.NumberFormat("fr-FR");

const TEXT_LINK = "font-semibold text-gold-text underline underline-offset-4";
const FIGURE = "figure mt-2 block text-[2.5rem] lg:text-5xl";

function saleWord(total: number): string {
  return total > 1 ? "ventes" : "vente";
}

/** Au-dessus de toute liste : les réserves complètes sont dessous. */
function DatesNote() {
  return (
    <p className="mt-4 text-note text-ink-soft">
      Dates relevées dans les annonces ; une vente peut être reportée ou annulée.
    </p>
  );
}

function HearingsLink() {
  return (
    <Link href="/audiences-a-venir" className={buttonClasses({ variant: "secondary", size: "lg" })}>
      Audiences des prochains jours
    </Link>
  );
}

/**
 * Contenu de la page d'un tribunal. Les chiffres viennent de l'activité publique des tribunaux
 * (le catalogue public seulement) et la liste des ventes de la même source de visibilité. La page répond
 * d'abord à la recherche (combien de ventes, la prochaine audience), puis liste les ventes ; les chiffres
 * et les réserves viennent après. Sans vente au tribunal, la liste est celle des ventes proches.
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
  const nextDate = formatDate(nextAudience, "Non connue", nextSales[0]?.timeZone);
  const returnTo = pagePath ?? tribunalPagePath(tribunal.code, tribunal);
  const hasNearbySales = nearbySalesCount(nearbySales) > 0;
  // Un tribunal sans nom lisible : la recherche par nom ne le trouverait pas (le « nom » est son code).
  const searchHref = hasReadableTribunalName(tribunal)
    ? pathWithSearch("/sales", { tribunal: tribunal.searchName })
    : "/sales";
  const listed = sales.length;
  const partialList = listed > 0 && listed < total;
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
      <p>
        <Link href={department.path} className="text-action">
          Ventes aux enchères {where}
        </Link>
      </p>
    ) : null;
  // Réserves relues juridiquement : elles se déplacent, elles ne se réécrivent pas ici.
  const reserves = (
    <p className="max-w-[45rem] text-sm text-ink-soft">
      Cette page rassemble les ventes immobilières aux enchères à venir référencées par Immojudis
      pour le {tribunalNameInSentence(tribunal)}. Les chiffres sont calculés sur le catalogue public
      {updated ? ` au ${updated}` : ""} et peuvent évoluer ; seuls le cahier des conditions de vente
      et les pièces officielles font foi. Ces informations ne constituent pas un conseil juridique.
    </p>
  );
  const types = [
    { label: "Maisons", count: tribunal.houseCount },
    { label: "Appartements", count: tribunal.apartmentCount },
    { label: "Autres biens", count: tribunal.otherCount },
  ].filter((type) => type.count > 0);

  const shape = department ? departmentShape(department.code) : null;
  const listNote = "max-w-[45rem] text-note text-ink-soft";

  return (
    <main id="contenu" data-flush-footer>
      <header className="grid items-center gap-x-10 gap-y-10 px-(--page-gutter) pb-16 lg:min-h-[40rem] lg:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)] lg:pb-20">
        <div className="min-w-0 self-stretch">
          <Breadcrumb trail={[{ label: "Tribunaux", href: TRIBUNAL_PAGES_PATH }]} current={place} />
          <h1 className="title-page mt-6 lg:mt-8">
            {`${total > 0 ? "Prochaines ventes" : "Ventes"} aux enchères immobilières ${atTribunalOf(tribunal)}`}
          </h1>
          <div className="mt-6 grid max-w-[42rem] gap-4 text-lg text-ink-soft">
            <p>
              {total > 0
                ? tribunalAnswer(tribunal, nextSales)
                : emptyTribunalAnswer(tribunal, department, nearbySales, generatedAt)}
            </p>
            <p>
              Cette page ne liste que des biens immobiliers : maisons, appartements, immeubles,
              terrains, locaux. Les ventes de meubles, de véhicules ou de matériel n’y figurent pas,
              même après une liquidation judiciaire.
            </p>
          </div>
        </div>
        {shape ? (
          <figure className="grid justify-items-center gap-6 max-lg:px-6">
            <DepartmentPointMap
              shape={shape}
              tribunals={[{ activity: tribunal, path: returnTo }]}
              className="[--map-height:22rem] lg:[--map-height:32rem]"
            />
            <figcaption className="text-sm text-ink-soft">Tribunaux judiciaires</figcaption>
          </figure>
        ) : null}
      </header>

      {total > 0 ? (
        <>
          <section
            aria-labelledby="ventes"
            className="border-t border-rule px-(--page-gutter) py-14 lg:py-20"
          >
            <h2 id="ventes" className="title-section">
              Calendrier des ventes à venir
            </h2>
            {listed > 0 ? (
              <>
                <DatesNote />
                <UpcomingSaleWeeks
                  sales={sales}
                  now={generatedAt}
                  returnTo={returnTo}
                  showDepartment
                />
              </>
            ) : (
              <p className="mt-5 max-w-[45rem] text-lg text-ink-soft">
                {!salesAvailable
                  ? "La liste des ventes est momentanément indisponible."
                  : // Les chiffres et la liste viennent de deux lectures, mises à jour séparément : ne pas affirmer qu'il n'y a rien.
                    "Le détail des ventes n’est pas disponible pour le moment."}{" "}
                <Link href={searchHref} className={TEXT_LINK}>
                  Voir les ventes du tribunal dans la recherche
                </Link>
                .
              </p>
            )}
            <div className="mt-6 grid gap-4">
              {partialList ? (
                <p className={listNote}>
                  Les {count.format(listed)} prochaines ventes sont listées ici ; les autres sont
                  dans{" "}
                  <Link href={searchHref} className={TEXT_LINK}>
                    la recherche du tribunal
                  </Link>
                  .
                </p>
              ) : null}
              {departmentLink}
              {reserves}
            </div>
          </section>

          <section
            aria-labelledby="chiffres"
            className="on-dark bg-ink-black px-(--page-gutter) py-16 lg:py-24"
          >
            <h2 id="chiffres" className="title-section">
              Dans le catalogue Immojudis
            </h2>
            <dl className="mt-10 grid gap-x-16 gap-y-8 border-t border-rule pt-8 sm:grid-cols-3">
              <div>
                <dt className="text-ink-soft">Ventes à venir</dt>
                <dd className={FIGURE}>{count.format(total)}</dd>
              </div>
              <div>
                <dt className="text-ink-soft">Prochaine audience</dt>
                <dd className={FIGURE}>{nextDate}</dd>
              </div>
              <div>
                <dt className="text-ink-soft">
                  <Terme terme="mise-a-prix">
                    {priceFigure.kind === "median"
                      ? "Mise à prix médiane"
                      : priceFigure.kind === "range"
                        ? "Mise à prix observée"
                        : "Mise à prix"}
                  </Terme>
                </dt>
                <dd>
                  <span className={FIGURE}>
                    {priceFigure.kind === "median"
                      ? formatStartingPrice(priceFigure.median)
                      : priceFigure.kind === "range"
                        ? `${formatStartingPrice(priceFigure.min)} – ${formatStartingPrice(priceFigure.max)}`
                        : "—"}
                  </span>
                  {priceFigure.kind === "median" ? null : (
                    <span className="mt-2 block text-sm text-ink-soft">
                      {priceFigure.kind === "range"
                        ? `fourchette sur ${tribunalSampleLabel(priceFigure.sampleSize)} (médiane dès 10)`
                        : `${tribunalSampleLabel(priceFigure.sampleSize)} : trop peu pour un chiffre (fourchette dès 5, médiane dès 10)`}
                    </span>
                  )}
                </dd>
              </div>
            </dl>
            {types.length > 0 ? (
              <PointCounts
                className="mt-12 max-w-[60rem]"
                width={560}
                unit={saleWord}
                items={types.map(({ label, count }) => ({ key: label, label, count }))}
              />
            ) : null}
            {countMayIncludeDuplicates ? (
              <p className="mt-8 text-note text-ink-soft">
                Le total peut compter une même vente publiée par deux sources.
              </p>
            ) : null}
            <div className="mt-10 flex flex-wrap gap-3">
              <Link href={searchHref} className={buttonClasses({ variant: "primary", size: "lg" })}>
                Voir {total > 1 ? `les ${count.format(total)} ventes` : "la vente"} dans la
                recherche
              </Link>
              <HearingsLink />
            </div>
          </section>
        </>
      ) : (
        <section
          aria-labelledby="ventes"
          className="border-t border-rule px-(--page-gutter) py-14 lg:py-20"
        >
          <h2 id="ventes" className="title-section">
            {department && hasNearbySales
              ? `Ventes à venir relevées ${nearbySalesArea(department, nearbySales)}`
              : "Calendrier des ventes à venir"}
          </h2>
          {hasNearbySales ? <DatesNote /> : null}
          {nearbySales.own.length > 0 ? (
            <UpcomingSaleWeeks
              sales={nearbySales.own}
              now={generatedAt}
              returnTo={returnTo}
              showDepartment
            />
          ) : null}
          {nearbySales.own.length > 0 && nearbySales.neighbors.length > 0 ? (
            <h3 className="title-row mt-14">Dans les départements voisins</h3>
          ) : null}
          {nearbySales.neighbors.length > 0 ? (
            <UpcomingSaleWeeks
              sales={nearbySales.neighbors}
              now={generatedAt}
              returnTo={returnTo}
              showDepartment
            />
          ) : null}
          <div className="mt-6 grid gap-4">
            <p className={listNote}>
              {hasNearbySales
                ? "Dès que nous relevons une vente à ce tribunal, elle est listée ici."
                : "Cette page reste disponible : elle se remplit dès que nous relevons une vente à ce tribunal."}
            </p>
            {departmentLink}
            <div className="flex flex-wrap gap-3 py-2">
              <Link href="/sales" className={buttonClasses({ variant: "primary", size: "lg" })}>
                Chercher d’autres ventes
              </Link>
              <HearingsLink />
            </div>
            {reserves}
          </div>
        </section>
      )}

      <div className={cn("px-(--page-gutter)", total > 0 && "[&>section:first-child]:border-t-0")}>
        <TribunalBidding
          tribunal={tribunal}
          lawyers={lawyers}
          department={department}
          sales={sales}
          partial={partialList}
        />
        <UnderstandBlock
          intro="Une vente judiciaire suit des règles précises : avocat obligatoire, dossier à lire avant la visite, frais en plus du prix. Ces pages les expliquent."
          articles={understandingAndRotatingResources(tribunal.code)}
        >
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
          <Link href={lawyers.href} className="text-action">
            Avocats
          </Link>
        </p>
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
