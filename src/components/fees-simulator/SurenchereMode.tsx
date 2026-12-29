"use client";

import Link from "next/link";
import { useMemo } from "react";
import { minimumSurenchere } from "@/lib/surenchere";
import type { SurenchereReminder } from "@/lib/surenchere-reminder";
import { formatPriceWithCents } from "@/lib/format/numbers";
import { AmountField, AmountPoints, toAmount } from "./fields";
import { PriceASaleLink, ResultNote, ResultRule, SimulatorForm, SimulatorResult } from "./panels";
import { SimulatorDisclaimer } from "./SimulatorDisclaimer";

export const DEFAULT_SURENCHERE_PRICE = 100_000;

/**
 * Petit calcul de la surenchère du dixième : à partir d'un prix d'adjudication, le prix minimal
 * d'une surenchère (prix + 10 %). Le rappel du délai est celui de l'article de la rubrique
 * ressources, passé tel quel par la page (`getSurenchereReminder`).
 */
export function SurenchereMode({
  price,
  onPriceChange,
  reminder,
}: {
  price: string;
  onPriceChange: (value: string) => void;
  reminder: SurenchereReminder | null;
}) {
  const priceValue = toAmount(price);
  const amounts = useMemo(() => minimumSurenchere(priceValue), [priceValue]);

  return (
    <>
      <SimulatorForm
        id="simulateur-surenchere-saisie"
        title="Le prix d’adjudication"
        label="Prix d’adjudication pour la surenchère"
      >
        <AmountField
          label="Prix d’adjudication"
          hint="Le prix principal de la vente, tel qu’il figure au jugement d’adjudication."
          value={price}
          onChange={onPriceChange}
          slider
        />
      </SimulatorForm>

      <SimulatorResult
        id="simulateur-surenchere-resultat"
        before={
          <h2 id="simulateur-surenchere-resultat" className="mb-6 font-sans font-semibold">
            Surenchère du dixième
          </h2>
        }
        label="Prix minimal d’une surenchère"
        isAmount={amounts != null}
        result={amounts ? formatPriceWithCents(amounts.minimumBid) : "Saisissez un prix"}
      >
        {amounts ? (
          <>
            <ResultNote>
              Le prix principal de {formatPriceWithCents(amounts.principalPrice)} augmenté de 10 %,
              soit un dixième de {formatPriceWithCents(amounts.tenth)}, arrondi au centime
              supérieur.
            </ResultNote>
            <AmountPoints
              parts={[
                { amount: amounts.principalPrice },
                { amount: amounts.tenth, className: "text-(--gilt)" },
              ]}
            />
          </>
        ) : (
          <ResultNote>
            Saisissez un prix d’adjudication pour calculer le montant minimal d’une surenchère.
          </ResultNote>
        )}

        {reminder ? (
          <ResultRule title="Le délai et la règle">
            <p>{reminder.delay}</p>
            {reminder.scope ? (
              <details className="mt-4 border-b border-rule">
                <summary className="ruled-link">Dans quels types de vente ?</summary>
                <p className="pb-5 text-note leading-relaxed text-ink-soft">{reminder.scope}</p>
              </details>
            ) : null}
            <Link href={reminder.articleHref} className="text-action mt-3">
              {reminder.articleTitle}
            </Link>
          </ResultRule>
        ) : null}

        <SimulatorDisclaimer />
        <PriceASaleLink />
      </SimulatorResult>
    </>
  );
}
