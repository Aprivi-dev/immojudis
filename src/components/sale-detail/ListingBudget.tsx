"use client";

import { useState } from "react";
import Calculator from "lucide-react/dist/esm/icons/calculator.js";
import ArrowRight from "lucide-react/dist/esm/icons/arrow-right.js";
import { FieldError } from "@/components/ui/field-error";
import { useTypingField } from "@/hooks/use-typing-field";
import { formatPrice } from "@/lib/format";
import { numericInputError, parseNumericInput } from "@/lib/parse-numeric-input";
import { positiveListingNumber } from "@/lib/sale-listing";
import { getSaleProcedure } from "@/lib/sale-procedure";
import type { AuctionSale } from "@/lib/types";
import {
  getAiReviewFieldResult,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "@/lib/ai-review-guard";
import styles from "./SaleListing.module.css";

export function ListingBudget({
  sale,
  aiReviewProjections = null,
  aiReviewStatus = "ready",
}: {
  sale: AuctionSale;
  aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus?: AiReviewRequestStatus;
}) {
  const procedure = getSaleProcedure(sale);
  const priceReview = getAiReviewFieldResult(
    aiReviewProjections,
    "sale.starting_price_eur",
    aiReviewStatus,
  );
  const price = priceReview.blocked ? null : positiveListingNumber(sale.starting_price_eur);
  const tribunal = procedure.venueType === "tribunal";
  const notary = procedure.venueType === "notary";
  const state = procedure.venueType === "state";
  const items = state
    ? [
        ["Prix ou offre envisagée", price == null ? "À renseigner" : formatPrice(price)],
        ["Frais de cession et taxes", "Selon l'annonce officielle"],
        ["Frais propres au dossier", "À vérifier"],
        ["Travaux", "À chiffrer"],
      ]
    : [
        ["Prix de départ", price == null ? "À confirmer" : formatPrice(price)],
        ["Droits et taxes", "À confirmer"],
        [tribunal ? "Frais préalables" : "Frais de vente", "Selon le dossier"],
        [tribunal ? "Avocat" : notary ? "Notaire" : "Intervenants", "À chiffrer"],
        ["Travaux", "À chiffrer"],
      ];
  return (
    <section id="budget" className={styles.section} aria-labelledby="listing-budget-title">
      <h3 id="listing-budget-title" className={styles.heading}>
        Préparer mon budget
      </h3>
      <div className={styles.card}>
        <p className={styles.muted}>
          {state
            ? "À partir du prix publié ou de votre offre envisagée"
            : "Sur la base de la mise à prix"}
        </p>
        <p className={styles.budgetPrice}>
          {price == null ? "Budget à compléter" : `${formatPrice(price)} + frais`}
        </p>
        <p className={styles.muted}>
          Le coût final dépend du prix d’achat et des conditions de cette vente.
        </p>
        <dl className={styles.budgetRows}>
          {items.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <p className={styles.notice}>
          {state
            ? "Le prix publié, lorsqu'il existe, ne couvre pas nécessairement tous les frais. Confirmez-les dans l'annonce officielle."
            : "La mise à prix n’est ni le prix final ni un budget tout compris. Demandez le détail des frais à l’interlocuteur du dossier."}
        </p>
        <a
          href={tribunal ? "/ventes-immobilieres-judiciaires#frais" : "#participation"}
          className={`${styles.textLink} mt-2`}
        >
          {tribunal ? "Comprendre les frais" : "Vérifier les conditions de vente"}
          <ArrowRight className="h-4 w-4" aria-hidden />
        </a>
        <BudgetCalculator key={sale.id} startingPrice={price} />
      </div>
    </section>
  );
}

function BudgetCalculator({ startingPrice }: { startingPrice: number | null }) {
  const [priceInput, setPriceInput] = useState(startingPrice == null ? "" : String(startingPrice));
  const [feesInput, setFeesInput] = useState("");
  const [worksInput, setWorksInput] = useState("");
  const { typing, track } = useTypingField<string>();
  const [purchase, fees, works] = [
    {
      id: "budget-purchase",
      label: "Prix d’achat envisagé (€)",
      value: priceInput,
      setValue: setPriceInput,
      min: 0.01,
    },
    {
      id: "budget-fees",
      label: "Ensemble des frais d’acquisition (€)",
      value: feesInput,
      setValue: setFeesInput,
      min: 0,
    },
    {
      id: "budget-works",
      label: "Travaux et autres dépenses (€)",
      value: worksInput,
      setValue: setWorksInput,
      min: 0,
    },
  ].map(({ min, ...field }) => {
    const error = numericInputError(field.value, "amount", { min, max: 1_000_000_000, unit: "€" });
    return { ...field, error, amount: error ? null : parseNumericInput(field.value) };
  });
  const complete = [purchase, fees, works].every(({ amount }) => amount != null);
  const total =
    purchase.amount == null ? null : purchase.amount + (fees.amount ?? 0) + (works.amount ?? 0);
  return (
    <details className={styles.calculator}>
      <summary className={styles.button}>
        <Calculator className="h-4 w-4" aria-hidden />
        Simuler mon budget
      </summary>
      <p className={`${styles.muted} mt-4`}>
        Renseignez vos propres hypothèses, à partir du dossier et des devis. Aucun taux de frais
        n’est appliqué automatiquement. Saisissez 0 uniquement si le poste est réellement nul.
      </p>
      <div className={styles.fields}>
        {[purchase, fees, works].map(({ id, label, value, setValue, error }) => {
          const shownError = typing === id ? null : error;
          return (
            <div key={id} className={styles.field}>
              <label htmlFor={id}>{label}</label>
              <input
                id={id}
                inputMode="decimal"
                value={value}
                {...track(id)}
                onChange={(event) => setValue(event.target.value)}
                placeholder="À renseigner"
                aria-invalid={shownError ? true : undefined}
                aria-describedby={shownError ? `${id}-error` : undefined}
              />
              <FieldError id={`${id}-error`} message={shownError} />
            </div>
          );
        })}
      </div>
      <div className={styles.total} role="status" aria-live="polite" aria-atomic="true">
        <span className={styles.muted}>
          {complete ? "Total de vos hypothèses" : "Sous-total · budget incomplet"}
        </span>
        <strong>{total == null ? "Prix d’achat à renseigner" : formatPrice(total)}</strong>
        <p className={`${styles.muted} mt-2`}>
          {complete
            ? "Simulation indicative, sans garantie sur le prix final ni sur l’exhaustivité des frais."
            : "Les postes non renseignés ne sont pas inclus. Ce montant n’est pas un coût total."}
        </p>
      </div>
    </details>
  );
}
