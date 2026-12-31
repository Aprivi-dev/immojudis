"use client";

import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.js";
import RotateCcw from "lucide-react/dist/esm/icons/rotate-ccw.js";
import {
  addsWorksContingency,
  buildCashPlan,
  CEILING_PROJECTS,
  ceilingConfidence,
  ceilingsByWorks,
  estimatedFeeItems,
  evaluateBid,
  feeSensitivity,
  PROPERTY_TAX_NOT_COUNTED,
  propertyTaxMissing,
  summarizeCashPlan,
  targetYieldPct,
  type CeilingHypotheses,
  type CeilingPlan,
  type CeilingStep,
} from "@/lib/bid-ceiling-engine";
import type { CeilingUserChoices } from "@/lib/bid-ceiling-defaults";
import {
  ceilingGap,
  ceilingGapText,
  UNPROFITABLE_EXPLANATION,
  UNPROFITABLE_HEADLINE,
  type CeilingGap,
} from "@/lib/bid-ceiling-gaps";
import { overrunCostShown } from "@/lib/ceiling-overrun-cost";
import { BUDGET_STEP_LABEL } from "@/lib/ceiling-step-labels";
import { describeCeilingStartGap } from "@/lib/ceiling-start-gap";
import { labelsOf, type FeeRegimeLabels } from "@/lib/fee-regime-definitions";
import { formatPercent, formatPrice, lowerFirst } from "@/lib/format";
import { formatNumericInput, parseNumericInput } from "@/lib/parse-numeric-input";
import { useNumericDraft } from "@/hooks/use-numeric-draft";
import { PARTIAL_RIGHTS_PRICE_WARNING } from "@/lib/partial-rights";
import type { BuiltSurfaceGap } from "@/lib/surface";
import { dpeRentalNote } from "@/lib/works-guidance";
import { CeilingHypothesesPanel } from "@/components/ceiling/CeilingHypothesesPanel";
import { EstimatedFeesBadge } from "@/components/ceiling/EstimatedFeesBadge";
import { ProfilePicker, type ChoicesUpdate } from "@/components/ceiling/ProfilePicker";
import { onRadioGroupKeyDown } from "@/components/ceiling/radio-group-keys";
import { Terme, type TermeKey } from "@/components/ceiling/Terme";
import { useCeilingViewEvent } from "@/components/sale-detail/use-ceiling-view-event";

// Chargé à part : ce fichier est dans le plus gros chunk partagé, à quelques centaines d'octets de
// son budget (`check-build-budgets.mjs`). Pendant le chargement, la place de la ligne repliée.
const CeilingOverrunCost = dynamic(
  () =>
    import("@/components/ceiling/CeilingOverrunCost").then((module) => module.CeilingOverrunCost),
  { loading: () => <div aria-hidden className="mt-3 min-h-11" /> },
);

