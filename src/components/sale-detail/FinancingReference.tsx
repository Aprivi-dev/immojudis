import { formatPrice } from "@/lib/format";

/**
 * Repère de la barre collante pendant la lecture de « Travaux et financement » : les
 * montants que cette section fait varier (travaux retenus, mensualité), à la place du plafond.
 * `null` tant qu'aucun des deux n'est connu : la barre garde alors le plafond.
 */
export function financingReference(works: number | null, monthlyPayment: number | null) {
  if (works == null && monthlyPayment == null) return null;
  return (
    <div className="flex flex-wrap gap-x-7" data-testid="financing-reference">
      <span>Votre projet</span>
      {works != null ? (
        <span>
          Travaux retenus : <b>{formatPrice(Math.round(works))}</b>
        </span>
      ) : null}
      {monthlyPayment != null ? (
        <span>
          Mensualité estimée : <b>{formatPrice(Math.round(monthlyPayment))}</b> par mois
        </span>
      ) : null}
    </div>
  );
}
