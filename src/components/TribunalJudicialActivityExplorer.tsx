"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import Search from "lucide-react/dist/esm/icons/search.js";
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
import { formatDate } from "@/lib/format/dates";
import { formatNumber, formatPrice, formatShareAsPercent } from "@/lib/format/numbers";
import { propertyTypeLabel } from "@/lib/format/property-labels";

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
      <header className="grid items-center gap-x-10 gap-y-10 px-(--page-gutter) pb-16 lg:min-h-[40rem] lg:grid-cols-[minmax(0,1fr)_minmax(0,0.82fr)] lg:pb-20">
        <div className="min-w-0 self-stretch">
          <Breadcrumb current="Tribunaux" />
          <h1 className="title-page mt-6 lg:mt-8">Tribunaux judiciaires</h1>
          <p className="mt-6 max-w-[42rem] text-lg text-ink-soft">
            {adjudicationStatisticsEnabled
              ? "À quel prix les biens sont-ils adjugés ? Comparez les prix d’adjudication publiés par Licitor, les mises à prix et les types de biens, en France et tribunal par tribunal. Un baromètre réservé à l’offre Analyse, complété par l’historique des audiences suivies par Immojudis."
              : "Combien de ventes judiciaires sont à venir, et dans quels tribunaux ? Retrouvez, tribunal par tribunal, le nombre de ventes, la prochaine audience et la mise à prix médiane des biens annoncés, complétés, avec l’offre Analyse, par l’historique des audiences suivies par Immojudis."}
          </p>
        </div>
        <figure className="grid justify-items-center gap-6 max-lg:px-6">
          {map}
          <figcaption className="text-sm text-ink-soft">
            Observatoire des ventes judiciaires
          </figcaption>
        </figure>
      </header>

      {publicActivity}
      <div className="px-(--page-gutter) py-14 lg:py-20">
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
        ) : planQuery.isError ? (
          <PremiumFeaturePreview
            title="Activité des annonces et prochaines audiences"
            description="La couverture, les délais de détection et les audiences suivies sont disponibles dans l’espace Analyse."
            labels={["Couverture suivie", "Délais observés", "Audiences à venir"]}
          />
        ) : !hasAccess ? (
          <PremiumFeaturePreview
            title="Activité des annonces et prochaines audiences"
            description="Comparez la couverture du catalogue, les délais observés et les audiences à venir, tribunal par tribunal."
            labels={["Couverture suivie", "Délais observés", "Audiences à venir"]}
          />
        ) : (
          <details className="mt-10 border-b border-rule">
            <summary className="title-section ruled-link py-6 font-medium">
              Activité des annonces et prochaines audiences
            </summary>
            <p className="mt-4 mb-12 max-w-3xl text-ink-soft">
              Ce complément décrit le catalogue suivi par Immojudis.{" "}
              {adjudicationStatisticsEnabled
                ? "Sa période filtre uniquement les annonces ; elle ne modifie pas la période des prix d’adjudication du baromètre. "
                : "Sa période filtre uniquement les annonces. "}
              Une audience passée ne prouve pas qu’un bien a été vendu.
            </p>
            {query.data ? <NationalOverview data={query.data} /> : null}
            {query.data?.regions.length ? (
              <RegionalCoverage
                data={query.data}
                selectedRegion={selectedRegion}
                onRegionChange={(region) => {
                  setSelectedRegion(region);
                  setSelectedCourtCode("");
                  setSelectedPropertyType("");
                }}
              />
            ) : null}

            <section
              aria-label="Choisir un tribunal"
              className="grid items-end gap-x-16 gap-y-8 lg:grid-cols-[1fr_auto]"
            >
              <label>
                <span className="text-sm text-ink-soft">Rechercher un tribunal</span>
                <span className="relative block">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-0 size-5 -translate-y-1/2 text-ink-soft"
                    aria-hidden
                  />
                  <input
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Marseille, Paris, Lyon…"
                    className="field-line pl-8"
                  />
                </span>
              </label>
              <fieldset>
                <legend className="text-sm text-ink-soft">Historique observé</legend>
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
            </section>

            {query.isLoading ? <ExplorerSkeleton /> : null}
            {query.isError ? <ExplorerError onRetry={() => void query.refetch()} /> : null}
            {!query.isLoading && !query.isError && !filteredTribunals.length ? (
              <p className="mt-8 border-y border-rule py-8">
                Aucun tribunal suivi ne correspond aux filtres sélectionnés
                {search ? ` pour « ${search} »` : ""}.
              </p>
            ) : null}

            {selected ? (
              <TribunalProfile
                tribunal={selected}
                tribunals={filteredTribunals}
                selectedPropertyType={selectedType?.propertyType ?? ""}
                onCourtChange={(courtCode) => {
                  setSelectedCourtCode(courtCode);
                  setSelectedPropertyType("");
                }}
                onPropertyTypeChange={setSelectedPropertyType}
              />
            ) : null}
          </details>
        )}
      </div>
    </main>
  );
}