export function CeilingPlanner({
  hypotheses,
  plan,
  choices,
  customised,
  onChoicesChange,
  onReset,
  onEditWorks,
  marketLoading = false,
  valueReason,
  partialRights = false,
  dpeClass = null,
  saveAction = null,
  surfaceEntryHref = null,
  surfaceGap = null,
}: {
  hypotheses: CeilingHypotheses;
  plan: CeilingPlan;
  choices: CeilingUserChoices;
  /** Une hypothèse autre que les travaux diffère du point de départ : `onReset` y revient. */
  customised: boolean;
  onChoicesChange: ChoicesUpdate;
  onReset: () => void;
  onEditWorks?: () => void;
  marketLoading?: boolean;
  /** Pourquoi la valeur de marché manque (« estimation en cours », …), quand elle manque. */
  valueReason?: string;
  /** L'annonce mentionne un droit partiel : dit à côté d'un calcul sur le prix au m² saisi. */
  partialRights?: boolean;
  dpeClass?: string | null;
  /** « Enregistrer ce plafond dans mon dossier », sous le calcul et le tableau des travaux. */
  saveAction?: ReactNode;
  /**
   * Ancre du champ « Surface lue dans les pièces » de « Mon dossier », quand l'utilisateur peut y
   * saisir la surface que l'annonce ne donne pas : proposée sous « À compléter : surface manquante ».
   */
  surfaceEntryHref?: string | null;
  /** Pourquoi la vente n'a pas de surface utilisable (`builtSurfaceGap`) ; `null` : elle en a une. */
  surfaceGap?: BuiltSurfaceGap | null;
}) {
  const [hypothesesOpen, setHypothesesOpen] = useState(false);
  // Un choix fait hors du panneau remonte ses champs : aucun ne garde l'erreur d'une saisie abandonnée.
  const [hypothesesDrafts, setHypothesesDrafts] = useState(0);
  const clearHypothesesDrafts = () => setHypothesesDrafts((count) => count + 1);
  const pickChoices: ChoicesUpdate = (change) => {
    clearHypothesesDrafts();
    onChoicesChange(change);
  };
  const worksKept = hypotheses.works.amount > 0 || Boolean(choices.worksBreakdown?.length);
  useCeilingViewEvent(plan.available);
  const hypothesesPanelId = useId();
  const worksKeptId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const confidence = ceilingConfidence(hypotheses);
  // Textes du régime de frais de la vente (ceux du tribunal sans régime).
  const regimeLabels = labelsOf(hypotheses);
  const labels = regimeLabels.planner;
  const gap = ceilingGap(plan, valueReason, {
    partialRights,
    manualPricePerM2: choices.manualPricePerM2,
    surfaceGap,
  });
  // Un plafond chiffré et à jour : le coût d'un dépassement et la trésorerie s'y rapportent.
  const ceilingShown = gap == null && !marketLoading && plan.available && plan.reachable;
  const startGap = describeCeilingStartGap(
    plan,
    positiveAmount(hypotheses.startingPrice),
    regimeLabels,
  );
  const estimatedFees = estimatedFeeItems(hypotheses);
  const sensitivity = useMemo(() => feeSensitivity(hypotheses, plan), [hypotheses, plan]);

  return (
    <section
      aria-labelledby="ceiling-planner-title"
      className="@container grid gap-12 wrap-break-word"
    >
      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-10 gap-y-2">
          <h3 id="ceiling-planner-title" ref={titleRef} tabIndex={-1} className="title-row">
            Vos hypothèses
          </h3>
          {customised ? (
            <div>
              <button
                type="button"
                aria-describedby={worksKept ? worksKeptId : undefined}
                onClick={() => {
                  clearHypothesesDrafts();
                  onReset();
                  // Le bouton disparaît avec les choix : le focus reste dans le bloc.
                  titleRef.current?.focus();
                }}
                className="text-action"
              >
                <RotateCcw className="size-4" aria-hidden />
                Revenir aux hypothèses Immojudis
              </button>
              {worksKept ? (
                <p id={worksKeptId} className="text-note text-ink-soft">
                  Vos travaux sont gardés.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Chaque choix recalcule le plafond en direct, dans le panneau et dans le calcul. */}
        <div className="mt-4 grid gap-x-16 gap-y-6 @3xl:grid-cols-2">
          <ProjectPicker project={hypotheses.project} onChoicesChange={pickChoices} />
          <div className="min-w-0">
            <div className={PICKER_LEGEND}>Niveau de prudence</div>
            <ProfilePicker hypotheses={hypotheses} onChoicesChange={pickChoices} />
          </div>
          <WorksPicker hypotheses={hypotheses} onChoicesChange={pickChoices} />
        </div>
        {/* Sans plan, les hypothèses restent ouvertes (il faut les compléter) : un bouton « Masquer »
            n'aurait aucun effet, il n'est donc pas rendu. */}
        {plan.available ? (
          <button
            type="button"
            aria-expanded={hypothesesOpen}
            aria-controls={hypothesesPanelId}
            onClick={() => setHypothesesOpen((open) => !open)}
            className="text-action mt-4"
          >
            {hypothesesOpen ? "Masquer les hypothèses" : "Modifier les hypothèses"}
          </button>
        ) : null}
        {hypothesesOpen || !plan.available ? (
          <CeilingHypothesesPanel
            key={hypothesesDrafts}
            id={hypothesesPanelId}
            hypotheses={hypotheses}
            choices={choices}
            partialRights={partialRights}
            onChoicesChange={(update) => {
              // Le premier chiffre saisi peut suffire à chiffrer le plafond : le panneau, ouvert faute
              // de plan, se fermerait sous le champ.
              setHypothesesOpen(true);
              onChoicesChange(update);
            }}
          />
        ) : null}
      </div>

      <div>
        {gap == null || marketLoading ? null : (
          <p className="title-row max-w-md">
            {gap.kind === "unprofitable" ? UNPROFITABLE_HEADLINE : ceilingGapText(gap)}
          </p>
        )}
        {gap?.reason === "surface manquante" && surfaceEntryHref ? (
          <a href={surfaceEntryHref} className="text-action mt-2">
            Saisir la surface lue dans les pièces
          </a>
        ) : null}
        {plan.available ? <CeilingSteps steps={plan.steps} /> : null}
        <Verdict hypotheses={hypotheses} plan={plan} labels={regimeLabels} gapKind={gap?.kind} />
        {gap == null && hypotheses.surfaceEnteredByUser ? (
          <p data-testid="entered-surface" className={CEILING_CAUTION}>
            Calculée avec la surface saisie par vous ({Math.round(hypotheses.surface ?? 0)} m²), lue
            dans les pièces.
          </p>
        ) : null}
        {gap == null && partialRights && hypotheses.value.source === "saisie" ? (
          <p data-testid="partial-rights-price" className={CEILING_CAUTION}>
            {PARTIAL_RIGHTS_PRICE_WARNING}
          </p>
        ) : null}
        {gap == null && plan.available && propertyTaxMissing(hypotheses) ? (
          <p data-testid="property-tax-missing" className={CEILING_CAUTION}>
            {PROPERTY_TAX_NOT_COUNTED}
          </p>
        ) : null}
        <ConfidenceNote confidence={confidence} notarial={hypotheses.regime?.kind === "notarial"} />
        {estimatedFees.length > 0 || sensitivity != null ? (
          <div className="mt-3 grid gap-2 leading-relaxed text-ink-soft">
            <EstimatedFeesBadge items={estimatedFees} />
            {sensitivity != null ? (
              <p data-testid="fee-sensitivity">
                <strong className="text-foreground">
                  +1 000 € de frais = −{formatPrice(sensitivity)} d’{regimeLabels.ceilingTerm}
                </strong>{" "}
                (calcul avec vos hypothèses : ce n’est pas une fourchette).
              </p>
            ) : null}
          </div>
        ) : null}
        {ceilingShown && overrunCostShown(plan) ? (
          <CeilingOverrunCost hypotheses={hypotheses} plan={plan} />
        ) : null}
        {plan.available && saveAction ? <div className="mt-6">{saveAction}</div> : null}
      </div>

      {ceilingShown ? <CashSummary hypotheses={hypotheses} plan={plan} /> : null}

      <div>
        {plan.available ? (
          <>
            <WorksCeilings hypotheses={hypotheses} onEditWorks={onEditWorks} />
            {/* Le point de départ du simulateur suit le passage du plafond sous la mise à prix. */}
            <BidSimulator
              key={startGap?.kind === "below" ? "ceiling-below-start" : "ceiling-above-start"}
              hypotheses={hypotheses}
              plan={plan}
            />
            {/* Sans prix qui tienne, pas de calendrier de trésorerie à la mise à prix. */}
            {plan.reachable ? <CashPlan hypotheses={hypotheses} plan={plan} /> : null}
          </>
        ) : null}
        <Checklist hypotheses={hypotheses} dpeClass={dpeClass} />
        <p className="mt-6 max-w-[78ch] text-sm leading-relaxed text-ink-soft">
          {labels.footnote ?? (
            <>
              Aide à la décision calculée avec vos hypothèses : elle ne remplace ni la lecture du{" "}
              <Terme terme="cahier-conditions-vente" placement="top">
                cahier des conditions de vente
              </Terme>{" "}
              ni le conseil de votre avocat. Aucun prix d’adjudication n’est garanti.
            </>
          )}
        </p>
      </div>
    </section>
  );
}

/** Une réserve sur le plafond calculé. */
const CEILING_CAUTION = "mt-2 text-note font-semibold text-ink-soft";

function ProjectPicker({
  project,
  onChoicesChange,
}: {
  project: CeilingHypotheses["project"];
  onChoicesChange: ChoicesUpdate;
}) {
  return (
    <div className="min-w-0">
      <div className={PICKER_LEGEND}>Votre projet</div>
      <div
        role="radiogroup"
        aria-label="Votre projet"
        onKeyDown={onRadioGroupKeyDown}
        className="flex flex-wrap gap-x-7"
      >
        {CEILING_PROJECTS.map((item) => {
          const selected = item.key === project;
          return (
            <button
              key={item.key}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              title={item.summary}
              onClick={() => onChoicesChange((choices) => ({ ...choices, project: item.key }))}
              className="point-tab"
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <p className="mt-1 text-note leading-relaxed text-ink-soft">
        {CEILING_PROJECTS.find((item) => item.key === project)?.summary}
      </p>
    </div>
  );
}

/** Les niveaux de travaux du tableau « Votre plafond selon les travaux ». */
function WorksPicker({
  hypotheses,
  onChoicesChange,
}: {
  hypotheses: CeilingHypotheses;
  onChoicesChange: ChoicesUpdate;
}) {
  const rows = useMemo(() => ceilingsByWorks(hypotheses), [hypotheses]);
  const selectedIndex = rows.findIndex((row) => row.key === hypotheses.works.key);
  return (
    // Toute la largeur sous le projet et la prudence : les quatre choix tiennent sur une ligne.
    <div className="min-w-0 @3xl:col-span-2">
      <div className={PICKER_LEGEND}>Travaux</div>
      <div
        role="radiogroup"
        aria-label="Travaux"
        onKeyDown={onRadioGroupKeyDown}
        className="flex flex-wrap gap-x-7"
      >
        {rows.map((row, index) => {
          const selected = index === selectedIndex;
          const stop = selectedIndex < 0 ? index === 0 : selected;
          return (
            <button
              key={row.key}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={stop ? 0 : -1}
              onClick={() =>
                onChoicesChange((choices) => ({
                  ...choices,
                  works: { key: row.key, amount: row.works },
                }))
              }
              className="point-tab"
            >
              {row.label}
            </button>
          );
        })}
      </div>
      <p className="mt-1 text-note leading-relaxed text-ink-soft">
        {hypotheses.works.amount > 0
          ? `Budget retenu : ${formatPrice(hypotheses.works.amount)}${addsWorksContingency(hypotheses.works.key) ? `, plus ${hypotheses.works.contingencyPct} % d’imprévus` : ""}.`
          : "Aucun budget travaux retenu."}
      </p>
    </div>
  );
}

const PICKER_LEGEND = "font-semibold";

function Verdict({
  hypotheses,
  plan,
  labels,
  gapKind,
}: {
  hypotheses: CeilingHypotheses;
  plan: CeilingPlan;
  labels: FeeRegimeLabels;
  /** `refused` : la vente n'est pas estimée (droit partiel), seul un prix au m² saisi donne un plafond. */
  gapKind?: CeilingGap["kind"];
}) {
  const start = positiveAmount(hypotheses.startingPrice);
  const startGap = describeCeilingStartGap(plan, start, labels);
  const limitedByRent = plan.available && plan.reachable && plan.binding === "rendement";
  return (
    <>
      <p className="mt-3 max-w-xl leading-relaxed">
        {gapKind === "land" ? (
          "Ce calcul repose sur une surface bâtie : il ne s’applique pas à un terrain."
        ) : gapKind === "refused" ? (
          "Saisissez votre prix au m² dans les hypothèses ci-dessus pour calculer un plafond."
        ) : !plan.available && !hypotheses.surface ? (
          "Un prix au m² ne suffit pas : votre plafond se calcule aussi sur la surface du bien."
        ) : !plan.available ? (
          `${plan.reason}. Complétez-la dans les hypothèses ci-dessus pour obtenir votre plafond.`
        ) : !plan.reachable ? (
          UNPROFITABLE_EXPLANATION
        ) : startGap ? (
          startGap.text
        ) : labels.byOffers ? (
          <>
            <Terme terme="premiere-offre">Première offre possible</Terme> non communiquée : comparez
            votre {labels.ceilingTerm} au prix annoncé.
          </>
        ) : (
          <>
            <Terme terme="mise-a-prix">Mise à prix</Terme> non communiquée : comparez votre plafond
            au montant annoncé{" "}
            {hypotheses.regime?.kind === "notarial" ? "à la vente" : "à l’audience"}.
          </>
        )}
        {limitedByRent
          ? ` Ici, c’est le loyer qui limite le plafond (${hypotheses.rent.chargesIncluded ? `rendement brut visé ${targetYieldPct(hypotheses)} %, charges comprises` : `rendement net visé ${targetYieldPct(hypotheses)} %`}).`
          : ""}
      </p>
      {plan.rentMissing ? (
        <p role="status" className="mt-2 max-w-xl font-semibold leading-relaxed">
          Loyer non renseigné : le plafond ne tient pas compte du rendement. Saisissez un loyer.
        </p>
      ) : null}
      {labels.planner.reserveNotice ? (
        <p role="note" className="mt-2 max-w-xl font-semibold leading-relaxed">
          {labels.planner.reserveNotice}
        </p>
      ) : null}
    </>
  );
}

function positiveAmount(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

function ConfidenceNote({
  confidence,
  notarial,
}: {
  confidence: ReturnType<typeof ceilingConfidence>;
  notarial: boolean;
}) {
  return (
    <p className="mt-3 leading-relaxed text-ink-soft">
      <strong className="text-foreground">Fiabilité : {confidence.label}.</strong>{" "}
      {confidence.gaps.length
        ? `Reste à confirmer : ${confidence.gaps.join(", ")}.`
        : notarial
          ? "Valeur, surface, occupation et frais de la vente sont renseignés."
          : "Valeur, surface, occupation et frais préalables sont renseignés."}
    </p>
  );
}

/** Un bloc de détail du calcul, replié par défaut. */
function PlannerFold({
  titleId,
  title,
  meta,
  children,
}: {
  titleId: string;
  title: ReactNode;
  meta: string;
  children: ReactNode;
}) {
  return (
    <details className="last-of-type:border-b last-of-type:border-rule">
      <summary className="ruled-link">
        <span className="min-w-0">
          <h3 id={titleId} className="[font:inherit] tracking-normal">
            {title}
          </h3>
          <span className="block text-note font-normal text-ink-soft">{meta}</span>
        </span>
      </summary>
      <div className="pb-8 pt-2">{children}</div>
    </details>
  );
}

/** Le calcul en cascade : la valeur du bien, ce qui s'en retire ligne à ligne, le plafond. */
function CeilingSteps({ steps }: { steps: CeilingStep[] }) {
  return (
    <section id="why-this-ceiling" aria-labelledby="ceiling-steps-title">
      <h3 id="ceiling-steps-title" className="title-row">
        Le calcul, étape par étape
      </h3>
      <ol className="mt-4 border-b border-rule">
        {steps.map((step) => {
          const total = step.kind === "start" || step.kind === "subtotal" || step.kind === "result";
          return (
            <li key={step.key} className="border-t border-rule">
              <details className="group">
                <summary
                  className={`flex min-h-12 cursor-pointer items-center gap-4 py-2 ${
                    total ? "font-semibold" : ""
                  }`}
                >
                  <span className="min-w-0 flex-1">{step.label}</span>
                  <span
                    className={
                      step.kind === "result"
                        ? "figure whitespace-nowrap text-[2rem] text-gold-text"
                        : "whitespace-nowrap tabular-nums"
                    }
                  >
                    {step.kind === "minus" ? "− " : step.kind === "add" ? "+ " : ""}
                    {formatPrice(Math.abs(step.amount))}
                  </span>
                  <ChevronDown
                    className="size-4 shrink-0 text-ink-soft group-open:rotate-180"
                    aria-hidden
                  />
                </summary>
                <p className="max-w-[78ch] pb-4 leading-relaxed text-ink-soft">{step.detail}</p>
              </details>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Colonnes serrées sur téléphone : « Rafraîchissement » et les deux montants y tiennent entiers. */
const WORKS_AMOUNT_CELL = "whitespace-nowrap pl-2 text-right @sm:pl-4";

function WorksCeilings({
  hypotheses,
  onEditWorks,
}: {
  hypotheses: CeilingHypotheses;
  onEditWorks?: () => void;
}) {
  const rows = useMemo(() => ceilingsByWorks(hypotheses), [hypotheses]);
  return (
    <PlannerFold
      titleId="ceiling-works-title"
      title="Votre plafond selon les travaux"
      meta="Sans travaux, rafraîchissement, rénovation"
    >
      <div className="overflow-x-auto">
        <table className="w-full text-[17px]">
          <thead>
            <tr className="text-left text-note text-ink-soft">
              <th className="py-2 font-normal">Travaux</th>
              <th className={`py-2 ${WORKS_AMOUNT_CELL} font-normal`}>Budget</th>
              <th className={`py-2 ${WORKS_AMOUNT_CELL} font-normal`}>Plafond</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule border-y border-rule">
            {rows.map((row) => {
              const selected = row.key === hypotheses.works.key;
              return (
                <tr key={row.key} aria-current={selected ? "true" : undefined}>
                  <td className="py-3.5">
                    <span className={selected ? "font-semibold text-foreground" : ""}>
                      {row.label}
                    </span>
                    {selected ? (
                      <span className="ml-3 inline-flex items-center gap-2 text-note font-semibold text-gold-text before:size-2 before:bg-gold">
                        Retenu
                      </span>
                    ) : null}
                  </td>
                  <td className={`py-3.5 ${WORKS_AMOUNT_CELL} tabular-nums`}>
                    {row.works > 0 ? formatPrice(row.works) : "—"}
                  </td>
                  <td className={`py-3.5 ${WORKS_AMOUNT_CELL} font-semibold tabular-nums`}>
                    {row.plan.reachable ? formatPrice(row.plan.maxBid) : "Aucun"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-4 max-w-[78ch] text-note leading-relaxed text-ink-soft">
        <p>
          Les scénarios incluent 10 % d’imprévus et le portage pendant le chantier ; une rénovation
          complète peut aussi augmenter la valeur du bien.
        </p>
        {onEditWorks ? (
          <button type="button" onClick={onEditWorks} className="text-action">
            Choisir les travaux
          </button>
        ) : null}
      </div>
    </PlannerFold>
  );
}

function BidSimulator({ hypotheses, plan }: { hypotheses: CeilingHypotheses; plan: CeilingPlan }) {
  // Plafond sous la mise à prix : on propose d'abord le plafond, pas la mise à prix.
  const startingPrice = hypotheses.startingPrice;
  const ceilingBelowStart =
    plan.reachable && startingPrice != null && startingPrice > 0 && plan.maxBid < startingPrice;
  const defaultBid = ceilingBelowStart ? plan.maxBid : (startingPrice ?? plan.maxBid);
  const [bid, setBid] = useState<number>(defaultBid);
  const { input, error, clear } = useNumericDraft({
    kind: "amount",
    value: formatNumericInput(bid),
    onChange: (raw) => setBid(parseNumericInput(raw) ?? 0),
  });
  const pickBid = (value: number) => {
    setBid(value);
    clear();
  };
  const evaluation = evaluateBid(hypotheses, plan, bid);
  const fees = evaluation.fees;
  const regimeLabels = labelsOf(hypotheses);
  const labels = regimeLabels.planner;
  const byOffers = regimeLabels.byOffers;
  const notarial = hypotheses.regime?.kind === "notarial";
  const startLabel = `${regimeLabels.referencePriceTerm.charAt(0).toUpperCase()}${regimeLabels.referencePriceTerm.slice(1)}`;
  // Une vente par offres n'a ni adjudication ni émoluments « à définir » : seuls les postes du
  // régime sont écrits (les montants nuls sont retirés plus bas).
  const rows: Array<[label: string, value: number, term?: TermeKey]> = [
    [labels.priceLabel, evaluation.price, byOffers ? undefined : "adjudication"],
    ...(labels.preliminaryLabel
      ? ([[labels.preliminaryLabel, fees.fpt, "frais-prealables"]] as Array<
          [string, number, TermeKey]
        >)
      : []),
    ...(labels.organizationLabel
      ? ([[labels.organizationLabel, fees.organizationFees]] as Array<[string, number]>)
      : []),
    ...(labels.negotiationLabel
      ? ([[labels.negotiationLabel, fees.negotiationFees]] as Array<[string, number]>)
      : []),
    ...(labels.advertisingLabel
      ? ([[labels.advertisingLabel, fees.advertisingFees]] as Array<[string, number]>)
      : []),
    ["Droits d’enregistrement", fees.registrationDuties + fees.csi + fees.vatOnPrice],
    [labels.emolumentsLabel, fees.emolumentsTTC, notarial ? undefined : "emoluments"],
    ...(labels.lawyerLabel
      ? ([[labels.lawyerLabel, fees.lawyerFees]] as Array<[string, number]>)
      : []),
    ["Travaux et imprévus", plan.worksTotal],
    ["Libération du bien", plan.releaseCost, "liberation"],
    ["Portage", plan.carryingFixed + evaluation.financing, "portage"],
  ];
  return (
    <PlannerFold
      titleId="ceiling-simulator-title"
      title={labels.simulatorTitle}
      meta="Le coût total de l’opération à un prix donné"
    >
      <label className="flex max-w-xs items-center gap-2 border-b border-field-border focus-within:border-gold-soft focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-gold-soft">
        <span className="sr-only">{labels.simulatorInputLabel}</span>
        <input
          {...input}
          className="min-h-11 w-full bg-transparent text-xl font-semibold tabular-nums outline-none"
        />
        <span className="text-ink-soft">€</span>
      </label>
      {error}
      <div className="mt-1 flex flex-wrap gap-x-6">
        {ceilingBelowStart ? (
          <QuickBid label="Plafond" value={plan.maxBid} onPick={pickBid} />
        ) : null}
        {hypotheses.startingPrice ? (
          <QuickBid label={startLabel} value={hypotheses.startingPrice} onPick={pickBid} />
        ) : null}
        {!ceilingBelowStart && plan.reachable ? (
          <QuickBid label="Plafond" value={plan.maxBid} onPick={pickBid} />
        ) : null}
      </div>
      <dl className="mt-4 divide-y divide-rule border-y border-rule">
        {rows
          .filter(([, value]) => value > 0)
          .map(([label, value, term]) => (
            <div key={label} className="flex justify-between gap-4 py-2.5">
              <dt className="text-ink-soft">
                {term ? <Terme terme={term}>{label}</Terme> : label}
              </dt>
              <dd className="whitespace-nowrap tabular-nums">{formatPrice(Math.round(value))}</dd>
            </div>
          ))}
        <div className="flex justify-between gap-4 py-3 text-lg font-semibold">
          <dt>Coût total de l’opération</dt>
          <dd className="whitespace-nowrap tabular-nums">{formatPrice(evaluation.totalCost)}</dd>
        </div>
      </dl>
      {labels.scopeNote ? (
        <p className="mt-1 text-note leading-relaxed text-ink-soft">{labels.scopeNote}</p>
      ) : null}
      <p
        role="status"
        className={`mt-4 font-semibold ${evaluation.headroom >= 0 ? "" : "text-danger"}`}
      >
        {evaluation.headroom >= 0
          ? `Vous restez ${formatPrice(evaluation.headroom)} sous votre ${lowerFirst(BUDGET_STEP_LABEL)}.`
          : `Vous dépassez votre ${lowerFirst(BUDGET_STEP_LABEL)} de ${formatPrice(-evaluation.headroom)}.`}
        {evaluation.netYieldPct != null
          ? ` ${hypotheses.rent.chargesIncluded ? "Rendement brut estimé, charges comprises" : "Rendement net estimé"} : ${formatPercent(evaluation.netYieldPct, 1)}.`
          : ""}
        {evaluation.resaleProfit != null
          ? ` Bénéfice avant impôt à la revente : ${formatPrice(evaluation.resaleProfit)}.`
          : ""}
      </p>
    </PlannerFold>
  );
}

function QuickBid({
  label,
  value,
  onPick,
}: {
  label: string;
  value: number;
  onPick: (value: number) => void;
}) {
  return (
    <button type="button" onClick={() => onPick(value)} className="text-action">
      {label} · {formatPrice(value)}
    </button>
  );
}

/** Libellés de `buildCashPlan` qui portent un terme à définir (ceux du régime de frais de la vente). */
function cashStepTerms(hypotheses: CeilingHypotheses): Record<string, TermeKey> {
  const cash = labelsOf(hypotheses).cash;
  return {
    // La définition de la garantie est celle de la saisie immobilière : le tribunal seulement.
    ...(cash.consignation && hypotheses.regime?.kind !== "notarial"
      ? { [cash.consignation.label]: "garantie-encherir" as const }
      : {}),
    ...(cash.overbid ? { [cash.overbid.label]: "surenchere" as const } : {}),
    "Libération du bien": "liberation",
  };
}

/**
 * « L'argent à réunir » : les sommes de la trésorerie regroupées par échéance et leur total, visibles
 * sous le plafond sans rien déplier. Le détail ligne à ligne reste dans « Trésorerie à prévoir ».
 */
function CashSummary({ hypotheses, plan }: { hypotheses: CeilingHypotheses; plan: CeilingPlan }) {
  const { deadlines, total } = summarizeCashPlan(buildCashPlan(hypotheses, plan, plan.maxBid));
  if (deadlines.length === 0) return null;
  const carrying = plan.carryingFixed + plan.financingAtMaxBid;
  return (
    <section
      aria-labelledby="ceiling-cash-summary-title"
      data-testid="cash-summary"
      className="min-w-0"
    >
      <h3 id="ceiling-cash-summary-title" className="title-row">
        L’argent à réunir pour {formatPrice(plan.maxBid)}
      </h3>
      <dl className="mt-4 divide-y divide-rule border-y border-rule">
        {deadlines.map((deadline) => (
          <div key={deadline.when} className="flex items-baseline justify-between gap-5 py-2.5">
            <dt className="text-ink-soft">{deadline.when}</dt>
            <dd className="whitespace-nowrap text-right font-semibold tabular-nums">
              {formatPrice(deadline.amount)}
            </dd>
          </div>
        ))}
        <div className="flex items-baseline justify-between gap-4 py-3">
          <dt className="font-semibold">Total à réunir</dt>
          <dd className="figure whitespace-nowrap text-[1.75rem]">{formatPrice(total)}</dd>
        </div>
      </dl>
      {carrying > 0 ? (
        <p className="mt-4 text-note leading-relaxed text-ink-soft">
          Portage non compris : {formatPrice(carrying)} sur {plan.carryMonths} mois.
        </p>
      ) : null}
      <p className="mt-1 text-note leading-relaxed text-ink-soft">
        {hypotheses.regime?.kind === "notarial"
          ? null
          : "Aucune condition suspensive de prêt : le prix est dû même si le crédit est refusé. "}
        {"Détail dans «\u00a0Trésorerie à prévoir\u00a0», plus bas."}
      </p>
    </section>
  );
}

function CashPlan({ hypotheses, plan }: { hypotheses: CeilingHypotheses; plan: CeilingPlan }) {
  const steps = buildCashPlan(hypotheses, plan, plan.maxBid);
  const terms = cashStepTerms(hypotheses);
  return (
    <PlannerFold
      titleId="ceiling-cash-title"
      title="Trésorerie à prévoir"
      meta="Ce que vous payez, et quand"
    >
      <p className="text-ink-soft">
        {labelsOf(hypotheses).planner.cashIntro(formatPrice(plan.maxBid))}
      </p>
      <ol className="mt-4 divide-y divide-rule border-y border-rule">
        {steps.map((step) => (
          <li
            key={`${step.when}-${step.label}`}
            className="grid gap-1 py-3 sm:grid-cols-[8.5rem_1fr_auto] sm:gap-6"
          >
            <span className="text-ink-soft">{step.when}</span>
            <span>
              <span className="font-semibold text-foreground">
                {terms[step.label] ? (
                  <Terme terme={terms[step.label]}>{step.label}</Terme>
                ) : (
                  step.label
                )}
              </span>
              <span className="block text-ink-soft">{step.detail}</span>
            </span>
            <span className="whitespace-nowrap font-semibold tabular-nums sm:text-right">
              {step.amount != null ? formatPrice(step.amount) : ""}
            </span>
          </li>
        ))}
      </ol>
    </PlannerFold>
  );
}

function Checklist({
  hypotheses,
  dpeClass,
}: {
  hypotheses: CeilingHypotheses;
  dpeClass: string | null;
}) {
  const items: Array<{ key: string; content: ReactNode }> = [];
  const regimeLabels = labelsOf(hypotheses);
  const notarial = hypotheses.regime?.kind === "notarial";
  // Chez le notaire, il n'y a ni procès-verbal descriptif d'un commissaire de justice ni cahier des
  // conditions de vente d'un avocat : les conditions de la vente (cahier des charges) et les
  // diagnostics en tiennent lieu.
  const procesVerbal = notarial ? (
    "descriptif du bien et diagnostics"
  ) : (
    <Terme terme="proces-verbal-descriptif" placement="top">
      procès-verbal descriptif
    </Terme>
  );
  if (!notarial && hypotheses.feesSource.fpt === "defaut")
    items.push({
      key: "frais-prealables",
      content: (
        <>
          Lisez dans le cahier des conditions de vente le montant des{" "}
          <Terme terme="frais-prealables" placement="top">
            frais préalables
          </Terme>{" "}
          : ils s’ajoutent au prix.
        </>
      ),
    });
  if (notarial && hypotheses.feesSource.consignation === "defaut")
    items.push({
      key: "garantie",
      content:
        "Lisez dans les conditions de la vente le montant de la garantie à déposer : la valeur retenue (20 % de la mise à prix) est une valeur par défaut.",
    });
  if (notarial && hypotheses.feesSource.negotiation === "defaut")
    items.push({
      key: "honoraires-negociation",
      content:
        "Confirmez dans les conditions de la vente qui paie les honoraires de négociation et à quel taux : le montant retenu n’est pas lu dans l’annonce.",
    });
  if (hypotheses.occupation.case === "inconnu")
    items.push({
      key: "occupation-inconnue",
      content: <>Vérifiez l’occupation dans le {procesVerbal}.</>,
    });
  if (hypotheses.occupation.case === "loue")
    items.push({
      key: "bail",
      content: "Demandez le bail, le montant du loyer et la date de fin du bail.",
    });
  if (hypotheses.value.surfaceEstimated)
    items.push({
      key: "surface",
      content: notarial ? (
        "Confirmez la surface (loi Carrez ou habitable) dans le descriptif du bien et les diagnostics annexés aux conditions de la vente."
      ) : (
        <>
          Confirmez la surface (loi Carrez ou habitable) dans le {procesVerbal} et les diagnostics
          annexés au cahier des conditions de vente.
        </>
      ),
    });
  const dpe = dpeRentalNote(dpeClass);
  if (dpe && hypotheses.project === "louer") items.push({ key: "dpe", content: dpe.text });
  items.push(
    {
      key: "assemblees-generales",
      content:
        "Lisez les procès-verbaux d’assemblée générale : des travaux votés peuvent être appelés après la vente.",
    },
    {
      key: "preemption",
      content: notarial ? (
        <>
          Selon la situation du bien, la commune (ou un autre titulaire prévu par la loi) peut
          exercer un{" "}
          <Terme terme="droit-preemption" placement="top">
            droit de préemption
          </Terme>
          . Demandez au notaire si le bien est concerné.
        </>
      ) : (
        <>
          Selon la situation du bien, la commune (ou un autre titulaire prévu par la loi) peut
          exercer un{" "}
          <Terme terme="droit-preemption" placement="top">
            droit de préemption
          </Terme>{" "}
          et se substituer à l’adjudicataire dans les 30 jours de l’adjudication. Demandez à votre
          avocat si le bien est concerné.
        </>
      ),
    },
    ...(regimeLabels.planner.reserveNotice
      ? [{ key: "prix-de-reserve", content: regimeLabels.planner.reserveNotice }]
      : []),
    {
      key: "plafond-avant-audience",
      content: regimeLabels.planner.ceilingBeforeSaleAdvice,
    },
  );
  return (
    <PlannerFold
      titleId="ceiling-checklist-title"
      title={regimeLabels.planner.checklistTitle}
      meta={`${items.length} vérifications, selon vos hypothèses`}
    >
      <ul className="grid max-w-[78ch] list-disc gap-3 pl-5 leading-relaxed">
        {items.map((item) => (
          <li key={item.key}>{item.content}</li>
        ))}
      </ul>
    </PlannerFold>
  );
}
