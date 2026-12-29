"use client";

import { useState } from "react";
import Ban from "lucide-react/dist/esm/icons/ban.js";
import CalendarClock from "lucide-react/dist/esm/icons/calendar-clock.js";
import CircleDashed from "lucide-react/dist/esm/icons/circle-dashed.js";
import Gavel from "lucide-react/dist/esm/icons/gavel.js";
import Users from "lucide-react/dist/esm/icons/users.js";
import { useNumericDraft } from "@/hooks/use-numeric-draft";
import type { OutcomeGraphForecastQuery } from "@/hooks/use-outcome-graph-forecast";
import { formatDate, formatPrice, formatShareAsPercent } from "@/lib/format";
import {
  ceilingPositionInForecastRange,
  roundProbabilityToFivePercent,
  type ForecastRangePosition,
  type OutcomeGraphForecast,
  type OutcomeGraphQuantiles,
} from "@/lib/outcome-graph";
import { parseNumericInput } from "@/lib/parse-numeric-input";

export function OutcomeForecast({ forecastQuery }: { forecastQuery: OutcomeGraphForecastQuery }) {
  const forecast = forecastQuery.data?.forecast;
  if (!forecast || forecast.status !== "ready" || !forecast.initialPrice || !forecast.finalPrice) {
    return null;
  }

  return (
    <OutcomeForecastReady
      forecast={forecast}
      initialPrice={forecast.initialPrice}
      finalPrice={forecast.finalPrice}
    />
  );
}

