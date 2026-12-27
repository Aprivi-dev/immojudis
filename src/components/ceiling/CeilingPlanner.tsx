"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.js";
import Info from "lucide-react/dist/esm/icons/info.js";
import RotateCcw from "lucide-react/dist/esm/icons/rotate-ccw.js";
import Target from "lucide-react/dist/esm/icons/target.js";
import {
  addsWorksContingency,
  buildCashPlan,
  CEILING_PROFILES,
  CEILING_PROJECTS,
  ceilingConfidence,
  ceilingsByWorks,
  computeCeilingPlan,
  estimatedFeeItems,
  evaluateBid,
  feeSensitivity,
  MAX_CEILING_AMOUNT_EUR,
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
} from "@/lib/bid-ceiling-gaps";
import { overrunCostShown } from "@/lib/ceiling-overrun-cost";
import { describeCeilingStartGap } from "@/lib/ceiling-start-gap";
import { labelsOf, type FeeRegimeLabels } from "@/lib/fee-regime-definitions";
import { formatPercent, formatPrice } from "@/lib/format";
import { formatNumericInput, parseNumericInput } from "@/lib/parse-numeric-input";
import { useNumericDraft } from "@/hooks/use-numeric-draft";
import { PARTIAL_RIGHTS_PRICE_WARNING } from "@/lib/partial-rights";
import { dpeRentalNote } from "@/lib/works-guidance";
import { CeilingHypothesesPanel } from "@/components/ceiling/CeilingHypothesesPanel";
import { EstimatedFeesBadge } from "@/components/ceiling/EstimatedFeesBadge";
import { onRadioGroupKeyDown } from "@/components/ceiling/radio-group-keys";
import { Terme, type TermeKey } from "@/components/ceiling/Terme";
import { useCeilingViewEvent } from "@/components/sale-detail/use-ceiling-view-event";

