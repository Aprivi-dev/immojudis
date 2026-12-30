"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Breadcrumb } from "@/components/Breadcrumb";
import { Skeleton } from "@/components/ui/skeleton";
import { PremiumFeaturePreview } from "@/components/PremiumFeaturePreview";
import { PremiumAdjudicationExplorer } from "@/components/PremiumAdjudicationExplorer";
import { useAccessPlanQuery } from "@/hooks/use-access-plan";
import { useAuth } from "@/hooks/use-auth";
import { useHasHydrated } from "@/hooks/use-has-hydrated";
import type {
  TribunalJudicialActivityHistoryMonths,
  TribunalJudicialActivityRangeMetric,
  TribunalJudicialActivityResponse,
} from "@/lib/tribunal-judicial-activity";
import type { TribunalJudicialActivityDirectoryResponse } from "@/lib/tribunal-judicial-activity-directory";
import * as queryKeys from "@/lib/query-keys";
import {
  TRIBUNAL_STATISTICS_MEDIAN_MIN_SAMPLE,
  TRIBUNAL_STATISTICS_RANGE_MIN_SAMPLE,
} from "@/lib/tribunal-publication-thresholds";
import { counted } from "@/lib/format/counted";
import { formatDate } from "@/lib/format/dates";
import { formatNumber, formatPrice, formatShareAsPercent } from "@/lib/format/numbers";
import { propertyTypeLabel } from "@/lib/format/property-labels";

const STATISTICS_TITLE = "Statistiques par tribunal";
const WINDOWS: TribunalJudicialActivityHistoryMonths[] = [12, 24, 36];

