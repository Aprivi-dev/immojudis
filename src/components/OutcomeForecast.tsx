"use client";

import { useState } from "react";
import Ban from "lucide-react/dist/esm/icons/ban.js";
import CalendarClock from "lucide-react/dist/esm/icons/calendar-clock.js";
import CalendarDays from "lucide-react/dist/esm/icons/calendar-days.js";
import ChartNoAxesCombined from "lucide-react/dist/esm/icons/chart-no-axes-combined.js";
import CircleDashed from "lucide-react/dist/esm/icons/circle-dashed.js";
import Gavel from "lucide-react/dist/esm/icons/gavel.js";
import Landmark from "lucide-react/dist/esm/icons/landmark.js";
import ShieldCheck from "lucide-react/dist/esm/icons/shield-check.js";
import TrendingUp from "lucide-react/dist/esm/icons/trending-up.js";
import Users from "lucide-react/dist/esm/icons/users.js";
import type { OutcomeGraphForecastQuery } from "@/hooks/use-outcome-graph-forecast";
import { formatDate, formatPrice, formatShareAsPercent } from "@/lib/format";
import {
  ceilingPositionInForecastRange,
  roundProbabilityToFivePercent,
  type ForecastRangePosition,
  type OutcomeGraphForecast,
  type OutcomeGraphQuantiles,
} from "@/lib/outcome-graph";

export function OutcomeForecast({ forecastQuery }: { forecastQuery: OutcomeGraphForecastQuery }) {
  const [ceilingDraft, setCeilingDraft] = useState("");

  const forecast = forecastQuery.data?.forecast;
  if (!forecast || forecast.status !== "ready" || !forecast.initialPrice || !forecast.finalPrice) {
    return null;
  }

  return (
    <OutcomeForecastReady
      forecast={forecast}
      initialPrice={forecast.initialPrice}
      finalPrice={forecast.finalPrice}
      ceilingDraft={ceilingDraft}
      onCeilingDraftChange={setCeilingDraft}
    />
  );
}