function NationalOverview({ data }: { data: TribunalJudicialActivityDirectoryResponse }) {
  const national = data.national;
  return (
    <section aria-labelledby="national-overview-title" className="mb-16">
      <div className="grid items-end gap-x-16 gap-y-4 pb-10 lg:grid-cols-[1fr_auto]">
        <div>
          <h2 id="national-overview-title" className="title-section">
            Repères du périmètre suivi
          </h2>
          <p className="mt-3 text-sm text-ink-soft">Niveau 1 · Périmètre suivi</p>
          <p className="mt-5 max-w-3xl text-ink-soft">
            Pipeline à venir : annonces judiciaires du catalogue, vérifiées ou recoupées. Historique
            : audiences passées du catalogue et de l’archive du graphe des résultats, qui conserve
            les annonces retirées du catalogue après l’audience. Toutes sont rattachées à un
            tribunal actif du référentiel Justice (compétence communale vérifiée ou libellé
            explicite de l’annonce) et une vente publiée par plusieurs sources n’est comptée qu’une
            fois. Ce périmètre ne prétend pas couvrir toute la France.
          </p>
        </div>
        <p className="text-sm text-ink-soft">
          Historique observé de {data.period.historyMonths} mois · pipeline à venir sur 12 mois
        </p>
      </div>

      <div className="grid gap-x-16 gap-y-10 xl:grid-cols-2">
        <section aria-labelledby="national-observed-title">
          <div className="pb-5">
            <h3 id="national-observed-title" className="title-row">
              Audiences passées suivies
            </h3>
            <p className="mt-1 text-sm text-ink-soft">Historique observé</p>
          </div>
          <div className="grid gap-x-10 md:grid-cols-2">
            <ProfileMetric
              label="Mise à prix médiane · historique"
              value={formatCurrencyMedian(national.startingPriceRangeEur)}
              detail={formatCurrencyRange(national.startingPriceRangeEur)}
            />
            <ProfileMetric
              label="Détection → audience · historique"
              value={formatDaysMedian(national.discoveryLeadRangeDays)}
              detail={formatDaysRange(national.discoveryLeadRangeDays)}
            />
          </div>
          <p className="border-t border-rule pt-4 text-sm text-ink-soft">
            {formatNumber(national.observedPastSales)} audiences passées observées depuis le{" "}
            {formatDate(data.period.historyStart)}. Une audience passée ne prouve pas que le bien a
            été vendu.
          </p>
        </section>

        <section aria-labelledby="national-upcoming-title">
          <div className="pb-5">
            <h3 id="national-upcoming-title" className="title-row">
              Audiences programmées
            </h3>
            <p className="mt-1 text-sm text-ink-soft">Pipeline à venir</p>
          </div>
          <div className="grid gap-x-10 md:grid-cols-2">
            <ProfileMetric
              label="Mise à prix médiane · à venir"
              value={formatCurrencyMedian(national.upcomingStartingPriceRangeEur)}
              detail={formatCurrencyRange(national.upcomingStartingPriceRangeEur)}
            />
            <ProfileMetric
              label="Détection → audience · à venir"
              value={formatDaysMedian(national.upcomingDiscoveryLeadRangeDays)}
              detail={formatDaysRange(national.upcomingDiscoveryLeadRangeDays)}
            />
          </div>
          <p className="border-t border-rule pt-4 text-sm text-ink-soft">
            {formatNumber(national.upcomingSales)} ventes à venir suivies, dont{" "}
            {formatNumber(national.upcomingSales90Days)} dans les 90 prochains jours.
          </p>
        </section>
      </div>

      <div className="mt-10">
        <ProfileMetric
          label="Profils historiques publiables / tribunaux suivis"
          value={
            formatNumber(national.coverage.publishableCourtProfiles) +
            " / " +
            formatNumber(national.coverage.trackedCourts)
          }
          detail={
            formatShareAsPercent(national.coverage.rate) +
            " des tribunaux suivis ont à la fois un prix et un délai historiques publiables. Ce ratio ne mesure pas la couverture nationale."
          }
        />
      </div>

      <p className="max-w-3xl text-sm text-ink-soft">
        Ces agrégats décrivent seulement le catalogue suivi par Immojudis. Les prix d’adjudication
        déclarés par Licitor sont présentés séparément avec l’offre Analyse ; les taux d’issue
        définitive ne sont pas déduits de ces prix.
      </p>
    </section>
  );
}

