"use client";

import { useId, type ReactNode } from "react";
import type { CeilingHypotheses, OccupationCase } from "@/lib/bid-ceiling-engine";
import {
  CEILING_LIMITS,
  MAX_CEILING_AMOUNT_EUR,
  MAX_RENTED_DISCOUNT_PCT,
  consignationAmount,
  marginPctFor,
  targetYieldPct,
} from "@/lib/bid-ceiling-engine";
import { DEFAULT_RENTED_DISCOUNT_PCT, type CeilingUserChoices } from "@/lib/bid-ceiling-defaults";
import { consignationRuleOf, labelsOf } from "@/lib/fee-regime-definitions";
import { formatPercent, formatSurface } from "@/lib/format/numbers";
import {
  formatNumericInput,
  parseNumericInput,
  type NumericKind,
  type NumericLimits,
} from "@/lib/parse-numeric-input";
import { useNumericDraft } from "@/hooks/use-numeric-draft";
import { PARTIAL_RIGHTS_PRICE_WARNING } from "@/lib/partial-rights";
import { LazyRentSourceNotice } from "@/components/LazyRentSourceNotice";

type ChoicesUpdate = (change: (choices: CeilingUserChoices) => CeilingUserChoices) => void;
type NumberChoice = {
  [K in keyof CeilingUserChoices]-?: NonNullable<CeilingUserChoices[K]> extends number ? K : never;
}[keyof CeilingUserChoices];

type NumberRule = NumericLimits & { kind: NumericKind };
const EUROS: NumberRule = { kind: "amount", max: MAX_CEILING_AMOUNT_EUR, unit: "€" };
const rate = (field: keyof typeof CEILING_LIMITS): NumberRule => ({
  kind: "rate",
  ...CEILING_LIMITS[field],
});
const NUMBER_RULES: Record<NumberChoice, NumberRule> = {
  customMarginPct: rate("customMarginPct"),
  manualPricePerM2: EUROS,
  releaseMonths: rate("releaseMonths"),
  releaseCost: EUROS,
  rentedDiscountPct: rate("rentedDiscountPct"),
  fpt: EUROS,
  lawyerFees: EUROS,
  consignation: EUROS,
  negotiationFeeRatePct: rate("negotiationFeeRatePct"),
  advertisingFees: EUROS,
  registrationRatePct: rate("registrationRatePct"),
  monthlyCharges: EUROS,
  annualPropertyTax: EUROS,
  financingRatePct: rate("financingRatePct"),
  monthlyRent: EUROS,
  recoverableCharges: EUROS,
  targetNetYieldPct: rate("targetNetYieldPct"),
  sellingCostsPct: rate("sellingCostsPct"),
};

const OCCUPATION_OPTIONS: Array<{ value: OccupationCase; label: string }> = [
  { value: "libre", label: "Libre" },
  { value: "occupe", label: "Occupé (saisi ou sans bail)" },
  { value: "loue", label: "Loué (bail en cours)" },
  { value: "squat", label: "Occupé sans droit ni titre" },
  { value: "inconnu", label: "Non confirmé" },
];