function OutcomeForecastReady({
  forecast,
  initialPrice,
  finalPrice,
  ceilingDraft,
  onCeilingDraftChange,
}: {
  forecast: OutcomeGraphForecast;
  initialPrice: OutcomeGraphQuantiles;
  finalPrice: OutcomeGraphQuantiles;
  ceilingDraft: string;
  onCeilingDraftChange: (value: string) => void;
}) {
  const initialCeilingCents = finalPrice.p50Cents;
  const ceilingCents = ceilingCentsFromDraft(ceilingDraft, initialCeilingCents);

  const flowSteps = [
    {
      label: "Audience tenue",
      value: forecast.flow.heldProbability,
      icon: Users,
      tone: "navy" as const,
    },
    {
      label: "Adjudication si audience tenue",
      value: forecast.flow.adjudicatedIfHeldProbability,
      icon: Gavel,
      tone: "gold" as const,
    },
    {
      label: "Enchères désertes si audience tenue",
      value: forecast.flow.noBidIfHeldProbability,
      icon: CircleDashed,
      tone: "muted" as const,
    },
    {
      label: "Report",
      value: forecast.flow.postponedProbability,
      icon: CalendarClock,
      tone: "muted" as const,
    },
    {
      label: "Annulation ou vente non requise",
      value: forecast.flow.cancelledOrNotRequestedProbability,
      icon: Ban,
      tone: "muted" as const,
    },
  ];

  return (
    <section
      id="outcome-forecast"
      aria-labelledby="outcome-forecast-title"
      className="scroll-mt-2 border-b border-brand-navy/10 bg-background"
    >
      <div className="mx-auto max-w-[1410px] px-4 py-12 sm:px-6 lg:px-8 lg:py-16">
        <h2
          id="outcome-forecast-title"
          className="font-display text-4xl font-medium text-brand-navy sm:text-5xl"
        >
          Prévision de l’audience
        </h2>

        <div className="relative mt-9 md:grid md:grid-cols-5 md:gap-5">
          <div
            aria-hidden
            className="absolute left-[1.35rem] top-6 hidden h-px w-[calc(100%-2.7rem)] bg-brand-navy/15 md:block"
          />
          <div
            aria-hidden
            className="absolute bottom-5 left-[1.35rem] top-6 w-px bg-brand-navy/15 md:hidden"
          />
          {flowSteps.map((step) => (
            <FlowStep key={step.label} {...step} />
          ))}
        </div>

        <div className="mt-10 grid gap-8 border-y border-brand-navy/14 py-8 lg:grid-cols-2 lg:gap-0">
          <PriceDistribution
            label="Prix initial médian estimé"
            quantiles={initialPrice}
            className="lg:pr-10"
          />
          <div className="border-t border-brand-navy/14 pt-8 lg:border-l lg:border-t-0 lg:pl-10 lg:pt-0">
            <PriceDistribution label="Prix définitif médian estimé" quantiles={finalPrice} />
            <p className="mt-6 text-sm text-brand-navy/72 sm:text-base">
              Probabilité de surenchère&nbsp;: non chiffrée (pas encore vérifiée sur des audiences
              passées).
            </p>
          </div>
        </div>

        <div className="mt-8 rounded-lg border border-brand-navy/18 bg-white p-5 shadow-[var(--shadow-float)] sm:p-7">
          <label
            htmlFor="outcome-ceiling"
            className="block font-display text-2xl font-semibold text-brand-navy"
          >
            Votre plafond
          </label>
          <div className="relative mt-4 max-w-[17rem]">
            <input
              id="outcome-ceiling"
              type="number"
              min={0}
              step={5_000}
              value={ceilingDraft || String(Math.round(initialCeilingCents / 100))}
              onChange={(event) => onCeilingDraftChange(event.target.value)}
              className="h-14 w-full rounded-md border border-brand-navy/20 bg-white px-4 pr-12 font-display text-2xl font-semibold text-brand-navy transition focus:border-gold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft"
              aria-invalid={ceilingCents == null || undefined}
              aria-describedby={
                ceilingCents == null
                  ? "outcome-ceiling-help outcome-ceiling-error"
                  : "outcome-ceiling-help"
              }
            />
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 right-4 flex items-center font-display text-xl text-ink-soft"
            >
              €
            </span>
          </div>
          <p id="outcome-ceiling-help" className="mt-3 text-xs leading-relaxed text-brand-navy/70">
            Ce montant reste dans votre navigateur et n’alimente aucune cohorte.
          </p>

          <div className="mt-7 border-t border-brand-navy/12 pt-6">
            {ceilingCents == null ? (
              <p
                id="outcome-ceiling-error"
                className="max-w-2xl text-base font-medium leading-relaxed text-brand-navy sm:text-lg"
              >
                Saisissez un montant positif.
              </p>
            ) : (
              <p className="max-w-2xl text-base font-medium leading-relaxed text-brand-navy sm:text-lg">
                {ceilingPositionSentence(finalPrice, ceilingCents)}
              </p>
            )}
            <p className="mt-3 max-w-2xl text-xs leading-relaxed text-ink-soft">
              Aucune probabilité n’est affichée pour votre plafond&nbsp;: cette lecture n’a pas
              encore été comparée au résultat réel d’un nombre suffisant d’audiences.
            </p>
          </div>
        </div>

        <ForecastMeta forecast={forecast} />

        <details className="mt-7 border-t border-brand-navy/12 pt-5 text-sm text-ink-soft">
          <summary className="cursor-pointer font-semibold text-brand-navy">
            Méthode, facteurs et limites
          </summary>
          <div className="mt-4 grid gap-6 lg:grid-cols-2">
            <ul className="space-y-2">
              {forecast.explanationFactors.map((factor) => (
                <li key={factor.label}>
                  <strong className="text-brand-navy">{factor.label} :</strong> {factor.detail}
                </li>
              ))}
            </ul>
            <ul className="list-disc space-y-2 pl-5">
              {forecast.limitations.map((limitation) => (
                <li key={limitation}>{limitation}</li>
              ))}
            </ul>
          </div>
        </details>
      </div>
    </section>
  );
}

