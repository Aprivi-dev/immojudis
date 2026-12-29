import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import ArrowRight from "lucide-react/dist/esm/icons/arrow-right.js";
import Bell from "lucide-react/dist/esm/icons/bell.js";
import { Breadcrumb } from "@/components/Breadcrumb";
import { DepartmentPointMap } from "@/components/departments/DepartmentPointMap";
import { DepartmentSilhouette } from "@/components/departments/DepartmentSilhouette";
import { UpcomingSaleWeeks } from "@/components/departments/UpcomingSaleWeeks";
import { PointCounts } from "@/components/PointCounts";
import { SectorAlertCta } from "@/components/SectorAlertCta";
import { SplitSection } from "@/components/SplitSection";
import { buttonClasses } from "@/components/ui/primitives";
import {
  DEPARTMENT_PAGES_PATH,
  departmentAnswer,
  departmentNextDateLabel,
  departmentSearchPath,
  hasFewDepartmentSales,
  isSaleToday,
  type DepartmentRef,
  type DepartmentSaleInput,
  type DepartmentStats,
} from "@/lib/department-pages";
import { departmentRegionName } from "@/lib/department-geography";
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
import { EXISTING_GUIDE } from "@/lib/resource-articles";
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

/** Les adjudications enregistrées dans le département depuis 2014 (absentes là où DVF ne couvre pas). */
function AdjudicationHistory({ department, where }: { department: DepartmentRef; where: string }) {
  const years = departmentAdjudications(department.code);
  if (!years) return null;
  const trend = departmentTrend(department);
  const total = years.reduce((sum, year) => sum + year.count, 0);
  const first = years[0].year;
  const last = years[years.length - 1].year;
  return (
    <section
      aria-labelledby="historique"
      className="on-dark bg-ink-black px-(--page-gutter) py-16 lg:py-24"
    >
      <div className="grid items-end gap-x-20 gap-y-6 lg:grid-cols-[1.1fr_1fr]">
        <h2 id="historique" className="title-section">
          Les adjudications {where} depuis {first}
        </h2>
        <p className="max-w-[45rem] text-ink-soft">
          De {first} à {yearLabel(last)}, la base publique des ventes (DVF) enregistre{" "}
          <strong className="font-semibold text-foreground">
            {count.format(total)} adjudications immobilières
          </strong>{" "}
          {where} : ventes des tribunaux, des notaires et de personnes publiques.
        </p>
      </div>
      <PointCounts
        className="mt-12"
        width={1000}
        unit={(value) => (value > 1 ? "adjudications" : "adjudication")}
        items={years.map(({ year, count }) => ({
          key: String(year),
          label: yearLabel(year),
          count,
          provisional: yearLabel(year) !== String(year),
        }))}
      />
      <div className="mt-12 grid gap-x-20 gap-y-4 text-note text-ink-soft lg:grid-cols-[1.1fr_1fr]">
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
    </section>
  );
}

