import { PointRange } from "@/components/PointRange";
import type { MarketEstimate as DvfMarketEstimate } from "@/lib/market.server";
import { formatDate, formatPrice, formatPricePerM2, formatSurface } from "@/lib/format";
import { observedMedianPricePerM2 } from "@/lib/market-estimate-display";

const fmt = (value: number) => formatPrice(Math.round(value || 0));
const ppm2 = (value: number | null | undefined) => formatPricePerM2(value);

/**
 * La période de tout l'échantillon de ventes DVF retenu (`samplePeriod`, calculée côté serveur),
 * sinon la profondeur d'historique demandée (`yearsBack`). Les ventes listées (`recentTransactions`)
 * ne sont que les meilleurs comparables : elles ne donnent pas la période de l'échantillon.
 */
export function dvfPeriodLabel(estimate: DvfMarketEstimate): string {
  const period = estimate.samplePeriod;
  if (
    period &&
    Number.isFinite(Date.parse(period.from)) &&
    Number.isFinite(Date.parse(period.to))
  ) {
    const first = formatDate(period.from);
    const last = formatDate(period.to);
    return first === last ? `le ${first}` : `du ${first} au ${last}`;
  }
  return `sur les ${estimate.yearsBack} dernières années`;
}

export function MarketPriceDistribution({ estimate }: { estimate: DvfMarketEstimate }) {
  // Les quartiles suffisent à montrer la zone observée ; la médiane manquante est alors dite telle quelle.
  // Une médiane seule (repli sur la médiane DVF agrégée) n'a pas de zone : pas de réglette, plutôt
  // qu'une réglette de 0 à 0 (n° 50).
  const hasRange = Boolean(
    estimate.medianUnitPriceEur ||
    (estimate.p25PricePerM2 && estimate.p75PricePerM2) ||
    (estimate.minPricePerM2 && estimate.maxPricePerM2),
  );
  return (
    <div className="mt-14 grid gap-10">
      {hasRange ? <PriceRange estimate={estimate} /> : null}
      {estimate.comparableMode !== "address_history" ? (
        <AddressHistory estimate={estimate} />
      ) : null}
    </div>
  );
}

function PriceRange({ estimate }: { estimate: DvfMarketEstimate }) {
  if (estimate.surfaceBasis === "unit" && estimate.medianUnitPriceEur) {
    return (
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 border-y border-rule py-4">
        <span className="text-ink-soft">Prix unitaire observé</span>
        <span className="tabular-nums">
          {estimate.p10UnitPriceEur ? formatPrice(estimate.p10UnitPriceEur) : "—"} à{" "}
          {estimate.p90UnitPriceEur ? formatPrice(estimate.p90UnitPriceEur) : "—"}
          {" · médiane "}
          <strong>{formatPrice(estimate.medianUnitPriceEur)}</strong>
        </span>
      </div>
    );
  }
  const min = estimate.minPricePerM2 ?? estimate.p25PricePerM2 ?? 0;
  const max = estimate.maxPricePerM2 ?? estimate.p75PricePerM2 ?? 0;
  // Les quartiles observés quand l'estimation les garde : p25 et p75 sont élargis de force sur un
  // petit échantillon, et ne sont alors plus ceux de « la moitié des ventes ».
  const observed = estimate.observedP25PricePerM2 != null && estimate.observedP75PricePerM2 != null;
  const p25 = (observed ? estimate.observedP25PricePerM2 : estimate.p25PricePerM2) ?? min;
  const p75 = (observed ? estimate.observedP75PricePerM2 : estimate.p75PricePerM2) ?? max;
  // Pas de médiane fabriquée : ni le milieu de p25 et p75, ni le p50 du mélange avec le modèle.
  const median = observedMedianPricePerM2(estimate);
  const span = Math.max(1, max - min);
  const pos = (value: number) => ((value - min) / span) * 100;

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 text-lg font-semibold">
        <span>
          {estimate.surfaceBasis === "land" ? "Prix foncier au m² observé" : "Prix au m² observé"}
        </span>
        <span className="tabular-nums">
          {median != null ? (
            <>
              médiane <strong className="font-semibold text-gold-text">{ppm2(median)}</strong>
            </>
          ) : (
            "médiane non disponible"
          )}
        </span>
      </div>
      <p className="mt-1 text-note text-ink-soft">
        {estimate.sampleSize} vente{estimate.sampleSize > 1 ? "s" : ""} comparable
        {estimate.sampleSize > 1 ? "s" : ""} (une par parcelle) · {estimate.source} ·{" "}
        {dvfPeriodLabel(estimate)}
      </p>
      {/* La moitié des ventes (p25 à p75) : une couleur unie, qui ne dit rien de bon ou de mauvais. */}
      <PointRange
        className="mt-6"
        from={pos(p25)}
        to={pos(p75)}
        mark={median != null ? pos(median) : null}
        markTitle={median != null ? `Médiane ${ppm2(median)}` : undefined}
      />
      <div className="mt-3 flex flex-wrap justify-between gap-x-6 text-note tabular-nums text-ink-soft">
        <span>min {ppm2(min)}</span>
        <span>
          {observed ? "la moitié des ventes" : "zone retenue"} entre {ppm2(p25)} et {ppm2(p75)}
        </span>
        <span>max {ppm2(max)}</span>
      </div>
    </div>
  );
}

function AddressHistory({ estimate }: { estimate: DvfMarketEstimate | null }) {
  const history = estimate?.addressHistory ?? [];
  return (
    <div>
      <div className="text-lg font-semibold">Historique de l'adresse</div>
      {history.length === 0 ? (
        <p className="mt-2 text-ink-soft">
          {estimate?.addressHistoryProven
            ? "Aucune vente connue à cette adresse dans les données DVF récentes."
            : "Ventes passées non établies : la parcelle du bien n’est pas confirmée."}
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-rule border-y border-rule">
          {history.map((sale, index) => (
            <li
              key={`${sale.date}-${sale.totalPrice}-${index}`}
              className="grid grid-cols-[auto_1fr_auto] items-baseline gap-4 py-3"
            >
              <span className="tabular-nums text-ink-soft">{formatDate(sale.date)}</span>
              <span className="tabular-nums">
                <span className="whitespace-nowrap">{fmt(sale.totalPrice)}</span>
                {sale.surface ? (
                  <>
                    {" "}
                    <span className="whitespace-nowrap text-ink-soft">
                      · {formatSurface(sale.surface)}
                    </span>
                  </>
                ) : null}
              </span>
              <span className="whitespace-nowrap tabular-nums text-ink-soft">
                {sale.pricePerM2 ? ppm2(sale.pricePerM2) : "—"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
