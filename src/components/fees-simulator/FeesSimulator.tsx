"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { trackProductEvent } from "@/lib/product-events";
import { computeAcquisitionCosts } from "@/lib/profitability";
import type { SurenchereReminder } from "@/lib/surenchere-reminder";
import { BudgetMode, DEFAULT_SIMULATOR_BUDGET } from "./BudgetMode";
import { formatPercent, formatPrice } from "@/lib/format/numbers";
import { AmountField, CostLines, CostPoints, toAmount } from "./fields";
import { DEFAULT_HYPOTHESES, HypothesesFields, type Hypotheses } from "./hypotheses";
import { ModeSelector, type SimulatorMode } from "./ModeSelector";
import { ResultNote, SimulatorForm, SimulatorResult } from "./panels";
import { DEFAULT_SURENCHERE_PRICE, SurenchereMode } from "./SurenchereMode";

export const DEFAULT_SIMULATOR_PRICE = 100_000;

export function FeesSimulator({
  header,
  surenchereReminder = null,
}: {
  /** Titre de la page, au-dessus du choix du calcul. */
  header?: ReactNode;
  /** Rappel du délai de surenchère, lu dans l'article par la page (serveur). */
  surenchereReminder?: SurenchereReminder | null;
}) {
  const [mode, setMode] = useState<SimulatorMode>("cost");
  const [price, setPrice] = useState(String(DEFAULT_SIMULATOR_PRICE));
  const [budget, setBudget] = useState(String(DEFAULT_SIMULATOR_BUDGET));
  const [surenchereBase, setSurenchereBase] = useState(String(DEFAULT_SURENCHERE_PRICE));
  // Les hypothèses de frais sont communes au calcul direct et au calcul inverse.
  const [hypotheses, setHypotheses] = useState<Hypotheses>(DEFAULT_HYPOTHESES);

  // Mesure anonyme : une seule fois par visite de la page, au premier changement d'un champ.
  const usageTracked = useRef(false);
  const edited =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      if (!usageTracked.current) {
        usageTracked.current = true;
        trackProductEvent("fees_simulator_used");
      }
      set(value);
    };
  const changeHypothesis = edited(({ key, value }: { key: keyof Hypotheses; value: string }) =>
    setHypotheses((current) => ({ ...current, [key]: value })),
  );
  const onHypothesisChange = (key: keyof Hypotheses, value: string) =>
    changeHypothesis({ key, value });

  return (
    <div className="lg:grid lg:grid-cols-2 lg:grid-rows-[auto_1fr]" data-under-header>
      <div className="min-w-0 px-(--page-gutter) pt-28 lg:pt-32 lg:pr-[5vw]">
        {header}
        <ModeSelector mode={mode} onChange={setMode} />
      </div>
      {mode === "cost" ? (
        <CostMode
          price={price}
          onPriceChange={edited(setPrice)}
          hypotheses={hypotheses}
          onHypothesisChange={onHypothesisChange}
        />
      ) : null}
      {mode === "budget" ? (
        <BudgetMode
          budget={budget}
          onBudgetChange={edited(setBudget)}
          hypotheses={hypotheses}
          onHypothesisChange={onHypothesisChange}
        />
      ) : null}
      {mode === "surenchere" ? (
        <SurenchereMode
          price={surenchereBase}
          onPriceChange={edited(setSurenchereBase)}
          reminder={surenchereReminder}
        />
      ) : null}
    </div>
  );
}

/** Calcul direct : du prix d'adjudication au coût total. */
function CostMode({
  price,
  onPriceChange,
  hypotheses,
  onHypothesisChange,
}: {
  price: string;
  onPriceChange: (value: string) => void;
  hypotheses: Hypotheses;
  onHypothesisChange: (key: keyof Hypotheses, value: string) => void;
}) {
  const costs = useMemo(
    () =>
      computeAcquisitionCosts({
        price: toAmount(price),
        fpt: toAmount(hypotheses.fpt),
        lawyerFees: toAmount(hypotheses.lawyerFees),
        works: toAmount(hypotheses.works),
        department: hypotheses.department || null,
      }),
    [price, hypotheses],
  );
  const feesPct = formatPercent(costs.acquisitionFeesPct, 1);

  return (
    <>
      <SimulatorForm
        id="simulateur-hypotheses"
        title="Vos hypothèses"
        label="Hypothèses du simulateur de frais"
      >
        <HypothesesFields
          values={hypotheses}
          onChange={onHypothesisChange}
          lead={
            <AmountField
              label="Prix d’adjudication"
              hint="Le prix auquel le bien est adjugé, hors frais."
              value={price}
              onChange={onPriceChange}
              slider
            />
          }
        />
      </SimulatorForm>

      {/* Sous le point de rupture « lg », le total reste visible pendant la saisie des hypothèses
          (au-dessus du bandeau des cookies quand il est ouvert), jusqu'au résultat. */}
      <div
        data-testid="simulateur-total-collant"
        aria-hidden="true"
        className="on-dark sticky bottom-[calc(var(--cookie-banner-height,0px)+var(--site-tab-bar-height,0px))] z-20 bg-brand-navy-soft px-(--page-gutter) py-3 lg:hidden"
      >
        <span className="font-semibold">Coût total</span>{" "}
        <span className="font-semibold tabular-nums">{formatPrice(costs.totalCost)}</span>
        {costs.price > 0 ? <span className="text-ink-soft"> · dont {feesPct} de frais</span> : null}
      </div>

      <SimulatorResult
        id="simulateur-resultat"
        label="Coût total"
        result={formatPrice(costs.totalCost)}
      >
        {costs.price > 0 ? (
          <ResultNote>
            dont {formatPrice(costs.acquisitionFeesTotal)} de frais d’acquisition, soit {feesPct} du
            prix d’adjudication.
          </ResultNote>
        ) : (
          <ResultNote>Saisissez un prix d’adjudication pour chiffrer les frais.</ResultNote>
        )}
        <CostPoints costs={costs} />
        <h2 id="simulateur-resultat" className="title-row mt-10">
          Détail du coût
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-ink-soft">
          Le total est arrondi à l’euro&nbsp;; le détail ci-dessous est au centime.
        </p>
        <CostLines costs={costs} />
        <p className="border-t border-rule pt-4 text-sm leading-relaxed text-ink-soft">
          Hors travaux saisis ci-dessus, le financement et le portage (intérêts, taxe foncière,
          charges tant que le bien ne rapporte rien) ne sont pas inclus.
        </p>
      </SimulatorResult>
    </>
  );
}
