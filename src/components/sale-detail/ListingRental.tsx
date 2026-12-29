"use client";

import { useId, useState } from "react";
import { formatPercent, formatPrice } from "@/lib/format";
import {
  calculateReportRentalScenario,
  REPORT_RENTAL_EXPENSE_FIELDS,
  REPORT_RENTAL_EXPENSE_FIELD_LABELS,
} from "@/lib/report-simulation";
import styles from "./SimulatorPanels.module.css";
import { useTypingField } from "@/hooks/use-typing-field";
import { numericInputError, parseNumericInput as parseInput } from "@/lib/parse-numeric-input";

export type ListingRentalDraft = {
  monthlyRent: string;
  vacancyRatePct: string;
  annualNonRecoverableCharges: string;
  annualPropertyTax: string;
  annualLandlordInsurance: string;
};

export const EMPTY_LISTING_RENTAL_DRAFT: ListingRentalDraft = {
  monthlyRent: "",
  vacancyRatePct: "",
  annualNonRecoverableCharges: "",
  annualPropertyTax: "",
  annualLandlordInsurance: "",
};

export type RentalScenarioInputs = {
  acquisitionCost: number;
  monthlyRent: number;
  vacancyRatePct: number;
  annualNonRecoverableCharges: number;
  annualPropertyTax: number;
  annualLandlordInsurance: number;
  monthlyDebtService?: number | null;
};

export type RentalScenarioResult = {
  annualPotentialRent: number;
  annualEffectiveRent: number;
  annualOperatingIncome: number;
  grossYieldPct: number;
  netOperatingYieldPct: number;
  monthlyCashFlow: number | null;
};

export type ListingRentalProps = {
  /** The complete project cost used as the denominator for the yields. */
  acquisitionCost: number | null;
  /** The known monthly principal/interest payment, when a financing scenario exists. */
  monthlyDebtService?: number | null;
  /** Keeps labels and form ids unique when several listings are rendered together. */
  saleId: string;
  /** Values captured by a parent so a tab switch does not lose the scenario. */
  initialDraft?: Partial<ListingRentalDraft> | null;
  onDraftChange?: (draft: ListingRentalDraft) => void;
};

const FIELD_LABELS: Record<keyof ListingRentalDraft, string> = {
  monthlyRent: "Loyer mensuel hors charges",
  vacancyRatePct: "Vacance locative",
  annualNonRecoverableCharges: "Charges non récupérables / an",
  annualPropertyTax: "Taxe foncière / an",
  annualLandlordInsurance: "Assurance propriétaire / an",
};