function FlowStep({
  label,
  value,
  icon: Icon,
  tone,
}: {
  label: string;
  value: number | null;
  icon: typeof Users;
  tone: "navy" | "gold" | "muted";
}) {
  const toneClass =
    tone === "navy"
      ? "border-brand-navy bg-brand-navy text-white"
      : tone === "gold"
        ? "border-gold bg-white text-gold-text"
        : "border-brand-navy/18 bg-white text-ink-soft";
  return (
    <div className="relative grid grid-cols-[2.75rem_minmax(0,1fr)] gap-4 pb-7 last:pb-0 md:block md:pb-0 md:text-center">
      <span
        className={`relative z-10 grid h-11 w-11 place-items-center rounded-full border ${toneClass} md:mx-auto`}
      >
        <Icon className="h-4 w-4" aria-hidden />
      </span>
      <div className="pt-0.5 md:mt-3 md:pt-0">
        <p
          className={`text-sm font-medium ${tone === "gold" ? "text-gold-text" : "text-brand-navy/72"}`}
        >
          {label}
        </p>
        <p
          className={`mt-1 font-display text-4xl font-medium leading-none ${tone === "gold" ? "text-gold-text" : "text-brand-navy"}`}
        >
          <ApproximateProbability probability={value} />
        </p>
      </div>
    </div>
  );
}