export function CeilingHypothesesPanel({
  id,
  hypotheses: h,
  choices,
  partialRights = false,
  onChoicesChange,
}: {
  /** Identifiant du panneau, pour `aria-controls` du bouton qui l'ouvre. */
  id?: string;
  hypotheses: CeilingHypotheses;
  choices: CeilingUserChoices;
  /** L'annonce mentionne un droit partiel : dit sous le prix au m². */
  partialRights?: boolean;
  onChoicesChange: ChoicesUpdate;
}) {
  const choice = (field: NumberChoice) => ({
    choice: choices[field] ?? null,
    rule: NUMBER_RULES[field],
    onChange: (value: number | null) =>
      onChoicesChange((current) => ({ ...current, [field]: value })),
  });
  const surface = h.surface ?? 0;
  const pricePerM2 = h.value.amount && surface ? Math.round(h.value.amount / surface) : null;
  // 0 n'est pas un prix : il revient à l'estimation, comme un champ vide.
  const manualPricePerM2 = (choices.manualPricePerM2 ?? 0) > 0 ? choices.manualPricePerM2! : null;
  const release =
    h.occupation.case === "occupe" ||
    h.occupation.case === "squat" ||
    h.occupation.case === "inconnu";
  const labels = labelsOf(h).planner;
  const notarial = h.regime?.kind === "notarial";
  const byOffers = labelsOf(h).byOffers;
  const registrationHint = notarial
    ? `Selon le département du bien. Les émoluments du notaire suivent le barème réglementé (${h.regime?.emolumentScale.reference}, relevé le ${h.regime?.emolumentScale.date} : à confirmer sur Légifrance).`
    : "Selon le département du bien. Les émoluments de l’avocat poursuivant suivent le barème réglementé.";

  return (
    <div id={id} className="mt-4 grid gap-5 rounded-lg border border-line bg-muted/30 p-4 sm:p-5">
      <Group title="Valeur et marge">
        <NumberField
          label="Prix au m² du bien"
          suffix="€/m²"
          value={manualPricePerM2 ?? pricePerM2}
          zeroMeansEmpty
          hint={[
            manualPricePerM2 != null
              ? "Votre prix remplace l’estimation Immojudis."
              : h.value.source === "absente"
                ? "Aucune estimation exploitable : saisissez un prix de marché."
                : "Estimation Immojudis. Modifiez-la si vous connaissez mieux le secteur.",
            // La surface multiplie ce prix : dire d'où elle vient quand ce n'est pas l'annonce.
            h.surfaceEnteredByUser
              ? `Appliqué à ${formatSurface(surface)}, surface saisie par vous dans « Mon dossier ».`
              : null,
            partialRights ? PARTIAL_RIGHTS_PRICE_WARNING : null,
          ]
            .filter(Boolean)
            .join(" ")}
          {...choice("manualPricePerM2")}
        />
        <NumberField
          label={h.project === "revendre" ? "Marge de revente visée" : "Marge de sécurité"}
          suffix="%"
          value={marginPctFor(h)}
          hint="Remplace celle du profil choisi."
          {...choice("customMarginPct")}
        />
      </Group>

      <Group title="Occupation">
        <label className="grid content-start gap-1 text-sm">
          <span className="font-medium text-foreground">Situation du bien</span>
          <select
            value={h.occupation.case}
            onChange={(event) =>
              onChoicesChange((current) => ({
                ...current,
                occupation: event.target.value as OccupationCase,
              }))
            }
            className="min-h-11 rounded-lg border border-brand-navy/55 bg-white px-3"
          >
            {OCCUPATION_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {/* « saisi » est un mot de la saisie immobilière : chez le notaire, un bien sans bail. */}
                {notarial && option.value === "occupe" ? "Occupé (sans bail)" : option.label}
              </option>
            ))}
          </select>
        </label>
        {release ? (
          <>
            <NumberField
              label="Délai pour libérer le bien"
              suffix="mois"
              value={h.occupation.releaseMonths}
              hint={
                notarial
                  ? "Hors vente judiciaire, il n’y a pas de titre d’expulsion automatique : délai et coût à confirmer."
                  : "Commandement, délais du juge, trêve hivernale : 6 à 18 mois en pratique."
              }
              {...choice("releaseMonths")}
            />
            <NumberField
              label="Coût de la libération"
              suffix="€"
              value={h.occupation.releaseCost}
              hint="Commissaire de justice, serrurier, garde-meubles."
              {...choice("releaseCost")}
            />
          </>
        ) : null}
        {h.occupation.case === "loue" && h.project !== "louer" ? (
          <NumberField
            label="Réduction pour bien loué"
            suffix="%"
            value={h.occupation.rentedDiscountPct}
            hint={`Entre 0 et ${MAX_RENTED_DISCOUNT_PCT} %. La valeur de départ, ${DEFAULT_RENTED_DISCOUNT_PCT} %, est une hypothèse d’Immojudis, pas une mesure : l’écart réel dépend du bail et du loyer.`}
            {...choice("rentedDiscountPct")}
          />
        ) : null}
      </Group>

      <Group title="Frais de la vente">
        {labels.preliminaryLabel ? (
          <NumberField
            label={labels.preliminaryLabel}
            suffix="€"
            value={h.fees.fpt}
            hint={
              h.feesSource.fpt === "document"
                ? "Montant lu dans l’annonce."
                : h.feesSource.fpt === "saisie"
                  ? "Montant que vous avez saisi."
                  : "Valeur prudente par défaut : frais préalables à lire dans le cahier des conditions de vente. Saisissez le montant lu dans le cahier : il remplace la valeur par défaut et le poste n’est plus signalé comme estimé."
            }
            {...choice("fpt")}
          />
        ) : null}
        {labels.lawyerLabel ? (
          <NumberField
            label={labels.lawyerLabel}
            suffix="€"
            value={h.fees.lawyerFees}
            {...choice("lawyerFees")}
          />
        ) : null}
        {notarial && h.regime?.consignation ? (
          <NumberField
            label="Garantie à déposer"
            suffix="€"
            value={consignationAmount(h, consignationRuleOf(h))}
            hint={
              h.feesSource.consignation === "document"
                ? h.consignationRatePct
                  ? `${formatPercent(h.consignationRatePct, 1)} de la mise à prix, taux indiqué dans l’annonce.`
                  : "Montant lu dans l’annonce."
                : h.feesSource.consignation === "saisie"
                  ? "Montant que vous avez saisi."
                  : "Valeur par défaut (20 % de la mise à prix) : montant à lire dans les conditions de la vente. Saisissez le montant lu : il remplace la valeur par défaut et le poste n’est plus signalé comme estimé."
            }
            {...choice("consignation")}
          />
        ) : null}
        {byOffers ? (
          <>
            <NumberField
              label={labels.negotiationLabel ?? "Honoraires de négociation"}
              suffix="% du prix"
              value={Math.round((h.fees.negotiationFeeRate ?? 0) * 1000) / 10}
              hint={
                h.feesSource.negotiation === "document"
                  ? (h.fees.negotiationFeeRate ?? 0) > 0
                    ? "Taux lu dans l’annonce, à la charge de l’acquéreur."
                    : "À la charge du vendeur d’après l’annonce : rien n’est compté."
                  : h.feesSource.negotiation === "saisie"
                    ? "Taux que vous avez saisi."
                    : (h.fees.negotiationFeeRate ?? 0) > 0
                      ? "Taux lu dans l’annonce, mais le redevable n’est pas indiqué : par prudence, l’acquéreur est supposé payer. À confirmer dans les conditions de la vente. Saisissez le taux lu : il remplace cette valeur et le poste n’est plus signalé comme estimé."
                      : "Taux non indiqué dans l’annonce : aucun honoraire n’est compté. À confirmer dans les conditions de la vente. Saisissez le taux lu : il remplace cette valeur et le poste n’est plus signalé comme estimé."
              }
              {...choice("negotiationFeeRatePct")}
            />
            <NumberField
              label={labels.advertisingLabel ?? "Frais de publicité"}
              suffix="€"
              value={h.fees.advertisingFees ?? 0}
              hint={
                h.feesSource.advertising === "document"
                  ? "Montant lu dans l’annonce."
                  : h.feesSource.advertising === "saisie"
                    ? "Montant que vous avez saisi."
                    : "Non indiqués dans l’annonce : 0 € est compté. À confirmer dans les conditions de la vente."
              }
              {...choice("advertisingFees")}
            />
          </>
        ) : null}
        <NumberField
          label="Droits d’enregistrement"
          suffix="%"
          value={Math.round((h.fees.registrationRate ?? 0) * 10_000) / 100}
          hint={registrationHint}
          {...choice("registrationRatePct")}
        />
      </Group>

      <Group title="Portage">
        <NumberField
          label="Charges de copropriété"
          suffix="€/mois"
          value={h.carrying.monthlyCharges}
          {...choice("monthlyCharges")}
        />
        <NumberField
          label="Taxe foncière"
          suffix="€/an"
          value={
            h.carrying.annualPropertyTaxSource === "absente" ? null : h.carrying.annualPropertyTax
          }
          hint={
            h.carrying.annualPropertyTaxSource === "absente"
              ? "À renseigner. Immojudis ne l’estime pas : tant que vous ne la saisissez pas, elle n’est pas comptée dans le plafond."
              : undefined
          }
          {...choice("annualPropertyTax")}
        />
        <NumberField
          label="Coût de l’argent"
          suffix="%/an"
          value={h.carrying.financingRatePct}
          hint="Taux de votre crédit, ou rendement que vous renoncez à percevoir sur votre apport."
          {...choice("financingRatePct")}
        />
      </Group>

      {h.project === "louer" ? (
        <Group title="Location">
          <NumberField
            label={rentFieldLabel(h)}
            suffix="€"
            value={h.rent.monthly}
            zeroMeansEmpty
            hint={rentFieldHint(h)}
            {...choice("monthlyRent")}
          />
          <NumberField
            label="Charges récupérables comprises dans le loyer"
            suffix="€/mois"
            value={h.rent.recoverableCharges ?? null}
            zeroMeansEmpty
            hint={
              h.rent.reference?.source.startsWith("anil_")
                ? "Vide : le loyer d’annonce ANIL est compté charges comprises. Saisissez-les pour les retirer du loyer."
                : undefined
            }
            {...choice("recoverableCharges")}
          />
          <NumberField
            label={`Rendement ${h.rent.chargesIncluded ? "brut visé, charges comprises" : "net visé"}`}
            suffix="%"
            value={targetYieldPct(h)}
            {...choice("targetNetYieldPct")}
          />
        </Group>
      ) : null}

      {h.project === "revendre" ? (
        <Group title="Revente">
          <NumberField
            label="Frais de revente"
            suffix="%"
            value={h.resale.sellingCostsPct}
            hint="Agence et diagnostics. La fiscalité de la plus-value n’est pas déduite."
            {...choice("sellingCostsPct")}
          />
        </Group>
      ) : null}
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      <legend className="mb-2 text-xs font-semibold text-gold-text">{title}</legend>
      {children}
    </fieldset>
  );
}

