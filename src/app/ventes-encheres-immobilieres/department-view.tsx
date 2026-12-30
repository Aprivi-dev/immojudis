import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { Breadcrumb } from "@/components/Breadcrumb";
import { DepartmentPointMap } from "@/components/departments/DepartmentPointMap";
import { UpcomingSaleWeeks } from "@/components/departments/UpcomingSaleWeeks";
import { PointCounts } from "@/components/PointCounts";
import { SectorAlertCta } from "@/components/SectorAlertCta";
import { SplitSection } from "@/components/SplitSection";
import { UnderstandBlock } from "@/components/UnderstandBlock";
import { buttonClasses } from "@/components/ui/primitives";
import {
  DEPARTMENT_PAGES_PATH,
  departmentIntro,
  departmentNextDateLabel,
  departmentSearchPath,
  hasFewDepartmentSales,
  isSaleToday,
  type DepartmentRef,
  type DepartmentSaleInput,
  type DepartmentStats,
} from "@/lib/department-pages";
import { departmentIn } from "@/lib/department-grammar";
import { departmentShape } from "@/lib/department-points.server";
import { formatDate, formatStartingPrice, formatWeekday, unbrokenTime } from "@/lib/format";
import { pathWithSearch } from "@/lib/navigation";
import { OBSERVATORY_PATH, OBSERVATORY_TITLE } from "@/lib/observatory";
import {
  departmentAdjudications,
  departmentTrend,
  formatChange,
  isDeclineConfirmed,
} from "@/lib/observatory-departments.server";
import { OBSERVATORY_SOURCES, yearLabel } from "@/lib/observatory-results.server";
import { understandingAndRotatingResources } from "@/lib/resource-related";
import { saleDisplayTime } from "@/lib/seo";
import {
  atTribunalOf,
  hasReadableTribunalName,
  tribunalNameInSentence,
  type TribunalPage,
} from "@/lib/tribunal-pages";
import { cn } from "@/lib/utils";

const count = new Intl.NumberFormat("fr-FR");

const TEXT_LINK = "font-semibold text-gold-text underline underline-offset-4";

const average = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });

function saleWord(total: number): string {
  return total > 1 ? "ventes" : "vente";
}

/**
 * Les adjudications enregistrées dans le département depuis 2014, repliées (absentes là où DVF ne couvre
 * pas). Elles restent dans la page : un département sans vente à venir est indexé pour cet historique
 * (`department-indexing.server.ts`).
 */
function AdjudicationHistory({ department, where }: { department: DepartmentRef; where: string }) {
  const years = departmentAdjudications(department.code);
  if (!years) return null;
  const trend = departmentTrend(department);
  const total = years.reduce((sum, year) => sum + year.count, 0);
  const first = years[0].year;
  const last = years[years.length - 1].year;
  return (
    <details className="border-t border-rule">
      <summary className="ruled-link border-t-0">
        Adjudications {where} depuis {first}
      </summary>
      <div className="grid gap-6 pb-10 text-note text-ink-soft">
        <p className="max-w-[45rem]">
          De {first} à {yearLabel(last)}, la base publique des ventes (DVF) enregistre{" "}
          <strong className="font-semibold text-foreground">
            {count.format(total)} adjudications immobilières
          </strong>{" "}
          {where} : ventes des tribunaux, des notaires et de personnes publiques.
        </p>
        <dl className="grid grid-cols-2 gap-x-8 sm:grid-cols-3 lg:grid-cols-6">
          {years.map(({ year, count: adjudications }) => (
            <div key={year} className="flex justify-between gap-3 border-t border-rule py-2">
              <dt>{yearLabel(year)}</dt>
              <dd className="font-semibold text-foreground tabular-nums">
                {count.format(adjudications)}
              </dd>
            </div>
          ))}
        </dl>
        {trend ? (
          <p className="max-w-[45rem]">
            Le nombre annuel moyen passe de {average.format(trend.firstAverage)} en 2014-2015 à{" "}
            {average.format(trend.lastAverage)} en 2023-2024 (2024 provisoire), soit{" "}
            {formatChange(trend.change)} (intervalle à 95 % : de {formatChange(trend.changeLow)} à{" "}
            {formatChange(trend.changeHigh)}
            ).
            {isDeclineConfirmed(trend)
              ? null
              : trend.changeHigh < 0
                ? " Cette baisse ne se confirme pas avec d’autres années de comparaison."
                : " Cette évolution n’est pas confirmée : elle peut tenir aux variations habituelles d’une année à l’autre."}
          </p>
        ) : null}
        <p className="max-w-[45rem]">
          Dans un département qui compte peu d’adjudications, quelques dossiers suffisent à faire
          varier le nombre d’une année à l’autre. Source :{" "}
          <Link href={OBSERVATORY_PATH} className={TEXT_LINK}>
            {OBSERVATORY_TITLE}
          </Link>
          , d’après {OBSERVATORY_SOURCES.volumes}.
        </p>
      </div>
    </details>
  );
}

