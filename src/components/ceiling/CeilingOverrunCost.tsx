import type { CeilingHypotheses, CeilingPlan } from "@/lib/bid-ceiling-engine";
import { ceilingOverrunCost } from "@/lib/ceiling-overrun-cost";
import { labelsOf } from "@/lib/fee-regime-definitions";
import { formatPrice } from "@/lib/format";

/**
 * « 10 000 € d'enchère au-dessus de votre enchère plafond = X € de coût total en plus, frais et
 * portage compris », sous le plafond, avec le détail des X € à déplier. Rien quand
 * `overrunCostShown` est faux. Le texte décrit un calcul : il ne dit pas quoi enchérir.
 */
export function CeilingOverrunCost({
  hypotheses,
  plan,
}: {
  hypotheses: CeilingHypotheses;
  plan: CeilingPlan;
}) {
  const cost = ceilingOverrunCost(hypotheses, plan);
  if (!cost) return null;
  const labels = labelsOf(hypotheses);
  const bid = labels.byOffers ? "offre" : "enchère";
  const rows: Array<[label: string, amount: number]> = [
    [`${labels.planner.priceLabel} en plus`, cost.step],
    [`${labels.feesStepLabel} en plus`, cost.fees],
    ["Coût de l’argent en plus (portage)", cost.financing],
  ];
  return (
    <details data-testid="ceiling-overrun" className="mt-6 border-b border-rule">
      <summary className="ruled-link">
        <strong className="min-w-0 font-semibold">
          {formatPrice(cost.step)} d’{bid} au-dessus de votre {labels.ceilingTerm} ={" "}
          {formatPrice(cost.total)} de coût total en plus,{" "}
          {cost.financing > 0 ? "frais et portage compris" : "frais compris"}
        </strong>
      </summary>
      <dl className="grid gap-1">
        {rows
          .filter(([, amount]) => amount > 0)
          .map(([label, amount]) => (
            <div key={label} className="flex items-baseline justify-between gap-4">
              <dt className="min-w-0 text-ink-soft">{label}</dt>
              <dd className="whitespace-nowrap tabular-nums">{formatPrice(amount)}</dd>
            </div>
          ))}
        <div className="flex items-baseline justify-between gap-4 border-t border-rule pt-2 font-semibold">
          <dt className="min-w-0">Coût total en plus</dt>
          <dd className="whitespace-nowrap tabular-nums">{formatPrice(cost.total)}</dd>
        </div>
      </dl>
      <p className="mt-3 pb-6 text-[15px] leading-relaxed text-ink-soft">
        Calcul avec vos hypothèses : coût total de l’opération pour une {bid} de{" "}
        {formatPrice(plan.maxBid)}, puis de {formatPrice(plan.maxBid + cost.step)} (même calcul que
        le plafond).
      </p>
    </details>
  );
}