function PriceDistribution({
  label,
  quantiles,
  className = "",
}: {
  label: string;
  quantiles: OutcomeGraphQuantiles;
  className?: string;
}) {
  // Une échelle en euros : chaque repère est placé à sa vraie position, pas à une place fixe.
  const span = Math.max(1, quantiles.p90Cents - quantiles.p10Cents);
  const lowCents = Math.max(0, quantiles.p10Cents - span * 0.25);
  const highCents = quantiles.p90Cents + span * 0.25;
  const position = (cents: number) =>
    `${(Math.min(1, Math.max(0, (cents - lowCents) / (highCents - lowCents))) * 100).toFixed(1)}%`;
  return (
    <div className={className}>
      <p className="text-base font-medium text-brand-navy sm:text-lg">{label}</p>
      <p className="mt-2 font-display text-5xl font-medium leading-none text-brand-navy sm:text-6xl">
        {formatPrice(euros(quantiles.p50Cents))}
      </p>
      <p className="mt-4 text-sm text-brand-navy/72 sm:text-base">
        Fourchette probable à 80 % :{" "}
        <strong className="font-display text-xl font-semibold text-gold-text">
          {formatPrice(euros(quantiles.p10Cents))} – {formatPrice(euros(quantiles.p90Cents))}
        </strong>
      </p>
      <div className="mt-7">
        <p className="text-xs text-ink-soft">
          Repères sur une échelle en euros : 10 %, médiane et 90 %.
        </p>
        <div className="relative mt-3 h-1 rounded-full bg-brand-navy/12" aria-hidden>
          <span
            className="absolute inset-y-0 bg-gold"
            style={{
              left: position(quantiles.p10Cents),
              right: `calc(100% - ${position(quantiles.p90Cents)})`,
            }}
          />
          <span
            className="absolute -top-1 h-3 w-px bg-brand-navy/65"
            style={{ left: position(quantiles.p10Cents) }}
          />
          <span
            className="absolute -top-1 h-3 w-px bg-brand-navy"
            style={{ left: position(quantiles.p50Cents) }}
          />
          <span
            className="absolute -top-1 h-3 w-px bg-brand-navy/65"
            style={{ left: position(quantiles.p90Cents) }}
          />
        </div>
        <div className="mt-1 flex justify-between text-xs tabular-nums text-ink-soft">
          <span>{formatPrice(euros(lowCents))}</span>
          <span>Prix, en euros</span>
          <span>{formatPrice(euros(highCents))}</span>
        </div>
        <dl className="mt-3 grid grid-cols-3 font-display text-base font-semibold text-brand-navy/72 sm:text-lg">
          <div>
            <dt className="font-sans text-xs font-normal text-ink-soft">10 %</dt>
            <dd>{formatPrice(euros(quantiles.p10Cents))}</dd>
          </div>
          <div className="text-center">
            <dt className="font-sans text-xs font-normal text-ink-soft">Médiane</dt>
            <dd className="text-gold-text">{formatPrice(euros(quantiles.p50Cents))}</dd>
          </div>
          <div className="text-right">
            <dt className="font-sans text-xs font-normal text-ink-soft">90 %</dt>
            <dd>{formatPrice(euros(quantiles.p90Cents))}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

function ForecastMeta({ forecast }: { forecast: OutcomeGraphForecast }) {
  const pressure = forecast.pressure;
  const confidence = forecast.confidence;
  const items = [
    {
      icon: TrendingUp,
      label: "Pression concurrentielle",
      value: pressure ? `${pressure.score}/100 — ${pressure.label}` : "À confirmer",
    },
    {
      icon: ShieldCheck,
      label: "Niveau de confiance",
      value: confidence ? capitalize(confidence.label) : "À confirmer",
    },
    {
      icon: ChartNoAxesCombined,
      label: "Échantillon",
      value: confidence ? `${confidence.sampleSize} résultats A/B` : "À confirmer",
    },
    {
      icon: Landmark,
      label: "Résultats dans ce tribunal",
      value: confidence ? String(confidence.tribunalSampleSize) : "À confirmer",
    },
    {
      icon: CalendarDays,
      label: "Date de calcul",
      value: formatCalculationDate(forecast.generatedAt),
    },
  ];

  return (
    <div className="mt-8 grid border-y border-brand-navy/14 sm:grid-cols-2 lg:grid-cols-5">
      {items.map((item) => (
        <div
          key={item.label}
          className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-3 border-b border-brand-navy/10 px-3 py-5 last:border-b-0 sm:[&:nth-last-child(-n+2)]:border-b-0 lg:border-b-0 lg:border-r lg:last:border-r-0"
        >
          <item.icon className="mt-0.5 h-5 w-5 text-gold-text" aria-hidden />
          <dl>
            <dt className="text-xs text-brand-navy/70">{item.label}</dt>
            <dd className="mt-1 text-sm font-semibold text-brand-navy">{item.value}</dd>
          </dl>
        </div>
      ))}
    </div>
  );
}

/** Champ vide : le prix médian estimé. `null` : saisie invalide ou négative. */
function ceilingCentsFromDraft(draft: string, defaultCents: number): number | null {
  if (draft === "") return defaultCents;
  const ceilingEuros = Number(draft);
  return Number.isFinite(ceilingEuros) && ceilingEuros >= 0 ? Math.round(ceilingEuros * 100) : null;
}

const FORECAST_RANGE_POSITION_TEXT: Record<Exclude<ForecastRangePosition, "at_median">, string> = {
  below_range: "sous la fourchette estimée",
  lower_half: "entre le bas de la fourchette et le prix médian estimé",
  upper_half: "entre le prix médian estimé et le haut de la fourchette",
  above_range: "au-dessus de la fourchette estimée",
};

function ceilingPositionSentence(quantiles: OutcomeGraphQuantiles, ceilingCents: number): string {
  const ceiling = formatPrice(euros(ceilingCents));
  const range = `fourchette ${formatPrice(euros(quantiles.p10Cents))} – ${formatPrice(euros(quantiles.p90Cents))}`;
  const position = ceilingPositionInForecastRange(quantiles, ceilingCents);
  if (position === "at_median") {
    return `Votre plafond de ${ceiling} se situe au niveau du prix médian estimé (${range}).`;
  }
  const median = formatPrice(euros(quantiles.p50Cents));
  return `Votre plafond de ${ceiling} se situe ${FORECAST_RANGE_POSITION_TEXT[position]} (${range}, prix médian ${median}).`;
}

type ApproximateParts = { prefix: string | null; value: string };

/**
 * Une probabilité telle qu'on peut l'affirmer : arrondie à 5 %, précédée de « environ ». Jamais un
 * pourcentage entier qui laisserait croire à une précision absente.
 */
function approximateProbability(probability: number | null): ApproximateParts {
  if (probability == null) return { prefix: null, value: "Inconnu" };
  const rounded = roundProbabilityToFivePercent(probability);
  if (probability > 0 && rounded === 0) return { prefix: "moins de", value: "5 %" };
  if (probability < 1 && rounded === 1) return { prefix: "plus de", value: "95 %" };
  return { prefix: "environ", value: formatShareAsPercent(rounded) };
}

function ApproximateProbability({ probability }: { probability: number | null }) {
  const { prefix, value } = approximateProbability(probability);
  if (!prefix) return <>{value}</>;
  return (
    <>
      <span className="block font-sans text-sm font-medium leading-tight text-brand-navy/70 sm:text-base">
        {prefix}
      </span>{" "}
      {value}
    </>
  );
}

function euros(valueCents: number): number {
  return valueCents / 100;
}

function formatCalculationDate(value: string | null): string {
  if (!value) return "À confirmer";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() <= 1970) return "À confirmer";
  return formatDate(value);
}

function capitalize(value: string): string {
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}