/**
 * Champ numérique à saisie locale : ce que l'utilisateur tape reste affiché tel quel (un champ vidé
 * reste vide, la valeur retenue apparaît en grisé) et n'est remplacé par la valeur retenue qu'à la
 * sortie du champ. Un champ vide, ou à 0 quand `zeroMeansEmpty`, revient à la valeur par défaut.
 */
function NumberField({
  label,
  suffix,
  value,
  choice,
  rule: { kind, ...limits },
  hint,
  zeroMeansEmpty = false,
  onChange,
}: {
  label: string;
  suffix: string;
  /** Valeur retenue par le calcul : celle saisie, sinon celle par défaut. */
  value: number | null;
  /** Valeur saisie, `null` sans saisie : gardée quand une nouvelle saisie est refusée. */
  choice: number | null;
  rule: NumberRule;
  hint?: ReactNode;
  zeroMeansEmpty?: boolean;
  onChange: (value: number | null) => void;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const { input, error } = useNumericDraft({
    kind,
    limits,
    value: formatNumericInput(choice),
    shown: formatNumericInput(value),
    hintId: hint ? hintId : undefined,
    onChange: (raw) => {
      const number = parseNumericInput(raw, kind);
      onChange(zeroMeansEmpty && number === 0 ? null : number);
    },
  });
  return (
    <div className="grid content-start gap-1 text-sm">
      <label htmlFor={id} className="font-medium text-foreground">
        {label}
        {/* L'unité fait partie du nom du champ : « Marge de sécurité (%) ». */}
        <span className="sr-only"> ({suffix})</span>
      </label>
      <div
        className={`flex items-center gap-2 rounded-lg border bg-white px-3 focus-within:border-gold-soft focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-gold-soft ${
          error ? "border-danger" : "border-brand-navy/55"
        }`}
      >
        <input
          {...input}
          id={id}
          placeholder={formatNumericInput(value) || undefined}
          className="min-h-11 w-full bg-transparent tabular-nums outline-none"
        />
        <span aria-hidden className="shrink-0 text-xs text-ink-soft">
          {suffix}
        </span>
      </div>
      {error}
      {hint ? (
        <div id={hintId} className="text-xs leading-relaxed text-ink-soft">
          {hint}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Le loyer prérempli de la carte de l'ANIL est un loyer d'annonce CHARGES COMPRISES : tant que
 * l'utilisateur ne saisit pas les charges récupérables, rien ne les en retire (le moteur ne déduit que
 * les charges non récupérables, en pourcentage du loyer). Le champ ne s'appelle « hors charges » que
 * pour un loyer saisi ou absent.
 */
function rentFieldLabel(h: CeilingHypotheses): string {
  if (h.rent.source !== "estime") return "Loyer mensuel hors charges";
  return h.rent.reference?.source.startsWith("anil_")
    ? "Loyer d’annonce estimé, charges comprises (le loyer hors charges est plus bas)"
    : "Loyer estimé du département";
}

function rentFieldHint(h: CeilingHypotheses): ReactNode {
  if (h.rent.source === "absent") {
    return "Aucun loyer de référence pour cette commune ni pour ce département : saisissez un loyer, sinon le plafond ne tient pas compte du rendement.";
  }
  if (h.rent.source !== "estime") return undefined;
  const reference = h.rent.reference;
  if (!reference?.source.startsWith("anil_")) {
    return "Ordre de grandeur du département : remplacez-le si vous connaissez le loyer réel.";
  }
  return (
    <div className="grid gap-1">
      <p>
        Estimation du loyer d’annonce de la commune
        {reference.reliability === "reliable" ? "" : " (fiabilité indicative)"}, non constaté et non
        garanti. Remplacez-le par le loyer réel si vous le connaissez.
      </p>
      <LazyRentSourceNotice reference={reference} className="text-xs leading-relaxed" />
    </div>
  );
}
