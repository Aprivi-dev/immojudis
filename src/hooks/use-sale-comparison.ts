import { useCallback, useEffect, useState } from "react";
import {
  MAX_COMPARED_SALES,
  toComparedSale,
  toggleComparedSale,
  type SaleToCompare,
  type SelectedSale,
} from "@/lib/search/sale-comparison";
import { hasPointsEvaluated, pointsToVerify } from "@/lib/search/points-to-verify";
import { saleClosesAt } from "@/lib/sale-window";

const EMPTY_SELECTION: SelectedSale[] = [];

export function useSaleComparison(scope: string | null) {
  const [selection, setSelection] = useState<{ scope: string | null; items: SelectedSale[] }>({
    scope,
    items: [],
  });

  // Guard the render as well as clearing state: no previous account's selection
  // is shown during an authentication or entitlement transition.
  const items = scope != null && selection.scope === scope ? selection.items : EMPTY_SELECTION;
  useEffect(() => {
    setSelection((current) => (current.scope === scope ? current : { scope, items: [] }));
  }, [scope]);

  const toggle = useCallback(
    (sale: SaleToCompare) => {
      if (scope == null) return;
      const selected: SelectedSale = {
        ...toComparedSale(sale, saleClosesAt(sale)),
        // L'aperçu d'un visiteur ne porte pas l'occupation : elle n'est alors pas comptée.
        pointsToVerify: hasPointsEvaluated(sale)
          ? pointsToVerify(sale, { occupancyVisible: true }).map(({ key }) => key)
          : undefined,
      };
      setSelection((current) => ({
        scope,
        items: toggleComparedSale(current.scope === scope ? current.items : [], selected),
      }));
    },
    [scope],
  );
  const remove = useCallback(
    (saleId: string) => {
      setSelection((current) => ({
        scope,
        items: current.scope === scope ? current.items.filter((item) => item.id !== saleId) : [],
      }));
    },
    [scope],
  );
  const clear = useCallback(() => setSelection({ scope, items: [] }), [scope]);
  const replace = useCallback(
    (items: SelectedSale[]) =>
      setSelection({
        scope,
        items: items.slice(0, MAX_COMPARED_SALES),
      }),
    [scope],
  );

  return { items, toggle, remove, clear, replace };
}
