import { estimateWorksBudget, WORKS_SCENARIOS, type WorksScenarioKey } from "@/lib/profitability";
import { formatPrice, formatPricePerM2, formatSurface } from "@/lib/format";

const fmt = (value: number) => formatPrice(Math.round(value || 0));
const ppm2 = (value: number | null | undefined) => formatPricePerM2(value);

export function WorksScenarioSelector({
  surface,
  works,
  selectedScenario,
  suggestedScenario,
  suggestionReason,
  onSelect,
}: {
  surface: number;
  works: number;
  selectedScenario: WorksScenarioKey | null;
  /** `undefined`: no suggestion; `null`: the property can be taken as is. */
  suggestedScenario?: WorksScenarioKey | null;
  suggestionReason?: string;
  onSelect: (scenario: WorksScenarioKey | null) => void;
}) {
  const noWorksSelected = selectedScenario == null && works === 0;
  const selected = WORKS_SCENARIOS.find((scenario) => scenario.key === selectedScenario);
  const options: {
    key: WorksScenarioKey | null;
    label: string;
    rate: string | null;
    budget: number;
    checked: boolean;
  }[] = [
    { key: null, label: "Aucun travaux", rate: null, budget: 0, checked: noWorksSelected },
    ...WORKS_SCENARIOS.map((scenario) => ({
      key: scenario.key,
      label: scenario.label,
      rate: ppm2(scenario.pricePerM2),
      budget: estimateWorksBudget(surface, scenario.key),
      checked: scenario.key === selectedScenario,
    })),
  ];

  return (
    <div className="@container">
      <h4 className="text-lg font-semibold">Quels travaux prévoyez-vous ?</h4>
      <p className="mt-1 max-w-[78ch] leading-relaxed text-ink-soft">
        Budget estimé sur les {formatSurface(surface)} du bien (surface × prix moyen au m²). Aucun
        montant n’est retenu tant que vous n’avez pas choisi.
        {suggestionReason ? ` ${suggestionReason}` : ""}
      </p>

      <div
        className="mt-5 grid border-b border-rule @md:grid-cols-2 @2xl:grid-cols-4"
        role="radiogroup"
        aria-label="Étendue estimée des travaux"
      >
        {options.map((option) => (
          <button
            key={option.key ?? "none"}
            type="button"
            role="radio"
            aria-checked={option.checked}
            onClick={() => onSelect(option.key)}
            className="group flex min-h-11 cursor-pointer flex-col items-start gap-1 border-t border-rule py-4 pr-4 text-left"
          >
            <span className="point-tab min-h-0" aria-checked={option.checked}>
              {option.label}
            </span>
            <span className="figure text-[2rem] group-aria-checked:text-gold-text">
              {fmt(option.budget)}
            </span>
            {option.rate ? <span className="text-[15px] text-ink-soft">{option.rate}</span> : null}
            {option.checked || suggestedScenario === option.key ? (
              <span className="text-[15px] font-semibold text-gold-text">
                {option.checked ? "Retenu" : "Suggéré"}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      {/* Le détail du seul scénario retenu : quatre descriptions côte à côte allongeaient la fiche. */}
      {selected || noWorksSelected ? (
        <p className="mt-4 max-w-[78ch] leading-relaxed text-ink-soft">
          {selected
            ? `${selected.summary} ${selected.scope}`
            : "Le bien est repris en l’état, sans budget de rénovation."}
        </p>
      ) : null}
    </div>
  );
}