export function TribunalJudicialActivityExplorer({
  map = null,
  publicActivity = null,
  adjudicationStatisticsEnabled = false,
}: {
  /** La France et ses tribunaux, rendue par le serveur. */
  map?: ReactNode;
  /** Free, server-rendered figures of the courts, shown to every visitor. */
  publicActivity?: ReactNode;
  /**
   * Server switch (`ADJUDICATION_PRICE_STATISTICS_ENABLED`). While it is closed, the adjudication
   * barometer is neither rendered nor announced.
   */
  adjudicationStatisticsEnabled?: boolean;
}) {
  const { session, loading: authLoading } = useAuth();
  const hydrated = useHasHydrated();
  const [historyMonths, setHistoryMonths] = useState<TribunalJudicialActivityHistoryMonths>(36);
  const [search, setSearch] = useState("");
  const [selectedRegion, setSelectedRegion] = useState("");
  const [selectedCourtCode, setSelectedCourtCode] = useState("");
  const [selectedPropertyType, setSelectedPropertyType] = useState("");
  const planQuery = useAccessPlanQuery(session?.user.id);
  const hasAccess = planQuery.data?.plan.hasAnalysisAccess === true;
  const query = useQuery({
    queryKey: queryKeys.tribunalJudicialActivityDirectory(historyMonths),
    // Chargé avec la requête : un visiteur sans accès ne télécharge ni zod ni les schémas.
    queryFn: async () => {
      const { fetchTribunalJudicialActivityDirectory } =
        await import("@/lib/tribunal-judicial-activity-directory-client");
      return fetchTribunalJudicialActivityDirectory(historyMonths);
    },
    enabled: Boolean(session) && hasAccess,
    retry: false,
    staleTime: 5 * 60_000,
  });
  const normalizedSearch = normalizeSearch(search);
  const filteredTribunals = useMemo(
    () =>
      (query.data?.tribunals ?? []).filter(
        (tribunal) =>
          (!selectedRegion || tribunal.court.judicialRegion === selectedRegion) &&
          normalizeSearch(
            `${tribunal.court.name} ${tribunal.court.code} ${tribunal.court.judicialRegion ?? ""}`,
          ).includes(normalizedSearch),
      ),
    [normalizedSearch, query.data?.tribunals, selectedRegion],
  );
  const selected =
    filteredTribunals.find((tribunal) => tribunal.court.code === selectedCourtCode) ??
    filteredTribunals[0] ??
    null;
  const selectedType = selected?.activity.propertyTypeBenchmarks.find(
    (benchmark) => benchmark.propertyType === selectedPropertyType,
  );

  return (
    <main id="contenu">
      <header className="grid gap-x-10 px-(--page-gutter) pb-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)] lg:pb-10">
        <div className="min-w-0">
          <Breadcrumb current="Tribunaux" />
          <h1 className="title-page mt-6 lg:mt-8">Tribunaux judiciaires</h1>
          <p className="mt-4 max-w-[42rem] text-lg text-ink-soft">
            Les ventes à venir, la prochaine audience et la mise à prix, tribunal par tribunal.
          </p>
        </div>
        <figure className="grid justify-items-center max-lg:hidden">{map}</figure>
      </header>

      {publicActivity}
      <div className="px-(--page-gutter) py-10 lg:py-14">
        {adjudicationStatisticsEnabled ? <PremiumAdjudicationExplorer /> : null}

        {authLoading || (session && planQuery.isLoading) ? (
          // Le serveur ne sait rien du compte : le message n'existe qu'après l'hydratation, hors du HTML
          // lu par les moteurs. Un bloc de même hauteur garde la place.
          hydrated ? (
            <p className="mt-10 text-sm text-ink-soft" role="status">
              Vérification de votre accès Analyse…
            </p>
          ) : (
            <div className="mt-10 h-5" aria-hidden />
          )
        ) : planQuery.isError || !hasAccess ? (
          <PremiumFeaturePreview
            title={STATISTICS_TITLE}
            description="Avec l’offre Analyse : mises à prix des ventes passées et à venir, délai entre l’annonce et l’audience, visites annoncées, tribunal par tribunal et par type de bien."
          />
        ) : (
          <section aria-labelledby="statistiques" className="mt-10">
            <h2 id="statistiques" className="title-section">
              {STATISTICS_TITLE}
            </h2>
            <p className="mt-4 max-w-3xl text-ink-soft">
              Calculées sur les annonces suivies par Immojudis.
              {adjudicationStatisticsEnabled
                ? " La période choisie ici ne change pas celle des prix d’adjudication ci-dessus."
                : null}
            </p>

            <div className="mt-8 grid items-end gap-x-10 gap-y-6 lg:grid-cols-[1fr_1fr_auto]">
              <label>
                <span className="text-sm text-ink-soft">Rechercher un tribunal</span>
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Marseille, Paris, Lyon…"
                  className="field-line"
                />
              </label>
              <label>
                <span className="text-sm text-ink-soft">Ressort judiciaire</span>
                <select
                  value={selectedRegion}
                  onChange={(event) => {
                    setSelectedRegion(event.target.value);
                    setSelectedCourtCode("");
                    setSelectedPropertyType("");
                  }}
                  className="field-line"
                >
                  <option value="">Toute la France</option>
                  {query.data?.regions.map((region) => (
                    <option key={region.name} value={region.name}>
                      {region.name}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset>
                <legend className="text-sm text-ink-soft">Période des audiences passées</legend>
                <div className="flex flex-wrap gap-x-6">
                  {WINDOWS.map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={historyMonths === value}
                      onClick={() => setHistoryMonths(value)}
                      className="point-tab"
                    >
                      {value} mois
                    </button>
                  ))}
                </div>
              </fieldset>
            </div>

            {query.isLoading ? <ExplorerSkeleton /> : null}
            {query.isError ? <ExplorerError onRetry={() => void query.refetch()} /> : null}
            {!query.isLoading && !query.isError && !filteredTribunals.length ? (
              <p className="mt-8 border-y border-rule py-8">
                Aucun tribunal ne correspond à ces filtres.
              </p>
            ) : null}

            {selected ? (
              <TribunalProfile
                tribunal={selected}
                tribunals={filteredTribunals}
                selectedType={selectedType}
                onCourtChange={(courtCode) => {
                  setSelectedCourtCode(courtCode);
                  setSelectedPropertyType("");
                }}
                onPropertyTypeChange={setSelectedPropertyType}
              />
            ) : null}

            {query.data ? <RegionComparison data={query.data} /> : null}

            <p className="mt-8 max-w-3xl text-sm text-ink-soft">
              Médiane à partir de {TRIBUNAL_STATISTICS_MEDIAN_MIN_SAMPLE} annonces, fourchette de{" "}
              {TRIBUNAL_STATISTICS_RANGE_MIN_SAMPLE} à {TRIBUNAL_STATISTICS_MEDIAN_MIN_SAMPLE - 1}.
              Une audience passée ne prouve pas qu’un bien a été vendu, et une mise à prix basse ne
              dit pas à quel prix il le sera. Ces chiffres ne couvrent pas toutes les ventes des
              tribunaux et ne prédisent pas le résultat d’une vente.
            </p>
          </section>
        )}
      </div>
    </main>
  );
}

function RegionComparison({ data }: { data: TribunalJudicialActivityDirectoryResponse }) {
  const scopes = [{ ...data.national, name: "Toute la France" }, ...data.regions];
  return (
    <details className="mt-10 border-b border-rule">
      <summary className="ruled-link">Comparer les ressorts judiciaires</summary>
      <div className="overflow-x-auto pb-6">
        <table className="w-full text-right text-note tabular-nums max-md:min-w-[36rem]">
          <caption className="sr-only">Ventes et mises à prix par ressort judiciaire</caption>
          <thead className="text-ink-soft">
            <tr>
              <th scope="col" className="py-3 pr-4 text-left font-normal">
                Ressort
              </th>
              <th scope="col" className="py-3 pr-4 font-normal">
                Ventes à venir
              </th>
              <th scope="col" className="py-3 pr-4 font-normal">
                Mise à prix à venir
              </th>
              <th scope="col" className="py-3 pr-4 font-normal">
                Audiences passées, {data.period.historyMonths} mois
              </th>
              <th scope="col" className="py-3 font-normal">
                Mise à prix passée
              </th>
            </tr>
          </thead>
          <tbody>
            {scopes.map((scope) => (
              <tr key={scope.name} className="border-t border-rule">
                <th scope="row" className="py-3 pr-4 text-left font-semibold">
                  {scope.name}
                </th>
                <td className="py-3 pr-4">{formatNumber(scope.upcomingSales)}</td>
                <td className="py-3 pr-4">
                  {rangeFigure(scope.upcomingStartingPriceRangeEur, formatPrice).value}
                </td>
                <td className="py-3 pr-4">{formatNumber(scope.observedPastSales)}</td>
                <td className="py-3">
                  {rangeFigure(scope.startingPriceRangeEur, formatPrice).value}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

type PropertyTypeBenchmark =
  TribunalJudicialActivityResponse["activity"]["propertyTypeBenchmarks"][number];

function TribunalProfile({
  tribunal,
  tribunals,
  selectedType,
  onCourtChange,
  onPropertyTypeChange,
}: {
  tribunal: TribunalJudicialActivityResponse;
  tribunals: TribunalJudicialActivityResponse[];
  /** Le type de bien choisi pour les audiences passées ; absent : tous. */
  selectedType: PropertyTypeBenchmark | undefined;
  onCourtChange: (courtCode: string) => void;
  onPropertyTypeChange: (propertyType: string) => void;
}) {
  const { activity, court, period } = tribunal;
  const past = selectedType ?? activity;

  return (
    <article className="mt-10 border-t border-rule pt-8" aria-labelledby="court-title">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-end">
        <div>
          <h3 id="court-title" className="title-item">
            {court.name}
          </h3>
          {court.judicialRegion ? (
            <p className="mt-2 text-sm text-ink-soft">{court.judicialRegion}</p>
          ) : null}
        </div>
        <label>
          <span className="text-sm text-ink-soft">Tribunal affiché</span>
          <select
            value={court.code}
            onChange={(event) => onCourtChange(event.target.value)}
            className="field-line"
          >
            {tribunals.map((item) => (
              <option key={item.court.code} value={item.court.code}>
                {item.court.name} ({item.activity.upcomingSales} à venir)
              </option>
            ))}
          </select>
        </label>
      </div>

      <section aria-labelledby="court-upcoming-title" className="mt-8">
        <h4 id="court-upcoming-title" className="title-row mb-4">
          Audiences à venir
        </h4>
        <dl className="grid gap-x-10 sm:grid-cols-2 lg:grid-cols-5">
          <ProfileMetric
            label="Ventes à venir"
            value={formatNumber(activity.upcomingSales)}
            detail={`dont ${formatNumber(activity.upcomingSales90Days)} dans les 90 prochains jours`}
          />
          <ProfileMetric
            label="Prochaine audience"
            value={formatDate(activity.nextSaleAt, "Aucune date")}
          />
          <ProfileMetric
            label="Mise à prix"
            {...rangeFigure(activity.upcomingStartingPriceRangeEur, formatPrice)}
          />
          <ProfileMetric
            label="Annonce relevée avant l’audience"
            {...rangeFigure(activity.upcomingDiscoveryLeadRangeDays, formatDays)}
          />
          <ProfileMetric label="Visite annoncée" {...visitFigure(activity.visitCoverage)} />
        </dl>
      </section>

      <section aria-labelledby="court-observed-title" className="mt-6">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
          <h4 id="court-observed-title" className="title-row">
            Audiences des {period.historyMonths} derniers mois
          </h4>
          <label className="w-full sm:w-72">
            <span className="text-sm text-ink-soft">Type de bien</span>
            <select
              value={selectedType?.propertyType ?? ""}
              onChange={(event) => onPropertyTypeChange(event.target.value)}
              className="field-line"
            >
              <option value="">Tous types de biens</option>
              {activity.propertyTypeBenchmarks.map((benchmark) => (
                <option key={benchmark.propertyType} value={benchmark.propertyType}>
                  {propertyTypeLabel(benchmark.propertyType)} ({benchmark.observedSales})
                </option>
              ))}
            </select>
          </label>
        </div>
        <dl className="grid gap-x-10 sm:grid-cols-3">
          <ProfileMetric
            label="Audiences passées"
            value={formatNumber(selectedType?.observedSales ?? activity.observedPastSales)}
          />
          <ProfileMetric
            label="Mise à prix"
            {...rangeFigure(past.startingPriceRangeEur, formatPrice)}
          />
          <ProfileMetric
            label="Annonce relevée avant l’audience"
            {...rangeFigure(past.discoveryLeadRangeDays, formatDays)}
          />
        </dl>
      </section>
    </article>
  );
}

type FigureText = { value: string; detail?: string };

function ProfileMetric({ label, value, detail }: FigureText & { label: string }) {
  return (
    <div className="border-t border-rule pt-3 pb-6">
      <dt className="text-sm text-ink-soft">{label}</dt>
      <dd className="figure mt-2 text-2xl">{value}</dd>
      {detail ? <dd className="mt-2 text-sm text-ink-soft">{detail}</dd> : null}
    </div>
  );
}

function ExplorerSkeleton() {
  return (
    <div className="mt-8 space-y-5" aria-label="Chargement des statistiques par tribunal">
      <Skeleton className="h-14 w-full bg-brand-navy/8" />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-40 bg-brand-navy/8" />
        ))}
      </div>
    </div>
  );
}

function ExplorerError({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="mt-8 border border-danger/30 bg-danger-tint p-5 text-foreground">
      <p className="font-semibold">Statistiques temporairement indisponibles</p>
      <button type="button" onClick={onRetry} className="mt-4 text-sm font-semibold underline">
        Réessayer
      </button>
    </div>
  );
}

const formatDays = (value: number) => `${formatNumber(value)} jours`;

/** La médiane quand l'échantillon suffit, sinon la fourchette observée, sinon aucun chiffre. */
function rangeFigure(
  metric: TribunalJudicialActivityRangeMetric,
  format: (value: number) => string,
): FigureText {
  if (metric.status === "published") {
    return {
      value: format(metric.p50),
      detail: `Médiane sur ${metric.sampleSize} annonces. La moitié se situe entre ${format(metric.p25)} et ${format(metric.p75)}.`,
    };
  }
  if (metric.status === "range_only") {
    return {
      value: `${format(metric.min)} – ${format(metric.max)}`,
      detail: `Fourchette sur ${metric.sampleSize} annonces`,
    };
  }
  return { value: "—", detail: "Trop peu d’annonces pour un chiffre" };
}

function visitFigure(
  metric: TribunalJudicialActivityResponse["activity"]["visitCoverage"],
): FigureText {
  return metric.status === "published"
    ? {
        value: formatShareAsPercent(metric.value),
        detail: `sur ${counted(metric.sampleSize, "annonce")}`,
      }
    : { value: "—", detail: "Trop peu d’annonces pour un chiffre" };
}

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLocaleLowerCase("fr-FR");
}