function OutcomeForecastReady({
  forecast,
  initialPrice,
  finalPrice,
}: {
  forecast: OutcomeGraphForecast;
  initialPrice: OutcomeGraphQuantiles;
  finalPrice: OutcomeGraphQuantiles;
}) {
  const [ceilingDraft, setCeilingDraft] = useState("");
  const initialCeilingCents = finalPrice.p50Cents;
  const { input, error } = useNumericDraft({
    kind: "amount",
    value: ceilingDraft,
    shown: ceilingDraft || String(Math.round(initialCeilingCents / 100)),
    hintId: "outcome-ceiling-help",
    onChange: setCeilingDraft,
  });
  const ceilingEuros = parseNumericInput(ceilingDraft);
  const ceilingCents = ceilingEuros == null ? initialCeilingCents : Math.round(ceilingEuros * 100);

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
    <section id="outcome-forecast" aria-labelledby="outcome-forecast-title" className="scroll-mt-2">
      <h2 id="outcome-forecast-title" className="title-row">
        Prévision de l’audience
      </h2>

      <div className="mt-8 grid border-b border-rule md:grid-cols-5 md:gap-x-8">
        {flowSteps.map((step) => (
          <FlowStep key={step.label} {...step} />
        ))}
      </div>

      <div className="mt-14 grid gap-x-18 gap-y-12 lg:grid-cols-2">
        <PriceDistribution label="Prix initial médian estimé" quantiles={initialPrice} />
        <div>
          <PriceDistribution label="Prix définitif médian estimé" quantiles={finalPrice} />
          <p className="mt-6 text-ink-soft">
            Probabilité de surenchère&nbsp;: non chiffrée (pas encore vérifiée sur des audiences
            passées).
          </p>
        </div>
      </div>

      <div className="mt-14 border-t border-rule pt-6">
        <label htmlFor="outcome-ceiling" className="title-row block">
          Votre plafond
        </label>
        <div className="relative mt-4 max-w-[17rem]">
          <input
            {...input}
            id="outcome-ceiling"
            className="figure h-14 w-full border-b border-field-border bg-transparent pr-10 text-[2.25rem]"
          />
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-0 flex items-center text-lg text-ink-soft"
          >
            €
          </span>
        </div>
        {error}
        <p id="outcome-ceiling-help" className="mt-3 text-[15px] leading-relaxed text-ink-soft">
          Ce montant reste dans votre navigateur et n’alimente aucune cohorte.
        </p>

        <div className="mt-6">
          <p className="max-w-[62ch] text-lg font-semibold leading-relaxed">
            {ceilingPositionSentence(finalPrice, ceilingCents)}
          </p>
          <p className="mt-3 max-w-[78ch] leading-relaxed text-ink-soft">
            Aucune probabilité n’est affichée pour votre plafond&nbsp;: cette lecture n’a pas encore
            été comparée au résultat réel d’un nombre suffisant d’audiences.
          </p>
        </div>
      </div>

      <ForecastMeta forecast={forecast} />

      <details className="mt-10 border-b border-rule text-ink-soft">
        <summary className="ruled-link text-brand-navy">Méthode, facteurs et limites</summary>
        <div className="grid gap-x-18 gap-y-6 pb-8 leading-relaxed lg:grid-cols-2">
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
    <div className="border-t border-rule py-4">
      <span
        className={`relative z-10 grid h-11 w-11 place-items-center rounded-full border ${toneClass} md:mx-auto`}
      >
        <Icon className="h-4 w-4" aria-hidden />
      </span>
      <div className="pt-0.5 md:mt-3 md:pt-0">
        <p className={`${tone === "gold" ? "text-gold-text" : "text-ink-soft"}`}>{label}</p>
        <p className={`figure mt-1 text-[2.5rem] ${tone === "gold" ? "text-gold-text" : ""}`}>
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
      <p className="text-lg font-semibold">{label}</p>
      <p className="figure mt-3 text-[clamp(3rem,5vw,5rem)]">
        {formatPrice(euros(quantiles.p50Cents))}
      </p>
      <p className="mt-4 text-ink-soft">
        Fourchette probable à 80 % :{" "}
        <strong className="whitespace-nowrap font-semibold text-gold-text">
          {formatPrice(euros(quantiles.p10Cents))} – {formatPrice(euros(quantiles.p90Cents))}
        </strong>
      </p>
      <div className="mt-7">
        <p className="text-[15px] text-ink-soft">
          Repères sur une échelle en euros : 10 %, médiane et 90 %.
        </p>
        <div className="relative mt-4 h-[27px]" aria-hidden>
          <span className="absolute inset-0 bg-brand-navy/25 [mask:var(--point-solid)_0_0/10px_9px_round]" />
          <span
            className="absolute inset-y-0 bg-brand-navy [mask:var(--point-solid)_0_0/10px_9px_round]"
            style={{
              left: position(quantiles.p10Cents),
              right: `calc(100% - ${position(quantiles.p90Cents)})`,
            }}
          />
          <span
            className="absolute -inset-y-1 w-[9px] -translate-x-1/2 bg-gold"
            style={{ left: position(quantiles.p50Cents) }}
          />
        </div>
        <div className="mt-2 flex justify-between text-[15px] tabular-nums text-ink-soft">
          <span>{formatPrice(euros(lowCents))}</span>
          <span>Prix, en euros</span>
          <span>{formatPrice(euros(highCents))}</span>
        </div>
        <dl className="mt-4 grid grid-cols-3 text-lg font-semibold tabular-nums">
          <div>
            <dt className="text-[15px] font-normal text-ink-soft">10 %</dt>
            <dd>{formatPrice(euros(quantiles.p10Cents))}</dd>
          </div>
          <div className="text-center">
            <dt className="text-[15px] font-normal text-ink-soft">Médiane</dt>
            <dd className="text-gold-text">{formatPrice(euros(quantiles.p50Cents))}</dd>
          </div>
          <div className="text-right">
            <dt className="text-[15px] font-normal text-ink-soft">90 %</dt>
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
      label: "Pression concurrentielle",
      value: pressure ? `${pressure.score}/100 — ${pressure.label}` : "À confirmer",
    },
    {
      label: "Niveau de confiance",
      value: confidence ? capitalize(confidence.label) : "À confirmer",
    },
    {
      label: "Échantillon",
      value: confidence ? `${confidence.sampleSize} résultats A/B` : "À confirmer",
    },
    {
      label: "Résultats dans ce tribunal",
      value: confidence ? String(confidence.tribunalSampleSize) : "À confirmer",
    },
    {
      label: "Date de calcul",
      value: formatCalculationDate(forecast.generatedAt),
    },
  ];

  return (
    <div className="mt-14 grid gap-x-8 border-b border-rule sm:grid-cols-2 lg:grid-cols-5">
      {items.map((item) => (
        <dl key={item.label} className="border-t border-rule py-4">
          <dt className="text-ink-soft">{item.label}</dt>
          <dd className="mt-1 text-lg font-semibold">{item.value}</dd>
        </dl>
      ))}
    </div>
  );
}

const FORECAST_RANGE_POSITION_TEXT: Record<ForecastRangePosition, string> = {
  below_range: "sous la fourchette estimée",
  lower_half: "entre le bas de la fourchette et le prix médian estimé",
  at_median: "au niveau du prix médian estimé",
  upper_half: "entre le prix médian estimé et le haut de la fourchette",
  above_range: "au-dessus de la fourchette estimée",
};

function ceilingPositionSentence(quantiles: OutcomeGraphQuantiles, ceilingCents: number): string {
  const position = ceilingPositionInForecastRange(quantiles, ceilingCents);
  const range = `fourchette ${formatPrice(euros(quantiles.p10Cents))} – ${formatPrice(euros(quantiles.p90Cents))}`;
  // Au niveau du prix médian, la phrase le nomme déjà : la parenthèse ne le répète pas.
  const details =
    position === "at_median"
      ? range
      : `${range}, prix médian ${formatPrice(euros(quantiles.p50Cents))}`;
  return `Votre plafond de ${formatPrice(euros(ceilingCents))} se situe ${FORECAST_RANGE_POSITION_TEXT[position]} (${details}).`;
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
      <span className="block font-sans text-[15px] font-normal leading-tight tracking-normal text-ink-soft">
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