function RegionalCoverage({
  data,
  selectedRegion,
  onRegionChange,
}: {
  data: TribunalJudicialActivityDirectoryResponse;
  selectedRegion: string;
  onRegionChange: (region: string) => void;
}) {
  return (
    <section aria-labelledby="regional-coverage-title" className="mb-16 border-t border-rule pt-14">
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
        <div>
          <h2 id="regional-coverage-title" className="title-section">
            Où les données sont-elles assez denses ?
          </h2>
          <p className="mt-3 text-sm text-ink-soft">Niveau 2 · Ressorts judiciaires</p>
        </div>
        {selectedRegion ? (
          <button type="button" onClick={() => onRegionChange("")} className="text-action">
            Revenir à toute la France
          </button>
        ) : null}
      </div>

      <div className="mt-8 grid gap-x-10 sm:grid-cols-2 lg:grid-cols-3" role="list">
        {data.regions.map((region) => (
          <div key={region.name} role="listitem">
            <button
              type="button"
              aria-pressed={selectedRegion === region.name}
              onClick={() => onRegionChange(selectedRegion === region.name ? "" : region.name)}
              className="group h-full w-full cursor-pointer border-t border-rule py-4 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft aria-pressed:border-gold-text aria-pressed:bg-surface"
            >
              <span className="title-row flex items-center gap-2.5 group-hover:text-gold-text">
                <span
                  aria-hidden
                  className="size-2 border-[1.5px] border-current group-aria-pressed:border-gold group-aria-pressed:bg-gold"
                />
                {region.name}
              </span>
              <span className="mt-2 block text-sm text-ink-soft">
                {region.coverage.publishableCourtProfiles}/{region.coverage.trackedCourts} profils
                historiques publiables parmi les tribunaux suivis
              </span>
              <span className="mt-2 block text-sm font-semibold">
                Historique · mise médiane {formatCurrencyMedian(region.startingPriceRangeEur)}
              </span>
              <span className="mt-1 block text-sm text-ink-soft">
                Pipeline · {formatNumber(region.upcomingSales)} à venir · mise médiane{" "}
                {formatCurrencyMedian(region.upcomingStartingPriceRangeEur)}
              </span>
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}

function TribunalProfile({
  tribunal,
  tribunals,
  selectedPropertyType,
  onCourtChange,
  onPropertyTypeChange,
}: {
  tribunal: TribunalJudicialActivityResponse;
  tribunals: TribunalJudicialActivityResponse[];
  selectedPropertyType: string;
  onCourtChange: (courtCode: string) => void;
  onPropertyTypeChange: (propertyType: string) => void;
}) {
  const selectedType = tribunal.activity.propertyTypeBenchmarks.find(
    (benchmark) => benchmark.propertyType === selectedPropertyType,
  );
  const priceRange = selectedType?.startingPriceRangeEur ?? tribunal.activity.startingPriceRangeEur;
  const leadRange =
    selectedType?.discoveryLeadRangeDays ?? tribunal.activity.discoveryLeadRangeDays;
  const scopeLabel = selectedType
    ? propertyTypeLabel(selectedType.propertyType)
    : "Tous types de biens";

  return (
    <article className="mt-14 border-t border-rule pt-14" aria-labelledby="court-title">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-end">
        <div>
          <h2 id="court-title" className="title-section">
            {tribunal.court.name}
          </h2>
          <p className="mt-3 text-sm text-ink-soft">
            Profil statistique du tribunal ·{" "}
            {tribunal.court.judicialRegion ?? "Ressort judiciaire non publié"}
          </p>
        </div>
        <label>
          <span className="text-sm text-ink-soft">Tribunal affiché</span>
          <select
            value={tribunal.court.code}
            onChange={(event) => onCourtChange(event.target.value)}
            className="field-line"
          >
            {tribunals.map((item) => (
              <option key={item.court.code} value={item.court.code}>
                {item.court.name} · {item.activity.upcomingSales} à venir
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="mt-10 flex flex-col gap-x-10 gap-y-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="font-semibold">Affiner l’historique observé par type de bien</p>
          <p className="mt-1 text-sm text-ink-soft">
            Les petits groupes restent masqués sous {TRIBUNAL_STATISTICS_RANGE_MIN_SAMPLE} audiences
            passées.
          </p>
        </div>
        <label className="sm:w-72">
          <span className="sr-only">Type de bien</span>
          <select
            value={selectedPropertyType}
            onChange={(event) => onPropertyTypeChange(event.target.value)}
            className="field-line"
          >
            <option value="">Tous types de biens</option>
            {tribunal.activity.propertyTypeBenchmarks.map((benchmark) => (
              <option key={benchmark.propertyType} value={benchmark.propertyType}>
                {propertyTypeLabel(benchmark.propertyType)} · {benchmark.observedSales}
              </option>
            ))}
          </select>
        </label>
      </div>

      <section aria-labelledby="court-observed-title" className="mt-12">
        <div className="mb-5">
          <h3 id="court-observed-title" className="title-row">
            Audiences passées · {tribunal.period.historyMonths} mois
          </h3>
          <p className="mt-1 text-sm text-ink-soft">Historique observé</p>
        </div>
        <div className="grid gap-x-10 md:grid-cols-3">
          <ProfileMetric
            label={`Mise à prix médiane · ${scopeLabel}`}
            value={formatCurrencyMedian(priceRange)}
            detail={formatCurrencyRange(priceRange)}
          />
          <ProfileMetric
            label={`Détection → audience · ${scopeLabel}`}
            value={formatDaysMedian(leadRange)}
            detail={formatDaysRange(leadRange)}
          />
          <ProfileMetric
            label="Audiences passées observées"
            value={formatNumber(tribunal.activity.observedPastSales)}
            detail={`Depuis le ${formatDate(tribunal.period.historyStart)} · dont ${formatNumber(
              tribunal.provenance.archivedPastSales,
            )} issues de l’archive`}
          />
        </div>
      </section>

      <section aria-labelledby="court-upcoming-title" className="mt-12">
        <div className="mb-5">
          <h3 id="court-upcoming-title" className="title-row">
            Audiences programmées sur les 12 prochains mois
          </h3>
          <p className="mt-1 text-sm text-ink-soft">Pipeline à venir</p>
        </div>
        <div className="grid gap-x-10 md:grid-cols-2 xl:grid-cols-4">
          <ProfileMetric
            label="Mise à prix médiane · à venir"
            value={formatCurrencyMedian(tribunal.activity.upcomingStartingPriceRangeEur)}
            detail={formatCurrencyRange(tribunal.activity.upcomingStartingPriceRangeEur)}
          />
          <ProfileMetric
            label="Détection → audience · à venir"
            value={formatDaysMedian(tribunal.activity.upcomingDiscoveryLeadRangeDays)}
            detail={formatDaysRange(tribunal.activity.upcomingDiscoveryLeadRangeDays)}
          />
          <ProfileMetric
            label="Audience suivante suivie"
            value={formatDate(tribunal.activity.nextSaleAt, "Aucune date")}
            detail={`${formatNumber(tribunal.activity.upcomingSales90Days)} dans les 90 prochains jours`}
          />
          <ProfileMetric
            label="Visite annoncée · à venir"
            value={formatPercentMetric(tribunal.activity.visitCoverage)}
            detail={sampleLabel(tribunal.activity.visitCoverage, "annonce")}
          />
        </div>
      </section>

      <div className="mt-10 grid gap-x-16 gap-y-10 lg:grid-cols-2">
        <section className="border-t border-rule pt-6" aria-labelledby="interpret-title">
          <h3 id="interpret-title" className="title-row">
            Comment lire ces chiffres ?
          </h3>
          <p className="mt-3 text-ink-soft">
            Les fourchettes historiques vont du 25e au 75e percentile : la moitié des audiences
            passées retenues se situe à l’intérieur. Une mise à prix basse ne signifie pas que le
            bien sera adjugé à ce montant. Les frais, l’état du bien et la concurrence restent
            déterminants.
          </p>
          <p className="mt-3 text-sm text-ink-soft">
            Échantillons : {priceRange.sampleSize} mises à prix et {leadRange.sampleSize} délais. Le
            pipeline ne retient que des annonces vérifiées ou recoupées ; l’archive du graphe des
            résultats ne conserve ni ce statut ni les dates de visite.
            {tribunal.provenance.mergedDuplicateAnnouncements > 0
              ? ` ${formatNumber(tribunal.provenance.mergedDuplicateAnnouncements)} doublons entre sources ont été regroupés.`
              : ""}
          </p>
        </section>

        <section className="border-t border-rule pt-6" aria-labelledby="outcome-title">
          <h3 id="outcome-title" className="title-row">
            Issues définitives et délais de décision non publiés
          </h3>
          <p className="mt-1 text-sm font-semibold text-warning">Résultats d’adjudication</p>
          <p className="mt-3 text-ink-soft">
            Les prix déclarés par Licitor sont consultables dans le module Analyse ci-dessus. Ils ne
            prouvent ni la décision judiciaire définitive, ni un délai de décision. Ces indicateurs
            restent indisponibles faute d’un échantillon de décisions vérifiées.
          </p>
        </section>
      </div>

      <p className="mt-10 max-w-3xl text-sm text-ink-soft">
        Indicateurs de couverture Immojudis, non exhaustifs du greffe et non prédictifs d’une vente
        individuelle. Données en attente, conflictuelles ou sans rattachement exact exclues.
      </p>
    </article>
  );
}

function ProfileMetric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="border-t border-rule pt-4 pb-8">
      <p className="text-sm text-ink-soft">{label}</p>
      <p className="figure mt-2 text-4xl">{value}</p>
      <p className="mt-2 text-sm text-ink-soft">{detail}</p>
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
      <p className="mt-2 text-sm">Aucune valeur de remplacement n’est générée.</p>
      <button type="button" onClick={onRetry} className="mt-4 text-sm font-semibold underline">
        Réessayer
      </button>
    </div>
  );
}

function formatCurrencyMedian(metric: TribunalJudicialActivityRangeMetric): string {
  return metric.status === "published" ? formatPrice(metric.p50) : "Non publié";
}

function formatCurrencyRange(metric: TribunalJudicialActivityRangeMetric): string {
  if (metric.status === "published") {
    return `Fourchette centrale ${formatPrice(metric.p25)} – ${formatPrice(metric.p75)}`;
  }
  if (metric.status === "range_only") {
    return `De ${formatPrice(metric.min)} à ${formatPrice(metric.max)} · ${metric.sampleSize} annonces, médiane à partir de ${TRIBUNAL_STATISTICS_MEDIAN_MIN_SAMPLE}`;
  }
  return `${metric.sampleSize} annonces · minimum requis : ${TRIBUNAL_STATISTICS_RANGE_MIN_SAMPLE}`;
}

function formatDaysMedian(metric: TribunalJudicialActivityRangeMetric): string {
  return metric.status === "published" ? `${formatNumber(metric.p50)} jours` : "Non publié";
}

function formatDaysRange(metric: TribunalJudicialActivityRangeMetric): string {
  if (metric.status === "published") {
    return `Fourchette centrale ${formatNumber(metric.p25)} – ${formatNumber(metric.p75)} jours`;
  }
  if (metric.status === "range_only") {
    return `De ${formatNumber(metric.min)} à ${formatNumber(metric.max)} jours · ${metric.sampleSize} délais, médiane à partir de ${TRIBUNAL_STATISTICS_MEDIAN_MIN_SAMPLE}`;
  }
  return `${metric.sampleSize} délais · minimum requis : ${TRIBUNAL_STATISTICS_RANGE_MIN_SAMPLE}`;
}

function formatPercentMetric(
  metric: TribunalJudicialActivityResponse["activity"]["visitCoverage"],
): string {
  return metric.status === "published" ? formatShareAsPercent(metric.value) : "Non publié";
}

function sampleLabel(
  metric: TribunalJudicialActivityResponse["activity"]["visitCoverage"],
  noun: string,
): string {
  return (
    formatNumber(metric.sampleSize) +
    " " +
    noun +
    (metric.sampleSize > 1 ? "s" : "") +
    " retenue" +
    (metric.sampleSize > 1 ? "s" : "")
  );
}

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLocaleLowerCase("fr-FR");
}