/** Un chiffre du département : son libellé, sa valeur, sa précision. */
function Figure({ label, value, note }: { label: string; value: string; note?: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 border-t border-rule py-3 sm:block sm:border-0 sm:py-0">
      <dt className="text-sm text-ink-soft">{label}</dt>
      <dd className="figure row-span-2 text-right text-3xl sm:mt-1.5 sm:text-left sm:text-4xl">
        {value}
      </dd>
      {note ? <dd className="col-start-1 text-caption text-ink-soft sm:mt-1.5">{note}</dd> : null}
    </div>
  );
}

/**
 * Contenu d'une page de département. Les chiffres viennent du catalogue public à venir
 * (`department-pages.ts`), sauf l'historique des adjudications (`observatory-departments.server.ts`) ; le
 * texte d'introduction reste générique et factuel.
 */
export function DepartmentView({
  department,
  stats,
  tribunals,
  generatedAt,
  neighbors,
  nearbySales,
}: {
  department: DepartmentRef;
  stats: DepartmentStats | null;
  /** Tous les tribunaux connus du département, avec ou sans vente, et l'adresse de leur page. */
  tribunals: readonly TribunalPage[];
  generatedAt: string;
  /** Départements limitrophes et leur nombre de ventes à venir (aucun outre-mer). */
  neighbors: ReadonlyArray<DepartmentRef & { upcomingCount: number }>;
  /** Prochaines ventes des départements limitrophes, montrées quand celui-ci en a peu. */
  nearbySales: readonly DepartmentSaleInput[];
}) {
  const total = stats?.upcomingCount ?? 0;
  const now = new Date();
  const sales = stats?.sales ?? [];
  const cities = stats?.cities ?? [];
  const nextDate = formatDate(stats?.nextSaleDate, "Date à confirmer", stats?.nextSaleTimeZone);
  const nextTime = unbrokenTime(saleDisplayTime(stats?.nextSaleDate, stats?.nextSaleTimeZone));
  const nextDay = stats?.nextSaleDate
    ? isSaleToday(stats.nextSaleDate, stats.nextSaleTimeZone, now)
      ? "aujourd’hui"
      : formatWeekday(stats.nextSaleDate, "—", stats.nextSaleTimeZone)
    : null;
  const updated = formatDate(generatedAt, null);
  const searchHref = departmentSearchPath(department);
  const where = departmentIn(department);
  const activeTribunals = tribunals.filter(({ activity }) => activity.upcomingCount > 0);
  const emptyTribunals = tribunals.filter(
    ({ activity }) => activity.upcomingCount === 0 && hasReadableTribunalName(activity),
  );
  const shape = departmentShape(department.code);

  const salesButton = buttonClasses({ variant: total > 0 ? "primary" : "secondary", size: "lg" });
  const alertButton = buttonClasses({ variant: total > 0 ? "secondary" : "primary", size: "lg" });
  const medianPrice = stats?.medianStartingPriceEur ?? null;
  // Toutes les ventes sont dans la liste : les compter par type et par commune la répéterait.
  const allListed = sales.length >= total;

  return (
    <main id="contenu" data-flush-footer>
      <header className="grid gap-x-10 gap-y-8 px-(--page-gutter) pb-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)] lg:pb-14">
        <div className="min-w-0">
          <Breadcrumb
            trail={[{ label: "Ventes par département", href: DEPARTMENT_PAGES_PATH }]}
            current={department.name}
          />
          <h1 className="title-page mt-6 lg:mt-8">
            {total > 0
              ? `${count.format(total)} ${total > 1 ? "ventes immobilières" : "vente immobilière"} aux enchères ${where} (${department.code})`
              : `Aucune vente immobilière aux enchères ${where} (${department.code}) pour le moment`}
          </h1>
          <p className="mt-4 max-w-[41rem] text-lg text-ink-soft">
            {departmentIntro(stats?.venueTypes ?? [], updated)}
          </p>
          {total > 0 ? (
            <section aria-label="Les chiffres du département" className="mt-8">
              <dl className="grid gap-x-11 sm:flex sm:flex-wrap sm:gap-y-6">
                <Figure
                  label={departmentNextDateLabel(
                    stats?.nextSaleVenueType ?? null,
                    stats?.nextSaleClosing,
                  )}
                  value={nextDate}
                  note={nextDay ? `${nextDay}${nextTime ? `, à ${nextTime}` : ""}` : null}
                />
                {stats && medianPrice != null ? (
                  <Figure
                    label="Mise à prix médiane au tribunal"
                    value={formatStartingPrice(medianPrice)}
                    note={`sur ${count.format(stats.medianSampleSize)} ${saleWord(stats.medianSampleSize)} au tribunal${stats.medianSampleSize < 3 ? ", repère très approximatif" : ""}`}
                  />
                ) : null}
              </dl>
            </section>
          ) : null}
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href={total > 0 ? searchHref : "/sales"} className={salesButton}>
              {total > 1
                ? "Voir les ventes sur la carte"
                : total === 1
                  ? "Voir la vente sur la carte"
                  : "Voir les ventes"}
            </Link>
            <a href="#alerte" className={alertButton}>
              Être prévenu des nouvelles ventes
            </a>
          </div>
        </div>
        {shape ? (
          <figure className="grid content-center justify-items-center gap-4 max-lg:hidden">
            <DepartmentPointMap
              shape={shape}
              sales={stats?.positions ?? []}
              tribunals={tribunals}
              className="[--map-height:20rem]"
            />
            {stats?.positions?.length ? (
              <figcaption className="text-sm text-ink-soft">
                En couleur, les communes où un bien est en vente
                {tribunals.length
                  ? ` ; en noir, ${tribunals.length > 1 ? "les tribunaux" : "le tribunal"}`
                  : null}
              </figcaption>
            ) : null}
          </figure>
        ) : null}
      </header>

      {sales.length > 0 ? (
        <section
          aria-labelledby="ventes"
          className="border-t border-rule px-(--page-gutter) py-10 lg:py-14"
        >
          <h2 id="ventes" className="title-section">
            Les prochaines ventes
          </h2>
          <UpcomingSaleWeeks sales={sales} now={now} returnTo={department.path} />
          {sales.length < total ? (
            <Link
              href={searchHref}
              className={cn(buttonClasses({ variant: "secondary", size: "lg" }), "mt-8")}
            >
              Voir les {count.format(total)} ventes {where}
            </Link>
          ) : null}
        </section>
      ) : null}

      {hasFewDepartmentSales(total) && nearbySales.length > 0 ? (
        <section
          aria-labelledby="a-proximite"
          className="border-t border-rule px-(--page-gutter) py-10 lg:py-14"
        >
          <h2 id="a-proximite" className="title-section max-w-[20em]">
            Les prochaines ventes dans les départements limitrophes
          </h2>
          <UpcomingSaleWeeks
            sales={nearbySales}
            now={now}
            returnTo={department.path}
            showDepartment
          />
        </section>
      ) : null}

      <div className="px-(--page-gutter)">
        <SplitSection id="tribunaux" title="Tribunaux">
          {activeTribunals.length > 0 ? (
            <ul className="border-b border-rule">
              {activeTribunals.map(({ activity: tribunal, path }) => (
                <li key={tribunal.code}>
                  <Link href={path} className="ruled-link">
                    <span className="flex-1">Ventes {atTribunalOf(tribunal)}</span>
                    <span className="font-normal text-ink-soft tabular-nums">
                      {count.format(tribunal.upcomingCount)} {saleWord(tribunal.upcomingCount)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
          {emptyTribunals.length > 0 ? (
            <p className="mt-5 text-note text-ink-soft">
              Sans vente relevée pour le moment :{" "}
              {emptyTribunals.map(({ activity, path }, index) => (
                <Fragment key={activity.code}>
                  {index > 0 ? ", " : ""}
                  <Link href={path} className={TEXT_LINK}>
                    {tribunalNameInSentence(activity)}
                  </Link>
                </Fragment>
              ))}
              .
            </p>
          ) : null}
          <p className="mt-5 text-note text-ink-soft">
            Une vente peut dépendre d’un tribunal situé dans un autre département.{" "}
            <Link href="/tribunaux" className={TEXT_LINK}>
              Voir tous les tribunaux
            </Link>
            .
          </p>
        </SplitSection>

        {stats && !allListed && stats.types.length > 0 ? (
          <SplitSection id="types" title="Types de bien">
            <PointCounts
              width={420}
              unit={saleWord}
              items={stats.types.map((type) => ({
                key: type.label,
                label: type.label,
                count: type.count,
              }))}
            />
          </SplitSection>
        ) : null}

        {!allListed && cities.length > 1 ? (
          <SplitSection id="communes" title="Communes les plus présentes">
            <PointCounts
              width={420}
              unit={saleWord}
              items={cities.map((entry) => ({
                key: entry.city,
                count: entry.count,
                label: (
                  <Link
                    href={pathWithSearch("/sales", {
                      department: department.code,
                      city: entry.city,
                    })}
                    className={cn(TEXT_LINK, "inline-flex min-h-7 items-center")}
                  >
                    {entry.city}
                  </Link>
                ),
              }))}
            />
            <p className="mt-6 text-sm text-ink-soft">
              Les nombres sont indicatifs : la recherche d’une commune peut afficher d’autres ventes
              dont le nom lui ressemble.
            </p>
          </SplitSection>
        ) : null}

        <AdjudicationHistory department={department} where={where} />

        <SplitSection
          id="limitrophes"
          title={neighbors.length ? "Départements limitrophes" : "Autres départements"}
        >
          {neighbors.length ? (
            <ul className="mb-4 border-b border-rule">
              {neighbors.map((neighbor) => (
                <li key={neighbor.code}>
                  <Link href={neighbor.path} className="ruled-link">
                    <span className="flex-1">{neighbor.name}</span>
                    <span className="font-normal text-ink-soft tabular-nums">
                      {count.format(neighbor.upcomingCount)} {saleWord(neighbor.upcomingCount)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
          <Link href={DEPARTMENT_PAGES_PATH} className="text-action">
            Tous les départements
          </Link>
        </SplitSection>

        <UnderstandBlock articles={understandingAndRotatingResources(department.code)}>
          <p className="mt-8 text-sm text-ink-soft">
            Les chiffres portent sur les annonces relevées par Immojudis et peuvent évoluer. Seuls
            le cahier des conditions de vente et les pièces officielles font foi. Ces informations
            ne constituent pas un conseil juridique.
          </p>
        </UnderstandBlock>
      </div>

      <div
        id="alerte"
        className="on-dark scroll-mt-2 bg-brand-navy-soft px-(--page-gutter) py-12 lg:py-16"
      >
        <SectorAlertCta
          title={`Être prévenu des nouvelles ventes ${where}`}
          criteria={{ department: department.code }}
        />
      </div>
    </main>
  );
}
