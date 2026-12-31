import { useId } from "react";
import { Notice } from "@/components/ui/primitives";
import { sheetLines, sheetWarning, type SaleSheetContents } from "@/lib/sale-sheet-contents";

/**
 * « Ce que contient cette fiche », juste au-dessus des boutons qui ouvrent la vente et rappelé avant le
 * paiement : l'avertissement quand il manque les pièces ou l'estimation, puis cinq lignes en toutes lettres.
 */
export function SaleSheetSummary({
  contents,
  items,
  heading: Heading = "h3",
}: {
  contents: SaleSheetContents;
  /** Ce que l'ouverture donne sur cette vente (`unlockedItemsText`). */
  items: string;
  heading?: "h3" | "h4";
}) {
  const titleId = useId();
  const warning = sheetWarning(contents, items);
  return (
    <div data-testid="sale-sheet-summary" className="mt-4 grid gap-4 wrap-break-word">
      {warning ? (
        <Notice tone="warning" data-testid="sale-sheet-warning" className="font-medium">
          {warning}
        </Notice>
      ) : null}
      <div>
        <Heading id={titleId} className="text-base font-semibold">
          Ce que contient cette fiche
        </Heading>
        <ul aria-labelledby={titleId} className="mt-1 divide-y divide-rule">
          {sheetLines(contents).map(({ label, value }) => (
            <li key={label} className="py-1.5 leading-relaxed">
              <span className="text-ink-soft">{label} :</span>{" "}
              <span className="font-medium">{value}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
