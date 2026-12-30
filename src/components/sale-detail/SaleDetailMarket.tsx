"use client";

import { MarketPriceDistribution } from "@/components/bid-ceiling/BidCeilingMarket";
import { formatDate, formatPrice, formatPricePerM2 } from "@/lib/format";
import type { MarketEstimate } from "@/lib/market.server";
import { marketReferenceConfidence } from "@/lib/market-comparables-analysis";
import {
  aggregateMedianSentence,
  aggregateScopeLabel,
  NO_PRICE_RANGE_SENTENCE,
  observedMedianPricePerM2,
  passesPublicEstimateGate,
} from "@/lib/market-estimate-display";
import { MARKET_GAP_BAND_LABELS } from "@/lib/market-gap-band";

/** Combien de ventes fondent l'estimation, et de quelle sorte. */
export function marketSampleLabel(estimate: MarketEstimate): string {
  const mode = estimate.comparableMode;
  const count = mode === "address_history" ? estimate.addressHistory.length : estimate.sampleSize;
  const plural = count > 1 ? "s" : "";
  if (mode === "address_history") return `${count} vente${plural} à cette adresse`;
  if (mode === "unit_sales") return `${count} vente${plural} de stationnement`;
  if (mode === "geographic_aggregate") return `${count} vente${plural} de référence`;
  return `${count} vente${plural} comparable${plural}`;
}

export function MarketEvidence({
  marketEstimate,
  computedAt,
  marketLoading,
  partialRights = false,
}: {
  marketEstimate: MarketEstimate | null;
  /** Quand l'estimation a été calculée ; `null` : pas de date connue. */
  computedAt: string | null;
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
  const range =
    marketEstimate?.actionable &&
    marketEstimate.estimatedValueLowEur != null &&
    marketEstimate.estimatedValueHighEur != null
      ? `${formatPrice(marketEstimate.estimatedValueLowEur)} – ${formatPrice(marketEstimate.estimatedValueHighEur)}`
      : null;
  const value =
    marketEstimate?.estimatedValueEur && passesPublicEstimateGate(marketEstimate)
      ? formatPrice(Math.round(marketEstimate.estimatedValueEur / 1000) * 1000)
      : null;

  return (
    <div id="market" className="min-w-0 scroll-mt-2">
      <dl className="border-b border-rule">
        {value ? <MarketFact label="Valeur estimée" value={value} /> : null}
        {range || !value ? (
          <MarketFact
            label="Fourchette indicative"
            value={
              range ??
              (usesAggregateStatistics
                ? NO_PRICE_RANGE_SENTENCE
                : marketLoading
                  ? "Calcul…"
                  : partialRights
                    ? "Non donnée"
                    : "À compléter")
            }
          />
        ) : null}
        <MarketFact
          label={marketEstimate ? marketSampleLabel(marketEstimate) : "Échantillon indisponible"}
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
        <div className="mt-6 max-w-[78ch] space-y-2 text-note leading-relaxed text-ink-soft">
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
            {computedAt ? ` · Actualisée le ${formatDate(computedAt)}` : ""}.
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
        <div className="mt-10">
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
                  <p className="text-note text-ink-soft">{item.type}</p>
                </div>
                <p className="text-ink-soft">{formatDate(item.date)}</p>
                <div className="sm:text-right">
                  <p className="figure text-[1.75rem]">{formatPrice(item.totalPrice)}</p>
                  {item.pricePerM2 != null && item.pricePerM2 > 0 ? (
                    <p className="text-note text-ink-soft">{formatPricePerM2(item.pricePerM2)}</p>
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