/** Un chiffre du département : son libellé, sa valeur, sa précision. */
function Figure({ label, value, note }: { label: string; value: string; note?: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 border-t border-rule py-3 sm:block sm:border-0 sm:py-0">
      <dt className="text-sm text-ink-soft">{label}</dt>
      <dd className="figure row-span-2 text-right text-3xl sm:mt-1.5 sm:text-left sm:text-[2.375rem]">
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
  const region = departmentRegionName(department.code);

  const shape = departmentShape(department.code);
  const listed = [EXISTING_GUIDE, ...understandingAndRotatingResources(department.code)];

  return (
    <main id="contenu" data-flush-footer>
      <header className="grid gap-x-10 gap-y-10 px-(--page-gutter) pb-16 lg:min-h-[44rem] lg:grid-cols-[minmax(0,1fr)_minmax(0,0.82fr)] lg:pb-20">
        <div className="flex min-w-0 flex-col">
          <Breadcrumb
            trail={[{ label: "Ventes par département", href: DEPARTMENT_PAGES_PATH }]}
            current={department.name}
          />
          <h1 className="title-page mt-6 lg:mt-8">
            {total > 0
              ? `${count.format(total)} ${total > 1 ? "ventes immobilières" : "vente immobilière"} aux enchères à venir ${where} (${department.code}).`
              : `Aucune vente immobilière aux enchères à venir ${where} (${department.code}) pour le moment.`}
          </h1>
          <p className="mt-6 max-w-[41rem] text-lg text-ink-soft">
            {stats && total > 0
              ? departmentAnswer(department, stats, updated, now)
              : `Au tribunal, chez le notaire et ventes de l’État, d’après le catalogue public${updated ? ` au ${updated}` : ""}.`}{" "}
            Seuls le cahier des conditions de vente et les pièces officielles font foi.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href={searchHref} className={buttonClasses({ variant: "primary", size: "lg" })}>
              {total > 1
                ? `Voir les ${count.format(total)} ventes sur la carte`
                : total === 1
                  ? "Voir la vente sur la carte"
                  : "Voir la carte des ventes"}
              <ArrowRight aria-hidden className="size-[18px]" />
            </Link>
            <a href="#alerte" className={buttonClasses({ variant: "secondary", size: "lg" })}>
              <Bell aria-hidden className="size-[18px]" />
              Être prévenu des nouvelles ventes
            </a>
          </div>
          {total > 0 ? (
            <section aria-label="Les chiffres du département" className="mt-auto pt-12">
              <dl className="grid gap-x-11 sm:flex sm:flex-wrap sm:gap-y-6">
                <Figure
                  label="Ventes à venir"
                  value={count.format(total)}
                  note={updated ? `au ${updated}` : null}
                />
                <Figure
                  label={departmentNextDateLabel(
                    stats?.nextSaleVenueType ?? null,
                    stats?.nextSaleClosing,
                  )}
                  value={nextDate}
                  note={nextDay ? `${nextDay}${nextTime ? `, à ${nextTime}` : ""}` : null}
                />
                <Figure
                  label="Mise à prix médiane au tribunal"
                  value={
                    stats?.medianStartingPriceEur != null
                      ? formatStartingPrice(stats.medianStartingPriceEur)
                      : "Non communiquée"
                  }
                  note={
                    stats?.medianStartingPriceEur != null
                      ? `sur ${count.format(stats.medianSampleSize)} ${saleWord(stats.medianSampleSize)} au tribunal`
                      : "aucune vente au tribunal chiffrée"
                  }
                />
              </dl>
              {total < 3 ? (
                <p className="mt-4 text-sm text-ink-soft">
                  Avec si peu de ventes, la mise à prix médiane n’est qu’un repère très
                  approximatif.
                </p>
              ) : null}
            </section>
          ) : null}
        </div>
        {shape ? (
          <figure className="grid content-center justify-items-center gap-6 max-lg:px-6">
            <DepartmentPointMap
              shape={shape}
              sales={stats?.positions ?? []}
              tribunals={tribunals}
              className="[--map-height:24rem] lg:[--map-height:38rem]"
            />
            <figcaption className="text-sm text-ink-soft">
              Ventes aux enchères{region ? ` · ${region}` : ""}
            </figcaption>
          </figure>
        ) : null}
      </header>

      <section
        aria-labelledby="ventes"
        className="border-t border-rule px-(--page-gutter) py-14 lg:py-20"
      >
        <h2 id="ventes" className="title-section">
          Les prochaines ventes
        </h2>
        {sales.length > 0 ? (
          <>
            <UpcomingSaleWeeks sales={sales} now={now} returnTo={department.path} />
            {sales.length < total ? (
              <p className="mt-6 text-note text-ink-soft">
                Les {count.format(sales.length)} prochaines ventes sont listées ici ; les autres
                sont dans{" "}
                <Link href={searchHref} className={TEXT_LINK}>
                  la recherche du département
                </Link>
                .
              </p>
            ) : null}
            <Link
              href={searchHref}
              className={cn(buttonClasses({ variant: "secondary", size: "lg" }), "mt-8")}
            >
              Voir {total > 1 ? `les ${count.format(total)} ventes` : "la vente"} {where}
            </Link>
          </>
        ) : (
          <div className="mt-6 max-w-[45rem]">
            <p className="text-lg text-ink-soft">
              Aucune vente à venir n’est référencée dans ce département pour le moment. Le catalogue
              est mis à jour régulièrement.
            </p>
            <Link
              href={searchHref}
              className={cn(buttonClasses({ variant: "secondary", size: "lg" }), "mt-6")}
            >
              Voir la recherche {where}
            </Link>
          </div>
        )}
      </section>

      {hasFewDepartmentSales(total) && nearbySales.length > 0 ? (
        <section
          aria-labelledby="a-proximite"
          className="border-t border-rule px-(--page-gutter) py-14 lg:py-20"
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

      <AdjudicationHistory department={department} where={where} />

      <div className="px-(--page-gutter) [&>section:first-child]:border-t-0">
        <SplitSection id="tribunaux" title="Tribunaux et ventes">
          {activeTribunals.length > 0 ? (
            <ul className="border-b border-rule">
              {activeTribunals.map(({ activity: tribunal, path }) => (
                <li
                  key={tribunal.code}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 border-t border-rule py-4"
                >
                  <Link href={path} className="title-row underline-offset-4 hover:underline">
                    Ventes {atTribunalOf(tribunal)}
                  </Link>
                  <span className="text-right">
                    <span className="block font-semibold tabular-nums">
                      {count.format(tribunal.upcomingCount)} {saleWord(tribunal.upcomingCount)}
                    </span>
                    {hasReadableTribunalName(tribunal) ? (
                      <Link
                        href={pathWithSearch("/sales", { tribunal: tribunal.searchName })}
                        className="inline-flex min-h-6 items-center text-sm text-gold-text underline underline-offset-4"
                      >
                        voir dans la recherche
                      </Link>
                    ) : null}
                  </span>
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
              Voir tous les tribunaux et leur activité
            </Link>
            .
          </p>
        </SplitSection>

        {stats && stats.types.length > 0 ? (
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

        {cities.length > 1 ? (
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

        <section aria-labelledby="limitrophes" className="border-t border-rule py-14 lg:py-20">
          <div className="flex flex-wrap items-baseline justify-between gap-x-10 gap-y-2">
            <h2 id="limitrophes" className="title-section">
              {neighbors.length ? "Départements limitrophes" : "Autres départements"}
            </h2>
            <Link href={DEPARTMENT_PAGES_PATH} className="text-action">
              Tous les départements
            </Link>
          </div>
          {neighbors.length ? (
            <ul className="mt-10 grid grid-cols-2 gap-x-8 gap-y-12 sm:grid-cols-3 lg:grid-cols-4">
              {neighbors.map((neighbor) => (
                <DepartmentSilhouette key={neighbor.code} department={neighbor} />
              ))}
            </ul>
          ) : null}
        </section>

        <SplitSection id="comprendre" title="Pour comprendre">
          <ul className="border-b border-rule">
            {listed.map((article) => (
              <li key={article.slug}>
                <Link href={article.href} className="ruled-link">
                  <span>
                    {article.slug === EXISTING_GUIDE.slug
                      ? "Le guide des ventes aux enchères judiciaires immobilières"
                      : article.title}
                    <span className="block text-sm font-normal text-ink-soft">
                      {article.readingMinutes} min de lecture
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-8 text-sm text-ink-soft">
            Chiffres des ventes à venir calculés sur le catalogue public
            {updated ? ` au ${updated}` : ""} ; ils peuvent évoluer. La mise à prix médiane ne
            compte que les ventes au tribunal. Ces informations ne constituent pas un conseil
            juridique.
          </p>
        </SplitSection>
      </div>

      <div
        id="alerte"
        className="on-dark scroll-mt-24 bg-brand-navy-soft px-(--page-gutter) py-16 lg:py-24"
      >
        {/* Cadences citées dans `intro` : relecture des sources selon `INVENTORY_CADENCE`
            (services/data-pipeline/src/autonomous_runner.py, 12 h), comparaison des alertes
            par la tâche quotidienne `/api/cron/smart-alerts` (vercel.json). Si l'une change,
            la phrase « relues au plus deux fois par jour selon la source… chaque jour » doit
            suivre. */}
        <SectorAlertCta
          title={`Être prévenu des nouvelles ventes ${where}`}
          criteria={{ department: department.code }}
          intro={`Les sources sont relues au plus deux fois par jour selon la source et vos alertes sont comparées au catalogue chaque jour : recevez les nouvelles ventes référencées ${where} dans vos alertes ou, si vous le souhaitez, dans un email récapitulatif.`}
        />
      </div>
    </main>
  );
}
