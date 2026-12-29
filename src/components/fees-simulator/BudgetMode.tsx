"use client";

import { useMemo, useState } from "react";
import { maxPriceForBudget } from "@/lib/bid-budget";
import { consignationAmount } from "@/lib/bid-ceiling-engine";
import { TRIBUNAL_CONSIGNATION_RULE } from "@/lib/tribunal-consignation";
import { formatPrice, formatPriceWithCents, formatShareAsPercent } from "@/lib/format/numbers";
import { AmountField, CostLines, CostPoints, toAmount } from "./fields";
import { HypothesesFields, type Hypotheses } from "./hypotheses";
import { PriceASaleLink, ResultNote, ResultRule, SimulatorForm, SimulatorResult } from "./panels";
import { SimulatorDisclaimer } from "./SimulatorDisclaimer";

export const DEFAULT_SIMULATOR_BUDGET = 150_000;

/**
 * Mode inverse : à partir d'un budget total (prix, frais et travaux compris), le prix
 * d'adjudication maximal. Le calcul est `maxPriceForBudget`, qui rappelle le moteur de frais du
 * simulateur direct : mêmes barèmes, mêmes hypothèses.
 */
export function BudgetMode({
  hypotheses,
  onHypothesisChange,
  budget,
  onBudgetChange,
}: {
  hypotheses: Hypotheses;
  onHypothesisChange: (key: keyof Hypotheses, value: string) => void;
  budget: string;
  onBudgetChange: (value: string) => void;
}) {
  const [startingPrice, setStartingPrice] = useState("");

  const inversion = useMemo(
    () =>
      maxPriceForBudget(toAmount(budget), {
        fpt: toAmount(hypotheses.fpt),
        lawyerFees: toAmount(hypotheses.lawyerFees),
        works: toAmount(hypotheses.works),
        department: hypotheses.department || null,
      }),
    [budget, hypotheses],
  );
  const startingPriceValue = toAmount(startingPrice);
  const consignation =
    startingPriceValue > 0
      ? consignationAmount({ consignation: null, startingPrice: startingPriceValue })
      : null;

  return (
    <>
      <SimulatorForm
        id="simulateur-budget-hypotheses"
        title="Votre budget"
        label="Budget et hypothèses du simulateur de frais"
      >
        <HypothesesFields
          values={hypotheses}
          onChange={onHypothesisChange}
          lead={
            <AmountField
              label="Budget total"
              hint="Tout compris : prix d’adjudication, frais d’acquisition et travaux. Le simulateur cherche le prix maximal qui tient dans cette somme."
              value={budget}
              onChange={onBudgetChange}
              slider
            />
          }
        />
        <AmountField
          label="Mise à prix (facultatif)"
          hint="Pour chiffrer la garantie à remettre à votre avocat avant l’audience."
          value={startingPrice}
          onChange={setStartingPrice}
        />
      </SimulatorForm>

      <SimulatorResult
        id="simulateur-budget-resultat"
        before={
          <h2 id="simulateur-budget-resultat" className="mb-6 font-sans font-semibold">
            Jusqu’où enchérir
          </h2>
        }
        label="Prix d’adjudication maximal"
        isAmount={inversion.status === "ok"}
        result={
          inversion.status === "ok"
            ? formatPrice(inversion.maxPrice)
            : inversion.status === "too_low"
              ? "Budget insuffisant"
              : "Saisissez un budget"
        }
      >
        {inversion.status === "ok" ? (
          <ResultNote>
            Prix arrondi à l’euro inférieur. Avec les frais et les travaux, le coût total est de{" "}
            {formatPriceWithCents(inversion.costs.totalCost)} pour un budget de{" "}
            {formatPriceWithCents(inversion.budget)} : il reste{" "}
            {formatPriceWithCents(inversion.remaining)}.
          </ResultNote>
        ) : null}
        {inversion.status === "too_low" ? (
          <ResultNote>
            Avant même d’enchérir, les frais préalables, les honoraires, les travaux et les droits
            qui s’y rattachent coûtent déjà {formatPriceWithCents(inversion.minimumBudget)} : ce
            budget ne laisse rien pour le prix.
          </ResultNote>
        ) : null}
        {inversion.status === "invalid" ? (
          <ResultNote>
            Saisissez votre budget total pour connaître le prix d’adjudication maximal.
          </ResultNote>
        ) : null}

        {inversion.status === "ok" ? (
          <>
            <CostPoints costs={inversion.costs} />
            <h3 className="title-row mt-10">Détail des frais à ce prix</h3>
            <CostLines costs={inversion.costs} />
            <p className="border-t border-rule pt-4 font-semibold">
              Coût total : {formatPriceWithCents(inversion.costs.totalCost)}
            </p>
          </>
        ) : null}

        <ResultRule title="Garantie à prévoir avant l’audience">
          <p>
            Pour pouvoir enchérir, vous remettez à votre avocat {consignationRule()} par chèque de
            banque ou caution bancaire. Elle est restituée si vous n’êtes pas adjudicataire.
            {consignation != null ? (
              <>
                {" "}
                Pour une mise à prix de {formatPrice(startingPriceValue)} :{" "}
                <strong>{formatPrice(consignation)}</strong>.
              </>
            ) : (
              <> Saisissez la mise à prix pour la chiffrer.</>
            )}
          </p>
          <p className="mt-2 text-sm leading-relaxed text-ink-soft">
            C’est une avance de trésorerie : le calendrier de l’enchère plafond la retranche du
            solde du prix à payer ensuite, elle ne s’ajoute donc pas au budget total ci-dessus.
          </p>
        </ResultRule>

        <p className="mt-6 text-sm leading-relaxed text-ink-soft">
          Hors travaux saisis ci-contre, le financement et le portage (intérêts, taxe foncière,
          charges tant que le bien ne rapporte rien) ne sont pas décomptés de ce budget :
          prévoyez-les en plus si votre budget doit aussi les couvrir.
        </p>
        <SimulatorDisclaimer />
        <PriceASaleLink />
      </SimulatorResult>
    </>
  );
}

function consignationRule(): string {
  const { rate, minimum } = TRIBUNAL_CONSIGNATION_RULE;
  return `${formatShareAsPercent(rate)} de la mise à prix, ${formatPrice(minimum)} au minimum,`;
}
