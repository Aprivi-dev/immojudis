import Link from "next/link";
import { Terme } from "@/components/ceiling/Terme";
import { SaleDetailLink } from "@/components/SaleDetailLink";
import { UnderstandBlock, type UnderstandLink } from "@/components/UnderstandBlock";
import { Card, PageShell, buttonClasses } from "@/components/ui/primitives";
import {
  departmentPriceLabel,
  departmentSaleDateText,
  nextDaySales,
  type DepartmentRef,
  type DepartmentSale,
} from "@/lib/department-pages";
import { departmentIn } from "@/lib/department-grammar";
import { formatDate, formatStartingPrice, propertyTypeLabel, unbrokenTime } from "@/lib/format";
import { saleTribunalBar } from "@/lib/lawyer-bar";
import { pathWithSearch } from "@/lib/navigation";
import {
  tribunalPriceFigure,
  tribunalSampleLabel,
  type PublicTribunalActivity,
} from "@/lib/public-tribunal-activity";
import { understandingAndRotatingResources } from "@/lib/resource-related";
import { saleDisplayTime, seoSurface } from "@/lib/seo";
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
import { TribunalAlert } from "./tribunal-alert";
import { TribunalBidding, type TribunalLawyersLink } from "./tribunal-bidding";

const count = new Intl.NumberFormat("fr-FR");

function saleWord(total: number): string {
  return total > 1 ? "ventes" : "vente";
}

/** Au-dessus de toute liste : les réserves complètes sont dessous. */
function DatesNote() {
  return (
    <p className="mt-2 text-sm text-ink-soft">
      Dates relevées dans les annonces ; une vente peut être reportée ou annulée.
    </p>
  );
}

function HearingsLink() {
  return (
    <Link href="/audiences-a-venir" className={buttonClasses({ variant: "secondary", size: "md" })}>
      Audiences des prochains jours
    </Link>
  );
}

