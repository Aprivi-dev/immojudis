"use client";

import dynamic from "next/dynamic";
import { useOutcomeGraphForecast } from "@/hooks/use-outcome-graph-forecast";
import { MarketPriceDistribution } from "@/components/bid-ceiling/BidCeilingMarket";
import panelStyles from "@/components/sale-detail/SaleDetailPanels.module.css";
import { formatDate, formatPrice, formatPricePerM2 } from "@/lib/format";
import type { MarketEstimate } from "@/lib/market.server";
import { marketReferenceConfidence } from "@/lib/market-comparables-analysis";
import {
  aggregateMedianSentence,
  aggregateScopeLabel,
  estimateSourceNote,
  NO_PRICE_RANGE_SENTENCE,
  observedMedianPricePerM2,
  passesPublicEstimateGate,
} from "@/lib/market-estimate-display";
import { MARKET_GAP_BAND_LABELS } from "@/lib/market-gap-band";
import type { AuctionSale } from "@/lib/types";

const OutcomeForecast = dynamic(
  () => import("@/components/OutcomeForecast").then((module) => module.OutcomeForecast),
  { loading: () => null },
);

export function TribunalEstimationEvidence({
  sale,
  valuationConflict,
  statisticsAvailable = true,
  open,
  onOpenChange,
}: {
  sale: AuctionSale;
  valuationConflict: boolean;
  /** False while the tribunal statistics are closed: the pointer to their tab is then hidden. */
  statisticsAvailable?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const forecastQuery = useOutcomeGraphForecast(sale.id, open && !valuationConflict);
  const forecastReady = !valuationConflict && forecastQuery.data?.forecast.status === "ready";
  return (
    <details id="tribunal-perspective" className="border-b border-rule" open={open}>
      <summary
        className="ruled-link"
        onClick={(event) => {
          event.preventDefault();
          onOpenChange(!open);
        }}
      >
        Perspective d’adjudication
      </summary>
      {forecastReady ? <OutcomeForecast forecastQuery={forecastQuery} /> : null}
      {statisticsAvailable ? (
        <p className="pb-7 text-ink-soft">
          Les observations du tribunal sont disponibles dans l’onglet{" "}
          <a href="#statistiques" className="font-semibold underline underline-offset-4">
            Statistiques
          </a>
          .
        </p>
      ) : null}
    </details>
  );
}

export function MarketSnapshot({
  estimate,
  loading,
  computedAt,
  partialRights = false,
}: {
  estimate: MarketEstimate | null;
  loading: boolean;
  computedAt: string | null;
  /** L'annonce mentionne un droit partiel : la vente n'est pas estimée. */
  partialRights?: boolean;
}) {
  const confidence = marketReferenceConfidence(estimate);
  const hasRange =
    estimate?.actionable &&
    estimate.estimatedValueLowEur != null &&
    estimate.estimatedValueHighEur != null;
  const history = estimate?.comparableMode === "address_history";
  const aggregate = estimate?.comparableMode === "geographic_aggregate";
  const count = history ? estimate.addressHistory.length : (estimate?.sampleSize ?? 0);
  // La valeur mise en phrase, chiffres surlignés : seulement pour des ventes comparables autour du
  // bien (ni l'historique d'une adresse, ni une moyenne départementale), avec une valeur qui passe
  // la porte publique ; sinon la fourchette seule, plus bas.
  const value =
    estimate && !history && !aggregate && passesPublicEstimateGate(estimate)
      ? Math.round((estimate.estimatedValueEur ?? 0) / 1000) * 1000
      : null;
  const hybrid = estimate?.engineKind === "hybrid_lightgbm";
  const months = estimate ? Math.round(estimate.yearsBack * 12) : 0;
  return (
    <>
      {value != null && estimate ? (
        <p className={`title-row ${panelStyles.marketSentence}`} data-testid="market-sentence">
          Valeur estimée à <span className={panelStyles.mark}>{formatPrice(value)}</span>
          {estimate.medianPricePerM2 ? (
            <>
              , soit{" "}
              <span className={panelStyles.mark}>
                {formatPricePerM2(estimate.medianPricePerM2)}
              </span>
            </>
          ) : null}
          , {estimateSourceNote(estimate)}
          {hybrid
            ? ""
            : ` à moins de ${estimate.radiusM} m${months > 0 ? ` sur ${months} mois` : ""}`}
          .
        </p>
      ) : null}
      <section className={panelStyles.marketSnapshot} aria-label="Repères de marché">
        <div>
          <span className={panelStyles.metricEyebrow}>Fourchette indicative de marché</span>
          <strong className="title-row mt-2 block">
            {hasRange
              ? `${formatPrice(estimate.estimatedValueLowEur!)} – ${formatPrice(estimate.estimatedValueHighEur!)}`
              : aggregate
                ? NO_PRICE_RANGE_SENTENCE
                : loading
                  ? "Calcul en cours…"
                  : partialRights
                    ? "Non donnée"
                    : "Références à compléter"}
          </strong>
          <p>
            {estimate?.source ?? "DVF"}
            {computedAt ? ` · Actualisée le ${formatDate(computedAt)}` : ""}
          </p>
        </div>
        <div>
          <span className={panelStyles.metricEyebrow}>Solidité des données</span>
          <strong className="mt-2 block text-xl font-semibold">{confidence.confidenceLabel}</strong>
          <p>
            {count}{" "}
            {history
              ? `vente${count > 1 ? "s" : ""} à cette adresse`
              : aggregate
                ? `vente${count > 1 ? "s" : ""} de référence`
                : `vente${count > 1 ? "s" : ""} comparable${count > 1 ? "s" : ""}`}
            {estimate
              ? ` · ${aggregate ? `Échelle ${aggregateScopeLabel(estimate) ?? ""}` : history ? "Lots potentiellement différents" : `Rayon ${estimate.radiusM} m`}`
              : ""}
          </p>
        </div>
        <a href="#market" className="text-action">
          Examiner les références
        </a>
      </section>
    </>
  );
}

export function MarketEvidence({
  marketEstimate,
  marketLoading,
  partialRights = false,
}: {
  marketEstimate: MarketEstimate | null;
  marketLoading: boolean;
  /** L'annonce mentionne un droit partiel : la vente n'est pas estimée. */
  partialRights?: boolean;
}) {
  const usesAddressHistory = marketEstimate?.comparableMode === "address_history";
  const comparables = usesAddressHistory
    ? (marketEstimate?.addressHistory ?? []).map((sale) => ({
        ...sale,
        distanceM: null,
        unitCount: null,
      }))
    : (marketEstimate?.recentTransactions ?? []);
  const usesAggregateStatistics = marketEstimate?.comparableMode === "geographic_aggregate";
  const observedMedian = marketEstimate ? observedMedianPricePerM2(marketEstimate) : null;
  const usesParkingSales = marketEstimate?.comparableMode === "unit_sales";
  const sampleCount = usesAddressHistory
    ? (marketEstimate?.addressHistory.length ?? 0)
    : (marketEstimate?.sampleSize ?? 0);
  const sampleLabel = !marketEstimate
    ? "Échantillon indisponible"
    : usesAddressHistory
      ? `${sampleCount} vente${sampleCount > 1 ? "s" : ""} à cette adresse`
      : usesParkingSales
        ? `${sampleCount} vente${sampleCount > 1 ? "s" : ""} de stationnement`
        : usesAggregateStatistics
          ? `${sampleCount} vente${sampleCount > 1 ? "s" : ""} de référence`
          : `${sampleCount} vente${sampleCount > 1 ? "s" : ""} comparable${sampleCount > 1 ? "s" : ""}`;

  return (
    <div id="market" className="min-w-0 scroll-mt-2">
      <h3 className="title-row">Marché local</h3>
      <dl className="mt-6 border-b border-rule">
        <MarketFact
          label="Valeur estimée"
          value={
            marketEstimate?.estimatedValueEur && passesPublicEstimateGate(marketEstimate)
              ? formatPrice(Math.round(marketEstimate.estimatedValueEur / 1000) * 1000)
              : marketEstimate?.estimatedValueLowEur && marketEstimate.estimatedValueHighEur
                ? `${formatPrice(marketEstimate.estimatedValueLowEur)} – ${formatPrice(marketEstimate.estimatedValueHighEur)}`
                : usesAggregateStatistics
                  ? NO_PRICE_RANGE_SENTENCE
                  : marketLoading
                    ? "Calcul…"
                    : partialRights
                      ? "Non donnée"
                      : "À compléter"
          }
        />
        <MarketFact
          label={sampleLabel}
          value={
            marketEstimate?.medianUnitPriceEur
              ? `Médiane ${formatPrice(marketEstimate.medianUnitPriceEur)} / place`
              : observedMedian
                ? `Médiane ${formatPricePerM2(observedMedian)}`
                : partialRights
                  ? "Non calculée"
                  : "Échantillon à compléter"
          }
        />
        <MarketFact
          label="Solidité des références"
          value={marketReferenceConfidence(marketEstimate).confidenceLabel}
        />
      </dl>

      {marketEstimate && (
        <div className="mt-6 max-w-[78ch] space-y-2 text-[15px] leading-relaxed text-ink-soft">
          <p>
            Source : {marketEstimate.source}
            {/* Un repli agrégé n'a pas de période de recherche connue : la période de ses
                statistiques n'est pas gardée. */}
            {usesAggregateStatistics
              ? ""
              : ` · Période de recherche : ${marketEstimate.yearsBack} ans`}
            {usesAddressHistory
              ? " · Historique de la parcelle à cette adresse"
              : usesAggregateStatistics
                ? ` · Échelle ${aggregateScopeLabel(marketEstimate) ?? ""}`
                : ` · Rayon de recherche : ${marketEstimate.radiusM} m`}
            .
          </p>
          <p>
            Ce niveau décrit les données disponibles. Il ne garantit ni le prix de revente, ni
            l’état du bien, ni le résultat des enchères.
          </p>
          {usesAddressHistory && (
            <p>
              Repli sur l’historique d’adresse faute de comparables proches. Ces transactions
              peuvent concerner des lots différents ; elles ne prouvent pas une vente antérieure de
              ce logement.
            </p>
          )}
          {marketEstimate.qualityWarnings.length > 0 && (
            <ul className="space-y-1" aria-label="Limites des données de marché">
              {marketEstimate.qualityWarnings.map((warning, index) => (
                <li key={`${index}-${warning}`}>{warning}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {comparables.length ? (
        <div className="mt-14">
          <h3 className="title-row">
            {usesAddressHistory
              ? "Historique des ventes à cette adresse"
              : "Ventes de référence à proximité"}
          </h3>
          <p className="mt-2 leading-relaxed text-ink-soft">
            {sampleCount} référence{sampleCount > 1 ? "s" : ""} retenue
            {sampleCount > 1 ? "s" : ""} · {comparables.length} détaillée
            {comparables.length > 1 ? "s" : ""} ci-dessous.
          </p>
          <p className="mt-2 leading-relaxed text-ink-soft">
            Transactions DVF · ces prix ne constituent pas des résultats d’adjudication.
          </p>
          <ul
            className="mt-6 divide-y divide-rule border-y border-rule"
            aria-label={usesAddressHistory ? "Historique d’adresse" : "Comparables de marché"}
          >
            {comparables.map((item, index) => (
              <li
                key={`${item.date}-${item.totalPrice}-${index}`}
                className="grid gap-2 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_8rem] sm:items-center sm:gap-4"
              >
                <div>
                  <p className="text-lg font-semibold">
                    {usesParkingSales
                      ? `${item.unitCount ?? 1} place${(item.unitCount ?? 1) > 1 ? "s" : ""}`
                      : item.surface != null && item.surface > 0
                        ? `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(item.surface)} m²`
                        : "Surface non renseignée"}
                    {item.distanceM != null ? (
                      <span className="font-normal text-ink-soft"> · à {item.distanceM} m</span>
                    ) : null}
                  </p>
                  <p className="text-[15px] text-ink-soft">{item.type}</p>
                </div>
                <p className="text-ink-soft">{formatDate(item.date)}</p>
                <div className="sm:text-right">
                  <p className="figure text-[1.75rem]">{formatPrice(item.totalPrice)}</p>
                  {item.pricePerM2 != null && item.pricePerM2 > 0 ? (
                    <p className="text-[15px] text-ink-soft">{formatPricePerM2(item.pricePerM2)}</p>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="mt-8 border-y border-rule py-5 leading-relaxed text-ink-soft">
          {usesAggregateStatistics && marketEstimate
            ? `${aggregateMedianSentence(marketEstimate) ?? ""} Les ventes détaillées apparaîtront dès qu’un échantillon local homogène sera disponible.`.trim()
            : partialRights
              ? `${MARKET_GAP_BAND_LABELS.partial_rights}.`
              : "Les ventes comparables seront affichées ici dès qu'un échantillon homogène est disponible."}
        </p>
      )}
      {marketEstimate ? <MarketPriceDistribution estimate={marketEstimate} /> : null}
    </div>
  );
}

function MarketFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-t border-rule py-4">
      <dt className="text-ink-soft">{label}</dt>
      <dd className="text-lg font-semibold">{value}</dd>
    </div>
  );
}
