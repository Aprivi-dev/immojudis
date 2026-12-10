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
    <div className="mt-7 rounded-lg border border-slate-200 bg-white p-5 sm:p-6">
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
      <div className="mt-4 flex items-baseline justify-between border-y border-border py-3 text-xs">
        <span className="text-muted-foreground">Prix unitaire observé</span>
        <span className="tabular-nums text-foreground">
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
  const pos = (v: number) => `${Math.min(100, Math.max(0, ((v - min) / span) * 100))}%`;

  return (
    <div className="mt-4">
      <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
        <span>
          {estimate.surfaceBasis === "land" ? "Prix foncier au m² observé" : "Prix au m² observé"}
        </span>
        <span className="tabular-nums">
          {median != null ? (
            <>
              médiane <strong className="text-foreground">{ppm2(median)}</strong>
            </>
          ) : (
            "médiane non disponible"
          )}
        </span>
      </div>
      <p className="mt-1 text-xs normal-case tracking-normal text-muted-foreground">
        {estimate.sampleSize} vente{estimate.sampleSize > 1 ? "s" : ""} comparable
        {estimate.sampleSize > 1 ? "s" : ""} (une par parcelle) · {estimate.source} ·{" "}
        {dvfPeriodLabel(estimate)}
      </p>
      <div className="relative mt-5 h-2 rounded-full bg-muted">
        {/* Zone interquartile p25–p75 : une couleur unie, qui ne dit rien de bon ou de mauvais. */}
        <div
          className="absolute inset-y-0 rounded-full bg-foreground/35"
          style={{ left: pos(p25), right: `calc(100% - ${pos(p75)})` }}
          aria-hidden
        />
        {/* Médiane, seulement quand elle est connue */}
        {median != null ? (
          <span
            className="absolute top-1/2 h-4 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground"
            style={{ left: pos(median) }}
            title={`Médiane ${ppm2(median)}`}
            aria-hidden
          />
        ) : null}
      </div>
      <div className="mt-2 flex justify-between text-xs tabular-nums text-muted-foreground">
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
    <div className="mt-4 border-t border-border pt-4">
      <div className="text-xs font-semibold text-muted-foreground">Historique de l'adresse</div>
      {history.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          Aucune vente connue à cette adresse dans les données DVF récentes.
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-border text-sm">
          {history.map((sale, index) => (
            <li
              key={`${sale.date}-${sale.totalPrice}-${index}`}
              className="grid grid-cols-[auto_1fr_auto] items-baseline gap-3 py-2"
            >
              <span className="tabular-nums text-muted-foreground">{formatDate(sale.date)}</span>
              <span className="tabular-nums text-foreground">
                {fmt(sale.totalPrice)}
                {sale.surface ? (
                  <span className="text-muted-foreground"> · {formatSurface(sale.surface)}</span>
                ) : null}
              </span>
              <span className="tabular-nums text-muted-foreground">
                {sale.pricePerM2 ? ppm2(sale.pricePerM2) : "—"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