/** Les ventes d'une liste, une par ligne ; `department` n'est porté que par les ventes proches. */
function SaleRows({
  sales,
  returnTo,
}: {
  sales: readonly (DepartmentSale & { department?: string | null })[];
  returnTo: string;
}) {
  return (
    <ul className="mt-3 divide-y divide-line">
      {sales.map((sale) => {
        const dateText = departmentSaleDateText(sale, {
          date: formatDate(sale.saleDate, null, sale.timeZone),
          time: unbrokenTime(saleDisplayTime(sale.saleDate, sale.timeZone)),
        });
        const surface = seoSurface(sale.surfaceM2);
        return (
          <li key={sale.id} className="py-3">
            <SaleDetailLink
              saleId={sale.id.toLowerCase()}
              returnTo={returnTo}
              className="grid gap-1 sm:grid-cols-[1fr_auto] sm:items-baseline sm:gap-4"
            >
              <span className="min-w-0">
                <span className="font-semibold underline-offset-4 hover:underline">
                  {sale.city || "Commune à confirmer"}
                  {sale.department ? ` (${sale.department})` : ""}
                </span>
                <span className="block text-sm text-ink-soft">
                  {[
                    propertyTypeLabel(sale.propertyType),
                    surface,
                    dateText,
                    sale.status === "unknown" ? "Statut à confirmer" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <span className="text-sm tabular-nums">
                <span className="text-ink-soft">{departmentPriceLabel(sale)} </span>
                <span className="font-semibold">{formatStartingPrice(sale.startingPriceEur)}</span>
              </span>
            </SaleDetailLink>
          </li>
        );
      })}
    </ul>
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

  const nearby: UnderstandLink[] = nearbyTribunals.pages.map(({ activity, path }) => ({
    href: path,
    label: tribunalLongName(activity),
    detail: `(${count.format(activity.upcomingCount)} ${saleWord(activity.upcomingCount)})`,
  }));
  const departmentLink =
    department && where ? (
      <p className="mt-4">
        <Link href={department.path} className="font-semibold text-gold-text underline">
          Ventes aux enchères {where}
        </Link>
      </p>
    ) : null;
  // Réserves relues juridiquement : elles se déplacent, elles ne se réécrivent pas ici.
  const reserves = (
    <p className="mt-4 text-sm text-ink-soft">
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

  return (
    <PageShell
      eyebrow="Tribunaux judiciaires"
      title={`${total > 0 ? "Prochaines ventes" : "Ventes"} aux enchères immobilières ${atTribunalOf(tribunal)}`}
      description={
        <>
          <p>
            {total > 0
              ? tribunalAnswer(tribunal, nextSales)
              : emptyTribunalAnswer(tribunal, department, nearbySales, generatedAt)}
          </p>
          <p className="mt-2">
            Cette page ne liste que des biens immobiliers : maisons, appartements, immeubles,
            terrains, locaux. Les ventes de meubles, de véhicules ou de matériel n’y figurent pas,
            même après une liquidation judiciaire.
          </p>
        </>
      }
    >
      <nav aria-label="Fil d’Ariane" className="mb-6 text-sm text-ink-soft">
        <ol className="flex flex-wrap items-center gap-x-2">
          <li>
            <Link href="/" className="hover:underline">
              Accueil
            </Link>
          </li>
          <li aria-hidden>/</li>
          <li>
            <Link href={TRIBUNAL_PAGES_PATH} className="hover:underline">
              Tribunaux
            </Link>
          </li>
          <li aria-hidden>/</li>
          <li aria-current="page">{place}</li>
        </ol>
      </nav>

      <div className="grid gap-5">
        {total > 0 ? (
          <>
            <Card as="section" aria-labelledby="ventes">
              <h2 id="ventes" className="font-display text-2xl font-semibold">
                Calendrier des ventes à venir
              </h2>
              {listed > 0 ? (
                <>
                  <DatesNote />
                  <SaleRows sales={sales} returnTo={returnTo} />
                </>
              ) : (
                <p className="mt-3 text-ink-soft">
                  {!salesAvailable
                    ? "La liste des ventes est momentanément indisponible."
                    : // Les chiffres et la liste viennent de deux lectures, mises à jour séparément : ne pas affirmer qu'il n'y a rien.
                      "Le détail des ventes n’est pas disponible pour le moment."}{" "}
                  <Link href={searchHref} className="font-semibold text-gold-text underline">
                    Voir les ventes du tribunal dans la recherche
                  </Link>
                  .
                </p>
              )}
              {partialList ? (
                <p className="mt-4 text-sm text-ink-soft">
                  Les {count.format(listed)} prochaines ventes sont listées ici ; les autres sont
                  dans{" "}
                  <Link href={searchHref} className="font-semibold text-gold-text underline">
                    la recherche du tribunal
                  </Link>
                  .
                </p>
              ) : null}
              {departmentLink}
              {reserves}
            </Card>

            <Card as="section" aria-labelledby="chiffres">
              <h2 id="chiffres" className="font-display text-2xl font-semibold">
                Dans le catalogue Immojudis
              </h2>
              <dl className="mt-4 grid gap-4 sm:grid-cols-3">
                <div>
                  <dt className="text-sm text-ink-soft">Ventes à venir</dt>
                  <dd className="mt-1 text-2xl font-semibold tabular-nums">
                    {count.format(total)}
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-soft">Prochaine audience</dt>
                  <dd className="mt-1 text-lg font-semibold">{nextDate}</dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-soft">
                    <Terme terme="mise-a-prix">
                      {priceFigure.kind === "median"
                        ? "Mise à prix médiane"
                        : priceFigure.kind === "range"
                          ? "Mise à prix observée"
                          : "Mise à prix"}
                    </Terme>
                  </dt>
                  <dd className="mt-1 text-lg font-semibold tabular-nums">
                    {priceFigure.kind === "median" ? (
                      formatStartingPrice(priceFigure.median)
                    ) : priceFigure.kind === "range" ? (
                      <>
                        {formatStartingPrice(priceFigure.min)} –{" "}
                        {formatStartingPrice(priceFigure.max)}
                        <span className="block text-sm font-normal text-ink-soft">
                          fourchette sur {tribunalSampleLabel(priceFigure.sampleSize)} (médiane dès
                          10)
                        </span>
                      </>
                    ) : (
                      <>
                        —
                        <span className="block text-sm font-normal text-ink-soft">
                          {tribunalSampleLabel(priceFigure.sampleSize)} : trop peu pour un chiffre
                          (fourchette dès 5, médiane dès 10)
                        </span>
                      </>
                    )}
                  </dd>
                </div>
              </dl>
              {types.length > 0 ? (
                <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-1 text-ink-soft">
                  {types.map((type) => (
                    <li key={type.label}>
                      {type.label}{" "}
                      <span className="font-semibold tabular-nums text-foreground">
                        {count.format(type.count)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {countMayIncludeDuplicates ? (
                <p className="mt-3 text-sm text-ink-soft">
                  Le total peut compter une même vente publiée par deux sources.
                </p>
              ) : null}
              <div className="mt-5 flex flex-wrap gap-3">
                <Link
                  href={searchHref}
                  className={buttonClasses({ variant: "primary", size: "md" })}
                >
                  Voir {total > 1 ? `les ${count.format(total)} ventes` : "la vente"} dans la
                  recherche
                </Link>
                <HearingsLink />
              </div>
            </Card>
          </>
        ) : (
          <Card as="section" aria-labelledby="ventes">
            <h2 id="ventes" className="font-display text-2xl font-semibold">
              {department && hasNearbySales
                ? `Ventes à venir relevées ${nearbySalesArea(department, nearbySales)}`
                : "Calendrier des ventes à venir"}
            </h2>
            {hasNearbySales ? <DatesNote /> : null}
            {nearbySales.own.length > 0 ? (
              <SaleRows sales={nearbySales.own} returnTo={returnTo} />
            ) : null}
            {nearbySales.own.length > 0 && nearbySales.neighbors.length > 0 ? (
              <h3 className="mt-5 font-semibold">Dans les départements voisins</h3>
            ) : null}
            {nearbySales.neighbors.length > 0 ? (
              <SaleRows sales={nearbySales.neighbors} returnTo={returnTo} />
            ) : null}
            <p className="mt-3 text-sm text-ink-soft">
              {hasNearbySales
                ? "Dès que nous relevons une vente à ce tribunal, elle est listée ici."
                : "Cette page reste disponible : elle se remplit dès que nous relevons une vente à ce tribunal."}
            </p>
            {departmentLink}
            <div className="mt-5 flex flex-wrap gap-3">
              <Link href="/sales" className={buttonClasses({ variant: "primary", size: "md" })}>
                Chercher d’autres ventes
              </Link>
              <HearingsLink />
            </div>
            {reserves}
          </Card>
        )}

        <TribunalBidding
          tribunal={tribunal}
          lawyers={lawyers}
          department={department}
          sales={sales}
          partial={partialList}
        />

        <TribunalAlert
          tribunal={
            hasReadableTribunalName(tribunal) ? { searchName: tribunal.searchName, longName } : null
          }
          department={department && where ? { code: department.code, where } : null}
        />

        <UnderstandBlock
          articles={understandingAndRotatingResources(tribunal.code)}
          nearbyTitle={
            nearbyTribunals.beyondDepartment || !where
              ? "Tribunaux proches"
              : `Autres tribunaux ${where}`
          }
          nearby={nearby}
        />

        <p className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-ink-soft">
          <Link href={TRIBUNAL_PAGES_PATH} className="font-semibold text-gold-text underline">
            Tous les tribunaux
          </Link>
          <Link href={lawyers.href} className="font-semibold text-gold-text underline">
            Avocats
          </Link>
        </p>
      </div>
    </PageShell>
  );
}
