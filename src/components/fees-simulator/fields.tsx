"use client";

import { useId, type ReactNode } from "react";
import { useNumericDraft } from "@/hooks/use-numeric-draft";
import { formatPriceWithCents, formatShareAsPercent } from "@/lib/format/numbers";
import { parseNumericInput } from "@/lib/parse-numeric-input";
import { DMTO_TABLE_DATE, type AcquisitionCostResult } from "@/lib/profitability";
import { formatScaleDate } from "./scale-date";

export const FIELD_CLASSES =
  "min-h-11 w-full min-w-0 rounded-lg border border-field-border bg-white px-3 text-base tabular-nums focus-visible:border-gold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft";

/** Un champ vide vaut 0 dans le calcul, mais reste vide à l'écran. */
export function toAmount(raw: string): number {
  return Math.max(0, parseNumericInput(raw, "amount") ?? 0);
}

export function Field({
  label,
  hint,
  children,
  htmlFor,
  hintId,
  error,
}: {
  label: string;
  hint?: string;
  error?: ReactNode;
  children: ReactNode;
  htmlFor: string;
  hintId?: string;
}) {
  return (
    <div className="grid min-w-0 content-start gap-1">
      <label htmlFor={htmlFor} className="text-sm font-semibold">
        {label}
      </label>
      {children}
      {error}
      {hint ? (
        <p id={hintId} className="text-xs leading-relaxed text-ink-soft">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function AmountField({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const { input, error } = useNumericDraft({
    kind: "amount",
    value,
    hintId: hint ? hintId : undefined,
    onChange,
  });
  return (
    <Field label={label} hint={hint} htmlFor={id} hintId={hintId} error={error}>
      <div className="flex min-w-0 items-center gap-2">
        <input {...input} id={id} className={FIELD_CLASSES} />
        <span aria-hidden className="shrink-0 text-sm text-ink-soft">
          €
        </span>
      </div>
    </Field>
  );
}

function Line({ label, detail, value }: { label: string; detail?: string; value: number }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2">
      <dt className="min-w-0 break-words">
        {label}
        {detail ? <span className="block text-xs text-ink-soft">{detail}</span> : null}
      </dt>
      <dd className="shrink-0 font-semibold tabular-nums">{formatPriceWithCents(value)}</dd>
    </div>
  );
}

/** Détail des frais, identique dans tous les modes : il vient toujours du moteur de frais. */
export function CostLines({ costs }: { costs: AcquisitionCostResult }) {
  return (
    <dl className="divide-y divide-line text-sm">
      <Line label="Prix d’adjudication" value={costs.price} />
      <Line
        label="Émoluments proportionnels de vente, TTC (avocat poursuivant : 3/4 ; avocat de l’adjudicataire : 1/4)"
        detail={`HT : ${formatPriceWithCents(costs.emolumentsHT)}`}
        value={costs.emolumentsTTC}
      />
      <Line
        label="Droits de mutation"
        detail={`Taux de ${formatShareAsPercent(costs.registrationRate, 2)} (tableau au ${formatScaleDate(DMTO_TABLE_DATE)})`}
        value={costs.registrationDuties}
      />
      <Line label="Contribution de sécurité immobilière" value={costs.csi} />
      <Line label="Frais préalables de la procédure" value={costs.fpt} />
      <Line label="Honoraires de l’avocat enchérisseur" value={costs.lawyerFees} />
      <Line label="Travaux" value={costs.works} />
    </dl>
  );
}
