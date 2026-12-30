"use client";

import { useId, type ReactNode } from "react";
import { useNumericDraft } from "@/hooks/use-numeric-draft";
import { PointStrip } from "@/components/PointStrip";
import styles from "@/components/ui/ScreenSlider.module.css";
import { formatPrice, formatPriceWithCents, formatShareAsPercent } from "@/lib/format/numbers";
import { keepPunctuation } from "@/lib/format/typography";
import { parseNumericInput } from "@/lib/parse-numeric-input";
import { pointLegend, pointValueFor, type PointGrid } from "@/lib/point-grid";
import { DMTO_TABLE_DATE, type AcquisitionCostResult } from "@/lib/profitability";
import { cn } from "@/lib/utils";
import { formatScaleDate } from "./scale-date";

/** Un champ vide vaut 0 dans le calcul, mais reste vide à l'écran. */
export function toAmount(raw: string): number {
  return Math.max(0, parseNumericInput(raw, "amount") ?? 0);
}

/** Une ligne du formulaire : le nom à gauche, la valeur à droite, l'aide dessous. */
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
    <div className="grid min-w-0 gap-x-5 gap-y-1.5 border-b border-rule pt-5 pb-4.5 *:col-span-full sm:grid-cols-[minmax(0,1fr)_16.5rem] sm:items-end">
      <label htmlFor={htmlFor} className="font-semibold sm:col-span-1!">
        {label}
      </label>
      {children}
      {error}
      {hint ? (
        <p id={hintId} className="text-sm leading-relaxed text-ink-soft">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** Hors de la frappe, le montant s'écrit avec ses espaces ; ses centimes restent. */
const GROUPED = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });

/** Bornes du curseur : la plage courante, pas la limite de ce que le champ accepte. */
const SLIDER = { min: 10_000, max: 300_000, step: 1_000 };

export function AmountField({
  label,
  hint,
  value,
  onChange,
  slider = false,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  /** Le montant principal du calcul se règle aussi au curseur. */
  slider?: boolean;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const amount = parseNumericInput(value, "amount");
  const { input, error, clear } = useNumericDraft({
    kind: "amount",
    value,
    shown: amount == null ? value : GROUPED.format(amount),
    hintId: hint ? hintId : undefined,
    onChange,
  });
  return (
    <Field label={label} hint={hint} htmlFor={id} hintId={hintId} error={error}>
      <div className="figure flex min-w-0 items-baseline gap-2 border-b-2 border-brand-navy text-[2.375rem] leading-[1.1] has-aria-invalid:border-danger sm:col-span-1!">
        <input
          {...input}
          id={id}
          className="min-h-11 w-full min-w-0 bg-transparent text-[2.375rem]! focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft sm:text-right"
        />
        <span aria-hidden>€</span>
      </div>
      {slider ? (
        <input
          type="range"
          {...SLIDER}
          aria-label={`${label}, curseur`}
          aria-valuetext={formatPrice(toAmount(value))}
          value={Math.min(SLIDER.max, toAmount(value))}
          onChange={(event) => {
            clear();
            onChange(event.target.value);
          }}
          className={styles.slider}
        />
      ) : null}
    </Field>
  );
}

const OTHER_FEES = "text-(--gold)";
const DUTIES = "text-(--gilt)";

/** Colonnes de dix points : vingt-neuf au plus, la largeur de la moitié droite de l'écran. */
const POINT_GRID: PointGrid = { rows: 10, size: 14, gap: 6 };
const MAX_POINTS = 290;

/** Un montant découpé en points, dans les couleurs de ses lignes. */
export function AmountPoints({
  parts,
}: {
  parts: readonly { amount: number; className?: string; hollow?: boolean }[];
}) {
  const total = parts.reduce((sum, { amount }) => sum + amount, 0);
  if (total <= 0) return null;
  const pointValue = pointValueFor(total, MAX_POINTS);
  return (
    <div className="mt-9">
      <PointStrip
        grid={POINT_GRID}
        className="h-auto max-w-full"
        segments={parts.map(({ amount, ...look }) => ({ points: amount / pointValue, ...look }))}
      />
      <p className="mt-3 text-sm text-ink-soft">{pointLegend(pointValue)}.</p>
    </div>
  );
}

/** Le coût total en points : le prix, les droits, les autres frais, puis les travaux en contour. */
export function CostPoints({ costs }: { costs: AcquisitionCostResult }) {
  return (
    <AmountPoints
      parts={[
        { amount: costs.price },
        { amount: costs.registrationDuties, className: DUTIES },
        {
          amount: costs.acquisitionFeesTotal - costs.registrationDuties,
          className: OTHER_FEES,
        },
        { amount: costs.works, hollow: true },
      ]}
    />
  );
}

function Line({
  label,
  detail,
  value,
  point,
}: {
  label: string;
  detail?: string;
  value: number;
  /** Couleur des points de cette ligne dans `CostPoints`. */
  point: string;
}) {
  return (
    <div className="flex gap-x-3.5 border-t border-rule py-3">
      <span aria-hidden className={cn("mt-[0.45em] size-2.5 shrink-0", point)} />
      <dt className="min-w-0 flex-1 break-words">
        {keepPunctuation(label)}
        {detail ? <span className="mt-0.5 block text-sm text-ink-soft">{detail}</span> : null}
      </dt>
      <dd className="shrink-0 font-semibold tabular-nums">{formatPriceWithCents(value)}</dd>
    </div>
  );
}

/** Détail des frais, identique dans tous les modes : il vient toujours du moteur de frais. */
export function CostLines({ costs }: { costs: AcquisitionCostResult }) {
  const other = cn("bg-current", OTHER_FEES);
  return (
    <dl className="mt-4">
      <Line label="Prix d’adjudication" value={costs.price} point="bg-current" />
      <Line
        label="Émoluments proportionnels de vente, TTC (avocat poursuivant : 3/4 ; avocat de l’adjudicataire : 1/4)"
        detail={`HT : ${formatPriceWithCents(costs.emolumentsHT)}`}
        value={costs.emolumentsTTC}
        point={other}
      />
      <Line
        label="Droits de mutation"
        detail={`Taux de ${formatShareAsPercent(costs.registrationRate, 2)} (tableau au ${formatScaleDate(DMTO_TABLE_DATE)})`}
        value={costs.registrationDuties}
        point={cn("bg-current", DUTIES)}
      />
      <Line label="Contribution de sécurité immobilière" value={costs.csi} point={other} />
      <Line label="Frais préalables de la procédure" value={costs.fpt} point={other} />
      <Line label="Honoraires de l’avocat enchérisseur" value={costs.lawyerFees} point={other} />
      <Line label="Travaux" value={costs.works} point="border-[1.5px] border-current" />
    </dl>
  );
}
