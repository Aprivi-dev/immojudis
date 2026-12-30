import Link from "next/link";
import { SaleStepLink } from "@/components/sale-detail/SaleStepLink";
import { formatStartingPrice, propertyTypeLabel } from "@/lib/format";
import { saleDetailPath } from "@/lib/navigation";
import type { SaleHearing, SaleHearingEntry } from "@/lib/sale-hearing";

function entryLabel(entry: SaleHearingEntry): string {
  return `${propertyTypeLabel(entry.propertyType)} · ${entry.city || "Commune à confirmer"}`;
}

function StepLink({
  entry,
  direction,
}: {
  entry: SaleHearingEntry | undefined;
  direction: "previous" | "next";
}) {
  const label = direction === "previous" ? "Vente précédente" : "Vente suivante";
  return (
    <SaleStepLink
      direction={direction}
      target={
        entry && {
          href: saleDetailPath(entry.id),
          label: `${label} de l’audience : ${entryLabel(entry)}`,
        }
      }
      className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-line"
      linkClassName="text-brand-navy hover:border-brand-navy"
    />
  );
}

/**
 * Les autres ventes de la même audience (même tribunal, même jour) : la vente précédente, la suivante, et
 * la liste, repliée. Le tribunal et la date sont ceux de la fiche, dits juste dessous. Rendu par le
 * serveur avec la page de la fiche (aucun état, aucun JavaScript propre dans le navigateur) et posé dans
 * les vues par `SaleHearingSlot`.
 */
export function SaleHearingNav({ hearing }: { hearing: SaleHearing }) {
  const { sales, index } = hearing;
  return (
    <nav
      aria-label="Ventes de la même audience"
      data-testid="sale-hearing-nav"
      className="flex items-start justify-between gap-6 border-t border-rule py-2"
    >
      <details className="min-w-0 flex-1">
        <summary className="inline-flex min-h-11 cursor-pointer items-center font-semibold">
          Les {sales.length} ventes de cette audience
        </summary>
        <ol className="divide-y divide-rule border-y border-rule">
          {sales.map((entry, position) => {
            const row = (
              <>
                <span className="min-w-0">
                  <span className="font-semibold">{entryLabel(entry)}</span>
                  <span className="block text-ink-soft">
                    {entry.time ? `à ${entry.time}` : "heure à confirmer"}
                  </span>
                </span>
                <span className="tabular-nums">
                  <span className="text-ink-soft">Mise à prix </span>
                  <span className="font-semibold">
                    {formatStartingPrice(entry.startingPriceEur)}
                  </span>
                </span>
              </>
            );
            const rowClass =
              "grid min-h-11 gap-1 py-3 sm:grid-cols-[1fr_auto] sm:items-baseline sm:gap-4";
            return (
              <li key={entry.id}>
                {position === index ? (
                  <span className={rowClass} aria-current="page">
                    {row}
                    <span className="text-sm font-semibold text-gold-text sm:col-span-2">
                      Vous êtes ici
                    </span>
                  </span>
                ) : (
                  <Link
                    href={saleDetailPath(entry.id)}
                    className={`${rowClass} underline-offset-4 hover:underline`}
                  >
                    {row}
                  </Link>
                )}
              </li>
            );
          })}
        </ol>
      </details>
      <div className="flex items-center gap-2">
        <StepLink entry={sales[index - 1]} direction="previous" />
        <span className="text-sm font-semibold tabular-nums text-foreground">
          {index + 1} / {sales.length}
        </span>
        <StepLink entry={sales[index + 1]} direction="next" />
      </div>
    </nav>
  );
}
