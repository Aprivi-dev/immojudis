"use client";

import type { ReactNode } from "react";
import dynamic from "next/dynamic";
import ArrowRight from "lucide-react/dist/esm/icons/arrow-right.js";
import BadgeEuro from "lucide-react/dist/esm/icons/badge-euro.js";
import ChartNoAxesCombined from "lucide-react/dist/esm/icons/chart-no-axes-combined.js";
import ShieldCheck from "lucide-react/dist/esm/icons/shield-check.js";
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
    <details id="tribunal-perspective" className={panelStyles.disclosure} open={open}>
      <summary
        onClick={(event) => {
          event.preventDefault();
          onOpenChange(!open);
        }}
      >
        Perspective d’adjudication
      </summary>
      {forecastReady ? <OutcomeForecast forecastQuery={forecastQuery} /> : null}
      {statisticsAvailable ? (
        <p className="text-sm text-muted-foreground">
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
        <p className={panelStyles.marketSentence} data-testid="market-sentence">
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
          <strong>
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
          <strong className={panelStyles.confidenceText}>{confidence.confidenceLabel}</strong>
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
        <a href="#market">
          Examiner les références <ArrowRight className="h-4 w-4" aria-hidden />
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
      <h3 className="mt-10 font-display text-2xl font-semibold text-brand-navy">Marché local</h3>
      <dl className="mt-7 grid gap-4">
        <MarketFact
          icon={<BadgeEuro className="h-4 w-4" />}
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
          icon={<ChartNoAxesCombined className="h-4 w-4" />}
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
          icon={<ShieldCheck className="h-4 w-4" />}
          label="Solidité des références"
          value={marketReferenceConfidence(marketEstimate).confidenceLabel}
        />
      </dl>

      {marketEstimate && (
        <div className="mt-5 space-y-2 text-sm leading-relaxed text-brand-navy/75">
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
            <ul className="list-disc space-y-1 pl-5" aria-label="Limites des données de marché">
              {marketEstimate.qualityWarnings.map((warning, index) => (
                <li key={`${index}-${warning}`}>{warning}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {comparables.length ? (
        <div className="mt-7 rounded-lg border border-slate-200 bg-white p-5 sm:p-6">
          <h3 className="font-display text-2xl font-semibold text-brand-navy">
            {usesAddressHistory
              ? "Historique des ventes à cette adresse"
              : "Ventes de référence à proximité"}
          </h3>
          <p className="mt-1 text-sm leading-relaxed text-slate-600">
            {sampleCount} référence{sampleCount > 1 ? "s" : ""} retenue
            {sampleCount > 1 ? "s" : ""} · {comparables.length} détaillée
            {comparables.length > 1 ? "s" : ""} ci-dessous.
          </p>
          <p className="mt-1 text-sm leading-relaxed text-slate-600">
            Transactions DVF · ces prix ne constituent pas des résultats d’adjudication.
          </p>
          <ul
            className="mt-4 divide-y divide-slate-200 border-t border-slate-200"
            aria-label={usesAddressHistory ? "Historique d’adresse" : "Comparables de marché"}
          >
            {comparables.map((item, index) => (
              <li
                key={`${item.date}-${item.totalPrice}-${index}`}
                className="grid gap-2 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_8rem] sm:items-center sm:gap-4"
              >
                <div>
                  <p className="text-sm font-semibold">
                    {usesParkingSales
                      ? `${item.unitCount ?? 1} place${(item.unitCount ?? 1) > 1 ? "s" : ""}`
                      : item.surface != null && item.surface > 0
                        ? `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(item.surface)} m²`
                        : "Surface non renseignée"}
                    {item.distanceM != null ? (
                      <span className="font-normal text-slate-500"> · à {item.distanceM} m</span>
                    ) : null}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">{item.type}</p>
                </div>
                <p className="text-sm text-slate-600">{formatDate(item.date)}</p>
                <div className="sm:text-right">
                  <p className="text-lg font-semibold text-brand-navy">
                    {formatPrice(item.totalPrice)}
                  </p>
                  {item.pricePerM2 != null && item.pricePerM2 > 0 ? (
                    <p className="text-xs text-slate-500">{formatPricePerM2(item.pricePerM2)}</p>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="mt-7 border-y border-brand-navy/12 py-5 text-sm leading-relaxed text-ink-soft">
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

function MarketFact({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return (
    <div className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-3">
      <span className="text-gold-text" aria-hidden>
        {icon}
      </span>
      <dt className="text-sm font-medium text-brand-navy sm:text-base">{label}</dt>
      <dd className="text-right text-sm font-semibold text-brand-navy sm:text-base">{value}</dd>
    </div>
  );
}