type ChoicesUpdate = (change: (choices: CeilingUserChoices) => CeilingUserChoices) => void;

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
  onChoicesChange,
  onReset,
  onEditWorks,
  marketLoading = false,
  valueReason,
  partialRights = false,
  dpeClass = null,
  saveAction = null,
  surfaceEntryHref = null,
}: {
  hypotheses: CeilingHypotheses;
  plan: CeilingPlan;
  choices: CeilingUserChoices;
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
}) {
  const [hypothesesOpen, setHypothesesOpen] = useState(false);
  // Un choix fait hors du panneau remonte ses champs : aucun ne garde l'erreur d'une saisie abandonnée.
  const [hypothesesDrafts, setHypothesesDrafts] = useState(0);
  const clearHypothesesDrafts = () => setHypothesesDrafts((count) => count + 1);
  const pickChoices: ChoicesUpdate = (change) => {
    clearHypothesesDrafts();
    onChoicesChange(change);
  };
  useCeilingViewEvent(plan.available);
  const hypothesesPanelId = useId();
  const confidence = ceilingConfidence(hypotheses);
  // Textes du régime de frais de la vente (ceux du tribunal sans régime).
  const regimeLabels = labelsOf(hypotheses);
  const labels = regimeLabels.planner;
  const gap = ceilingGap(plan, valueReason, {
    partialRights,
    manualPricePerM2: choices.manualPricePerM2,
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
  const profilePlans = useMemo(
    () =>
      CEILING_PROFILES.map((profile) => ({
        ...profile,
        plan: computeCeilingPlan({ ...hypotheses, profile: profile.key, customMarginPct: null }),
      })),
    [hypotheses],
  );

  return (
    <section
      aria-labelledby="ceiling-planner-title"
      className="overflow-hidden rounded-lg border border-line bg-white"
    >
      <div className="p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3
              id="ceiling-planner-title"
              className="font-display text-2xl font-medium text-brand-navy"
            >
              {labels.title}
            </h3>
            <p className="mt-1 max-w-2xl text-sm leading-relaxed text-ink-soft">{labels.intro}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              clearHypothesesDrafts();
              onReset();
            }}
            className="inline-flex min-h-11 items-center gap-2 rounded-full border border-line px-3 text-xs font-semibold text-ink-soft hover:text-foreground"
          >
            <RotateCcw className="h-4 w-4" />
            Revenir aux hypothèses Immojudis
          </button>
        </div>

        {/* Les hypothèses visibles d'emblée : chaque choix recalcule le plafond en direct. */}
        <div className="mt-5 grid gap-x-4 gap-y-4 rounded-lg border border-line-soft bg-white p-4 lg:grid-cols-2">
          <ProjectPicker project={hypotheses.project} onChoicesChange={pickChoices} />
          <ProfilePicker
            profiles={profilePlans}
            selected={choices.customMarginPct != null ? null : hypotheses.profile}
            onChoicesChange={pickChoices}
          />
          <WorksPicker hypotheses={hypotheses} onChoicesChange={pickChoices} />
        </div>

        <div className="mt-5 rounded-lg border border-gold/30 bg-gold/[0.07] p-5 sm:p-6">
          <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs font-semibold text-gold-text">
                <Target className="h-4 w-4" />
                {labels.resultEyebrow} · {profileLabel(hypotheses)}
              </div>
              {gap == null || marketLoading ? (
                <div className="mt-3 text-4xl font-semibold leading-none tabular-nums text-foreground sm:text-5xl">
                  {gap == null ? formatPrice(plan.maxBid) : "Calcul…"}
                </div>
              ) : (
                <div className="mt-3 max-w-md text-2xl font-semibold leading-tight text-foreground sm:text-3xl">
                  {gap.kind === "unprofitable" ? UNPROFITABLE_HEADLINE : ceilingGapText(gap)}
                </div>
              )}
              {gap?.reason === "surface manquante" && surfaceEntryHref ? (
                <a
                  href={surfaceEntryHref}
                  className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-gold-text underline underline-offset-4"
                >
                  Saisir la surface lue dans les pièces
                </a>
              ) : null}
              {gap == null && hypotheses.surfaceEnteredByUser ? (
                <p
                  data-testid="entered-surface"
                  className="mt-2 text-xs font-semibold text-ink-soft"
                >
                  Calculée avec la surface saisie par vous ({Math.round(hypotheses.surface ?? 0)}{" "}
                  m²), lue dans les pièces.
                </p>
              ) : null}
              {gap == null && partialRights && hypotheses.value.source === "saisie" ? (
                <p
                  data-testid="partial-rights-price"
                  className="mt-2 text-xs font-semibold text-ink-soft"
                >
                  {PARTIAL_RIGHTS_PRICE_WARNING}
                </p>
              ) : null}
              {gap == null && plan.available && propertyTaxMissing(hypotheses) ? (
                <p
                  data-testid="property-tax-missing"
                  className="mt-2 text-xs font-semibold text-ink-soft"
                >
                  {PROPERTY_TAX_NOT_COUNTED}
                </p>
              ) : null}
              <Verdict
                hypotheses={hypotheses}
                plan={plan}
                labels={regimeLabels}
                refused={gap?.kind === "refused"}
              />
            </div>
          </div>
          <ConfidenceNote
            confidence={confidence}
            notarial={hypotheses.regime?.kind === "notarial"}
          />
          {estimatedFees.length > 0 || sensitivity != null ? (
            <div className="mt-3 grid gap-2 text-sm leading-relaxed text-ink-soft">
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
          {ceilingShown ? <CashSummary hypotheses={hypotheses} plan={plan} /> : null}
        </div>

        {/* Juste sous le résultat du plafond. Sans plan, les hypothèses restent ouvertes (il faut les
            compléter) : un bouton « Masquer » n'aurait aucun effet, il n'est donc pas rendu. */}
        {plan.available ? (
          <button
            type="button"
            aria-expanded={hypothesesOpen}
            aria-controls={hypothesesPanelId}
            onClick={() => setHypothesesOpen((open) => !open)}
            className="mt-4 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-gold-text"
          >
            <ChevronDown
              aria-hidden
              className={`h-4 w-4 transition-transform ${hypothesesOpen ? "rotate-180" : ""}`}
            />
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

        {plan.available ? (
          <>
            <div className="mt-6 grid items-start gap-3 xl:grid-cols-2">
              <CeilingSteps steps={plan.steps} />
              <WorksCeilings hypotheses={hypotheses} onEditWorks={onEditWorks} />
            </div>
            {saveAction ? <div className="mt-4">{saveAction}</div> : null}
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

        <p className="mt-5 flex items-start gap-2 text-xs leading-relaxed text-ink-soft">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-gold-text" />
          {labels.footnote ? (
            <span>{labels.footnote}</span>
          ) : (
            <span>
              Aide à la décision calculée avec vos hypothèses : elle ne remplace ni la lecture du{" "}
              <Terme terme="cahier-conditions-vente" placement="top">
                cahier des conditions de vente
              </Terme>{" "}
              ni le conseil de votre avocat. Aucun prix d’adjudication n’est garanti.
            </span>
          )}
        </p>
      </div>
    </section>
  );
}

function profileLabel(h: CeilingHypotheses): string {
  if (h.customMarginPct != null) return `marge personnalisée ${h.customMarginPct} %`;
  return CEILING_PROFILES.find((profile) => profile.key === h.profile)?.label ?? "";
}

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
        className="flex flex-wrap gap-1.5"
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
              className={pillClasses(selected)}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-ink-soft">
        {CEILING_PROJECTS.find((item) => item.key === project)?.summary}
      </p>
    </div>
  );
}

function ProfilePicker({
  profiles,
  selected,
  onChoicesChange,
}: {
  profiles: Array<{ key: CeilingHypotheses["profile"]; label: string; plan: CeilingPlan }>;
  selected: CeilingHypotheses["profile"] | null;
  onChoicesChange: ChoicesUpdate;
}) {
  return (
    <div className="min-w-0">
      <div className={PICKER_LEGEND}>Niveau de prudence</div>
      <div
        role="radiogroup"
        aria-label="Niveau de prudence"
        onKeyDown={onRadioGroupKeyDown}
        className="flex flex-wrap gap-1.5"
      >
        {profiles.map((profile, index) => {
          const active = profile.key === selected;
          // Un seul arrêt de Tab : le profil coché, ou le premier quand la marge est personnalisée.
          const stop = selected == null ? index === 0 : active;
          return (
            <button
              key={profile.key}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={stop ? 0 : -1}
              onClick={() =>
                onChoicesChange((choices) => ({
                  ...choices,
                  profile: profile.key,
                  customMarginPct: null,
                }))
              }
              className={pillClasses(active)}
            >
              {profile.label}
              <span className="sr-only">
                {" : "}
                {profile.plan.available && profile.plan.reachable
                  ? formatPrice(profile.plan.maxBid)
                  : "aucun plafond"}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Les niveaux de travaux du tableau « Votre plafond selon les travaux », en pilules. */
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
    <div className="min-w-0 lg:col-span-2">
      <div className={PICKER_LEGEND}>Travaux</div>
      <div
        role="radiogroup"
        aria-label="Travaux"
        onKeyDown={onRadioGroupKeyDown}
        className="flex flex-wrap gap-1.5"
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
              className={pillClasses(selected)}
            >
              {row.label}
            </button>
          );
        })}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-ink-soft">
        {hypotheses.works.amount > 0
          ? `Budget retenu : ${formatPrice(hypotheses.works.amount)}${addsWorksContingency(hypotheses.works.key) ? `, plus ${hypotheses.works.contingencyPct} % d’imprévus` : ""}.`
          : "Aucun budget travaux retenu."}
      </p>
    </div>
  );
}

const PICKER_LEGEND = "mb-2 text-caption font-semibold text-ink-soft";

function pillClasses(selected: boolean): string {
  return `inline-flex min-h-11 items-center rounded-full border px-3 text-caption font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft ${
    selected
      ? "border-brand-navy bg-brand-navy text-white"
      : "border-line bg-white text-brand-navy hover:border-brand-navy"
  }`;
}

function Verdict({
  hypotheses,
  plan,
  labels,
  refused,
}: {
  hypotheses: CeilingHypotheses;
  plan: CeilingPlan;
  labels: FeeRegimeLabels;
  /** La vente n'est pas estimée (droit partiel) : seul un prix au m² saisi donne un plafond. */
  refused: boolean;
}) {
  const start = positiveAmount(hypotheses.startingPrice);
  const startGap = describeCeilingStartGap(plan, start, labels);
  const limitedByRent = plan.available && plan.reachable && plan.binding === "rendement";
  return (
    <>
      <p className="mt-3 max-w-xl text-sm leading-relaxed text-ink-soft">
        {refused ? (
          "Saisissez votre prix au m² dans les hypothèses ci-dessous pour calculer un plafond."
        ) : !plan.available ? (
          `${plan.reason}. Complétez-la dans les hypothèses ci-dessous pour obtenir votre plafond.`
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
        <p role="status" className="mt-2 max-w-xl text-sm font-semibold leading-relaxed">
          Loyer non renseigné : le plafond ne tient pas compte du rendement. Saisissez un loyer.
        </p>
      ) : null}
      {labels.planner.reserveNotice ? (
        <p role="note" className="mt-2 max-w-xl text-sm font-semibold leading-relaxed">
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
    <p className="mt-5 border-t border-gold/20 pt-4 text-sm leading-relaxed text-ink-soft">
      <strong className="text-foreground">Fiabilité : {confidence.label}.</strong>{" "}
      {confidence.gaps.length
        ? `Reste à confirmer : ${confidence.gaps.join(", ")}.`
        : notarial
          ? "Valeur, surface, occupation et frais de la vente sont renseignés."
          : "Valeur, surface, occupation et frais préalables sont renseignés."}
    </p>
  );
}

/**
 * Un bloc de détail du calcul, replié par défaut : l'onglet Prix montre le résultat d'abord, le
 * détail à la demande. Une ancre vers le bloc (`#why-this-ceiling`) l'ouvre (`revealAnchor`).
 */
function PlannerFold({
  id,
  titleId,
  title,
  meta,
  first = false,
  children,
}: {
  id?: string;
  titleId: string;
  title: ReactNode;
  meta: string;
  /** Le premier bloc de la liste : un trait au-dessus. */
  first?: boolean;
  children: ReactNode;
}) {
  return (
    <details
      id={id}
      className={`group/fold scroll-mt-2 border-b border-line ${first ? "mt-7 border-t" : ""}`}
    >
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 py-3 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <h3 id={titleId} className="text-lg font-semibold text-brand-navy">
            {title}
          </h3>
          <span className="block text-sm text-ink-soft">{meta}</span>
        </span>
        <ChevronDown
          aria-hidden
          className="h-5 w-5 shrink-0 text-ink-soft transition-transform group-open/fold:rotate-180"
        />
      </summary>
      <div className="pb-5">{children}</div>
    </details>
  );
}

function CeilingSteps({ steps }: { steps: CeilingStep[] }) {
  return (
    <PlannerCard
      id="why-this-ceiling"
      titleId="ceiling-steps-title"
      title="Le calcul, étape par étape"
      meta="Touchez ou cliquez sur une ligne pour voir d’où vient le chiffre."
    >
      <ol className="divide-y divide-line-soft">
        {steps.map((step) => (
          <li key={step.key}>
            <details className="group">
              <summary
                className={`flex min-h-11 cursor-pointer list-none items-baseline justify-between gap-4 px-4 py-2.5 [&::-webkit-details-marker]:hidden ${
                  step.kind === "subtotal" || step.kind === "result" ? "font-semibold" : ""
                }`}
              >
                <span className="flex min-w-0 items-baseline gap-2">
                  <ChevronDown
                    aria-hidden
                    className="h-4 w-4 shrink-0 translate-y-0.5 text-ink-soft transition-transform group-open:rotate-180"
                  />
                  <span
                    className={`text-sm sm:text-base ${
                      step.kind === "result" ? "text-brand-navy" : "text-foreground"
                    }`}
                  >
                    {step.label}
                  </span>
                </span>
                <span
                  className={`shrink-0 tabular-nums ${
                    step.kind === "result"
                      ? "text-xl text-brand-navy"
                      : step.kind === "minus"
                        ? "text-gold-text"
                        : "text-foreground"
                  }`}
                >
                  {step.kind === "minus" ? "− " : step.kind === "add" ? "+ " : ""}
                  {formatPrice(Math.abs(step.amount))}
                </span>
              </summary>
              <p className="px-4 pb-3 pl-10 text-sm leading-relaxed text-ink-soft">{step.detail}</p>
            </details>
          </li>
        ))}
      </ol>
      <p className="border-t border-line-soft px-4 py-3 text-xs leading-relaxed text-ink-soft">
        Simulation indicative à partir des ventes comparables : ni un prix garanti, ni un conseil
        d’achat.
      </p>
    </PlannerCard>
  );
}

function WorksCeilings({
  hypotheses,
  onEditWorks,
}: {
  hypotheses: CeilingHypotheses;
  onEditWorks?: () => void;
}) {
  const rows = useMemo(() => ceilingsByWorks(hypotheses), [hypotheses]);
  return (
    <PlannerCard
      titleId="ceiling-works-title"
      title="Votre plafond selon les travaux"
      meta="Sans travaux, rafraîchissement, rénovation"
    >
      <div className="overflow-x-auto px-4">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-ink-soft">
              <th className="py-2 font-semibold">Travaux</th>
              <th className="py-2 pl-2 text-right font-semibold">Budget</th>
              <th className="py-2 pl-2 text-right font-semibold">Plafond</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-soft">
            {rows.map((row) => {
              const selected = row.key === hypotheses.works.key;
              return (
                <tr key={row.key} aria-current={selected ? "true" : undefined}>
                  <td className="py-2.5">
                    <span className={selected ? "font-semibold text-foreground" : ""}>
                      {row.label}
                    </span>
                    {selected ? (
                      <span className="ml-2 rounded-md bg-gold/15 px-2 py-0.5 text-xs font-semibold text-gold-text">
                        Retenu
                      </span>
                    ) : null}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pl-2 text-right tabular-nums">
                    {row.works > 0 ? formatPrice(row.works) : "—"}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pl-2 text-right font-semibold tabular-nums">
                    {row.plan.reachable ? formatPrice(row.plan.maxBid) : "Aucun"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="border-t border-line-soft px-4 py-3 text-xs leading-relaxed text-ink-soft">
        <p>
          Les scénarios incluent 10 % d’imprévus et le portage pendant le chantier ; une rénovation
          complète peut aussi augmenter la valeur du bien.
        </p>
        {onEditWorks ? (
          <button
            type="button"
            onClick={onEditWorks}
            className="inline-flex min-h-11 items-center text-sm font-semibold text-gold-text underline-offset-4 hover:underline"
          >
            Choisir les travaux
          </button>
        ) : null}
      </div>
    </PlannerCard>
  );
}

/** Un bloc du détail du calcul, ouvert : carte blanche au filet, titre et ligne d'aide. */
function PlannerCard({
  id,
  titleId,
  title,
  meta,
  children,
}: {
  id?: string;
  titleId: string;
  title: ReactNode;
  meta: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={titleId}
      className="min-w-0 scroll-mt-2 overflow-hidden rounded-lg border border-line-soft bg-white"
    >
      <div className="border-b border-line-soft px-4 py-3">
        <h4 id={titleId} className="text-sm font-semibold text-brand-navy">
          {title}
        </h4>
        <p className="text-xs text-ink-soft">{meta}</p>
      </div>
      {children}
    </section>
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
    limits: { max: MAX_CEILING_AMOUNT_EUR, unit: "€" },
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
      <label className="flex max-w-xs items-center gap-2 rounded-lg border border-brand-navy/55 px-3 focus-within:border-gold-soft focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-gold-soft">
        <span className="sr-only">{labels.simulatorInputLabel}</span>
        <input
          {...input}
          className="min-h-11 w-full bg-transparent text-lg font-semibold tabular-nums outline-none"
        />
        <span className="text-sm text-ink-soft">€</span>
      </label>
      {error}
      <div className="mt-2 flex flex-wrap gap-2 text-xs">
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
      <dl className="mt-4 divide-y divide-line border-y border-line text-sm">
        {rows
          .filter(([, value]) => value > 0)
          .map(([label, value, term]) => (
            <div key={label} className="flex justify-between gap-4 py-2">
              <dt className="text-ink-soft">
                {term ? <Terme terme={term}>{label}</Terme> : label}
              </dt>
              <dd className="tabular-nums">{formatPrice(Math.round(value))}</dd>
            </div>
          ))}
        <div className="flex justify-between gap-4 py-2.5 font-semibold">
          <dt>Coût total de l’opération</dt>
          <dd className="tabular-nums">{formatPrice(evaluation.totalCost)}</dd>
        </div>
      </dl>
      {labels.scopeNote ? (
        <p className="mt-2 text-xs leading-relaxed text-ink-soft">{labels.scopeNote}</p>
      ) : null}
      <p
        role="status"
        className={`mt-3 rounded-lg px-3 py-2 text-sm ${
          evaluation.headroom >= 0
            ? "bg-muted text-foreground"
            : "bg-[var(--danger-tint)] text-[var(--danger)]"
        }`}
      >
        {evaluation.headroom >= 0
          ? `Vous restez ${formatPrice(evaluation.headroom)} sous votre coût total maximal.`
          : `Vous dépassez votre coût total maximal de ${formatPrice(-evaluation.headroom)}.`}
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
    <button
      type="button"
      onClick={() => onPick(value)}
      className="min-h-11 rounded-full border border-line px-3 font-semibold text-ink-soft hover:text-foreground"
    >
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
      className="mt-4 border-t border-gold/30 pt-4"
    >
      <h4 id="ceiling-cash-summary-title" className="text-sm font-semibold text-foreground">
        L’argent à réunir pour {formatPrice(plan.maxBid)}
      </h4>
      <dl className="mt-2 grid max-w-md gap-1 text-sm">
        {deadlines.map((deadline) => (
          <div key={deadline.when} className="flex items-baseline justify-between gap-4">
            <dt className="text-ink-soft">{deadline.when}</dt>
            <dd className="font-semibold tabular-nums">{formatPrice(deadline.amount)}</dd>
          </div>
        ))}
        <div className="mt-1 flex items-baseline justify-between gap-4 border-t border-gold/30 pt-2">
          <dt className="font-semibold text-foreground">Total à réunir</dt>
          <dd className="text-base font-semibold tabular-nums">{formatPrice(total)}</dd>
        </div>
      </dl>
      {carrying > 0 ? (
        <p className="mt-1 text-xs leading-relaxed text-ink-soft">
          Portage non compris : {formatPrice(carrying)} sur {plan.carryMonths} mois.
        </p>
      ) : null}
      <p className="mt-2 text-xs leading-relaxed text-ink-soft">
        {hypotheses.regime?.kind === "notarial"
          ? null
          : "Aucune condition suspensive de prêt : le prix est dû même si le crédit est refusé. "}
        Détail dans « Trésorerie à prévoir », plus bas.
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
      <p className="text-sm text-ink-soft">
        {labelsOf(hypotheses).planner.cashIntro(formatPrice(plan.maxBid))}
      </p>
      <ol className="mt-4 space-y-3">
        {steps.map((step) => (
          <li
            key={`${step.when}-${step.label}`}
            className="grid gap-1 sm:grid-cols-[8.5rem_1fr_auto] sm:gap-4"
          >
            <span className="text-xs font-semibold text-gold-text">{step.when}</span>
            <span className="text-sm">
              <span className="font-semibold text-foreground">
                {terms[step.label] ? (
                  <Terme terme={terms[step.label]}>{step.label}</Terme>
                ) : (
                  step.label
                )}
              </span>
              <span className="block text-ink-soft">{step.detail}</span>
            </span>
            <span className="text-sm font-semibold tabular-nums sm:text-right">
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
    <section aria-labelledby="ceiling-checklist-title" className="mt-8">
      <h3 id="ceiling-checklist-title" className="text-lg font-semibold text-brand-navy">
        {regimeLabels.planner.checklistTitle}
      </h3>
      <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-soft">
        {items.map((item) => (
          <li key={item.key}>{item.content}</li>
        ))}
      </ul>
    </section>
  );
}