function positiveNumber(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

function normalizeInitialDraft(
  initialDraft?: Partial<ListingRentalDraft> | null,
): ListingRentalDraft {
  return {
    ...EMPTY_LISTING_RENTAL_DRAFT,
    ...initialDraft,
  };
}

/**
 * Calculates a rental scenario without applying a tax rate or an unverified
 * market rent. The denominator is the user's supplied complete project cost.
 */
export function calculateRentalScenario(inputs: RentalScenarioInputs): RentalScenarioResult | null {
  return calculateReportRentalScenario({
    ...inputs,
    monthlyDebtService: inputs.monthlyDebtService ?? null,
    missingExpenseFields: [],
  });
}

function getFieldError(field: keyof ListingRentalDraft, value: string): string | null {
  const kind = field === "vacancyRatePct" ? "rate" : "amount";
  const parsed = parseInput(value, kind);
  if (field === "monthlyRent" && parsed === 0) return "Le loyer doit être supérieur à 0 €.";
  if (field === "vacancyRatePct" && parsed != null && (parsed < 0 || parsed > 100))
    return "La vacance doit rester entre 0 et 100 %.";
  return numericInputError(value, kind);
}

function displayAmount(value: string): number | null {
  const parsed = parseInput(value);
  return parsed != null && parsed >= 0 ? parsed : null;
}

export function ListingRental({
  acquisitionCost,
  monthlyDebtService = null,
  saleId,
  initialDraft,
  onDraftChange,
}: ListingRentalProps) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const componentId = `listing-rental-${saleId.replace(/[^a-zA-Z0-9_-]/g, "")}-${reactId}`;
  const [draft, setDraft] = useState<ListingRentalDraft>(() => normalizeInitialDraft(initialDraft));

  const { typing, track } = useTypingField<keyof ListingRentalDraft>();

  const acquisitionCostIsValid = positiveNumber(acquisitionCost) != null;
  const parsedRent = parseInput(draft.monthlyRent);
  const parsedVacancy = parseInput(draft.vacancyRatePct, "rate");
  const missingExpenseFields = REPORT_RENTAL_EXPENSE_FIELDS.filter((field) => !draft[field].trim());
  const hasInvalidField = (Object.keys(draft) as Array<keyof ListingRentalDraft>).some(
    (field) => getFieldError(field, draft[field]) != null,
  );
  const rentalResult =
    acquisitionCostIsValid &&
    !hasInvalidField &&
    parsedRent != null &&
    parsedRent > 0 &&
    parsedVacancy != null &&
    parsedVacancy >= 0 &&
    parsedVacancy <= 100
      ? calculateRentalScenario({
          acquisitionCost: acquisitionCost as number,
          monthlyRent: parsedRent,
          vacancyRatePct: parsedVacancy,
          annualNonRecoverableCharges: displayAmount(draft.annualNonRecoverableCharges) ?? 0,
          annualPropertyTax: displayAmount(draft.annualPropertyTax) ?? 0,
          annualLandlordInsurance: displayAmount(draft.annualLandlordInsurance) ?? 0,
          monthlyDebtService,
        })
      : null;

  const updateField = (field: keyof ListingRentalDraft, value: string) => {
    const nextDraft = { ...draft, [field]: value };
    setDraft(nextDraft);
    onDraftChange?.(nextDraft);
  };

  const ids = {
    rent: `${componentId}-rent`,
    vacancy: `${componentId}-vacancy`,
    charges: `${componentId}-charges`,
    propertyTax: `${componentId}-property-tax`,
    insurance: `${componentId}-insurance`,
    acquisitionHelp: `${componentId}-acquisition-help`,
    rentHelp: `${componentId}-rent-help`,
    vacancyHelp: `${componentId}-vacancy-help`,
    chargesHelp: `${componentId}-charges-help`,
    propertyTaxHelp: `${componentId}-property-tax-help`,
    insuranceHelp: `${componentId}-insurance-help`,
  };

  const fields: Array<{
    key: keyof ListingRentalDraft;
    id: string;
    helpId: string;
    suffix: string;
    inputMode: "decimal";
    placeholder: string;
  }> = [
    {
      key: "monthlyRent",
      id: ids.rent,
      helpId: ids.rentHelp,
      suffix: "€/mois",
      inputMode: "decimal",
      placeholder: "À renseigner",
    },
    {
      key: "vacancyRatePct",
      id: ids.vacancy,
      helpId: ids.vacancyHelp,
      suffix: "%",
      inputMode: "decimal",
      placeholder: "À renseigner",
    },
    {
      key: "annualNonRecoverableCharges",
      id: ids.charges,
      helpId: ids.chargesHelp,
      suffix: "€/an",
      inputMode: "decimal",
      placeholder: "À renseigner",
    },
    {
      key: "annualPropertyTax",
      id: ids.propertyTax,
      helpId: ids.propertyTaxHelp,
      suffix: "€/an",
      inputMode: "decimal",
      placeholder: "À renseigner",
    },
    {
      key: "annualLandlordInsurance",
      id: ids.insurance,
      helpId: ids.insuranceHelp,
      suffix: "€/an",
      inputMode: "decimal",
      placeholder: "À renseigner",
    },
  ];

  return (
    <section className={styles.section} aria-labelledby={`${componentId}-title`}>
      <div className={styles.header}>
        <div>
          <h3 id={`${componentId}-title`} className="title-row">
            Tester le scénario de location
          </h3>
          <p className={styles.subtitle}>
            Saisissez vos propres hypothèses pour mesurer le rendement du coût complet du projet.
          </p>
        </div>
        <span className={styles.badge}>Simulation personnelle</span>
      </div>

      <div className={styles.layout}>
        <form className={styles.panel} onSubmit={(event) => event.preventDefault()} noValidate>
          <fieldset>
            <legend className={styles.panelTitle}>Vos hypothèses</legend>
            <p className={styles.intro}>
              Aucun loyer n&apos;est prérempli. Les montants sont vos données de scénario.
            </p>

            <div className={`${styles.result} mb-2`} aria-describedby={ids.acquisitionHelp}>
              <span>Coût complet retenu</span>
              <strong className="figure">{formatPrice(acquisitionCost)}</strong>
              <p id={ids.acquisitionHelp} className={styles.help}>
                Le rendement est rapporté au coût complet fourni par l&apos;annonce ou votre
                scénario.
              </p>
            </div>

            <div className={styles.pair}>
              {fields.map(({ key, id, helpId, suffix, inputMode, placeholder }) => {
                const error = typing === key ? null : getFieldError(key, draft[key]);
                const isRent = key === "monthlyRent";
                return (
                  <div className={`${styles.field} ${isRent ? "col-span-full" : ""}`} key={key}>
                    <label htmlFor={id} className={styles.label}>
                      {FIELD_LABELS[key]} {isRent ? <span aria-hidden="true">*</span> : null}
                    </label>
                    <div className={styles.suffixed}>
                      <input
                        id={id}
                        className={styles.input}
                        type="text"
                        autoComplete="off"
                        inputMode={inputMode}
                        value={draft[key]}
                        onChange={(event) => updateField(key, event.currentTarget.value)}
                        {...track(key)}
                        placeholder={placeholder}
                        aria-invalid={error ? "true" : undefined}
                        aria-describedby={error ? helpId : undefined}
                      />
                      <span aria-hidden="true">{suffix}</span>
                    </div>
                    {error ? (
                      <p id={helpId} className={styles.error} role="alert">
                        {error}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {!acquisitionCostIsValid ? (
              <p className={styles.warning} role="status">
                Le coût complet doit être renseigné avant de calculer un rendement.
              </p>
            ) : null}
            <p className={`${styles.note} mt-5`}>
              Les postes de charges laissés vides sont comptés à 0 € dans cette simulation. Vérifiez
              le dossier avant de retenir ce scénario.
            </p>
          </fieldset>
        </form>

        <aside className={styles.panel} aria-labelledby={`${componentId}-results-title`}>
          <h4 id={`${componentId}-results-title`} className={styles.panelTitle}>
            Vos repères locatifs
          </h4>
          <p className={styles.intro}>
            Les résultats s&apos;activent quand le loyer, la vacance et le coût complet sont connus.
          </p>

          {rentalResult ? (
            <div className={styles.results} role="status" aria-live="polite" aria-atomic="true">
              {missingExpenseFields.length ? (
                <p className={styles.warning}>
                  <strong>Scénario incomplet</strong>:{" "}
                  {missingExpenseFields
                    .map((field) => REPORT_RENTAL_EXPENSE_FIELD_LABELS[field])
                    .join(", ")}{" "}
                  laissés vides et comptés à 0 € pour ce calcul.
                </p>
              ) : null}
              <div className={`${styles.result} ${styles.main}`}>
                <span>Rendement brut</span>
                <strong className="figure">
                  {formatPercent(rentalResult.grossYieldPct, 2, 1)}
                </strong>
                <small>
                  {formatPrice(Math.round(rentalResult.annualPotentialRent))} de loyers / an
                </small>
              </div>
              <div className={`${styles.pair} ${styles.resultPair}`}>
                <div className={styles.result}>
                  <span>Revenu net d&apos;exploitation</span>
                  <strong className="figure">
                    {formatPrice(Math.round(rentalResult.annualOperatingIncome))}
                  </strong>
                  <small>avant impôts · par an</small>
                </div>
                <div className={styles.result}>
                  <span>Rendement net d&apos;exploitation</span>
                  <strong className="figure">
                    {formatPercent(rentalResult.netOperatingYieldPct, 2, 1)}
                  </strong>
                  <small>après vacance et charges saisies</small>
                </div>
              </div>
              {rentalResult.monthlyCashFlow != null ? (
                <div className={styles.result}>
                  <span>Cash-flow mensuel avant impôts</span>
                  <strong className="figure">
                    {formatPrice(Math.round(rentalResult.monthlyCashFlow))}
                  </strong>
                  <small>
                    après mensualité de crédit · {formatPrice(Math.round(monthlyDebtService ?? 0))}{" "}
                    / mois
                  </small>
                </div>
              ) : (
                <p className={styles.note}>
                  Ajoutez une mensualité de crédit pour afficher le cash-flow mensuel.
                </p>
              )}
            </div>
          ) : (
            <div className="grid gap-2 border-y border-rule py-5" role="status" aria-live="polite">
              <strong className="title-row">Scénario à compléter</strong>
              <p className={styles.note}>
                Le rendement brut apparaîtra après la saisie d&apos;un loyer mensuel et d&apos;une
                vacance.
              </p>
              <span className={styles.note}>
                Le calcul ne remplace ni un devis, ni une validation fiscale ou bancaire.
              </span>
            </div>
          )}

          <details className="border-b border-rule">
            <summary className="ruled-link">Voir les formules</summary>
            <ul className="grid gap-2 pb-6 leading-relaxed text-ink-soft">
              <li>Brut = loyer mensuel × 12 ÷ coût complet.</li>
              <li>
                Net avant impôts = loyers après vacance − charges − taxe foncière − assurance.
              </li>
              <li>Cash-flow = net avant impôts ÷ 12 − mensualité saisie.</li>
            </ul>
          </details>
        </aside>
      </div>
    </section>
  );
}
