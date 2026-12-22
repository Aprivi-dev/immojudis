import { useEffect, useRef, useState } from "react";
import { fetchComparedDetails, fetchComparedMarketBand } from "@/lib/search/comparison-facts";
import type { ComparisonFacts, ComparisonViewer, FactRead } from "@/lib/search/comparison-rows";
import { fetchPepiteSaleIds } from "@/lib/search/pepite-filter";
import type { ComparedSale } from "@/lib/search/sale-comparison";

const PENDING = { data: undefined, isError: false };
/** La liste des pépites se lit une fois pour toutes les ventes. */
const ONE_LIST = ["pepites"];

/**
 * Les faits lus à l'ouverture du comparateur, une lecture par vente et par fait : une panne ne touche que
 * ses cases. Les visites et l'enchère plafond ne sont demandées que pour un compte, avec ses
 * lecteurs (`use-comparison-account.ts`) : une page partagée n'a pas de quoi les lire. Aucune de ces
 * lectures ne débloque une vente.
 */
export function useComparisonFacts(
  sales: readonly ComparedSale[],
  viewer: ComparisonViewer,
): ComparisonFacts {
  const ids = sales.map(({ id }) => id);
  const account = viewer.kind === "account" ? viewer : null;
  return {
    details: useReads(ids, fetchComparedDetails),
    bands: useReads(ids, fetchComparedMarketBand),
    visits: useReads(ids, account && account.readVisits),
    ceilings: useReads(ids, account && account.readCeiling),
    pepiteIds: useReads(ONE_LIST, readPepiteIds)[0],
  };
}

const readPepiteIds = () => fetchPepiteSaleIds();

/**
 * Une lecture par clé, gardée tant que le tableau est ouvert ; `read` nul : rien n'est demandé. Seul
 * s'affiche ce qu'a rendu le `read` en cours : au changement de compte, les cases se vident aussitôt.
 * `useQueries` ferait la même chose, mais son module serait recopié dans presque toutes les pages
 * (mesuré : environ 135 Ko de JavaScript au total).
 */
function useReads<T>(
  keys: readonly string[],
  read: ((key: string) => Promise<T>) | null,
): FactRead<T>[] {
  type Reader = NonNullable<typeof read>;
  const [reads, setReads] = useState<Record<string, FactRead<T> & { by: Reader }>>({});
  // Lecture lancée pour chaque clé : retirer une vente ne relit pas les autres.
  const started = useRef(new Map<string, Reader>());
  useEffect(() => {
    if (!read) return;
    for (const key of keys) {
      if (started.current.get(key) === read) continue;
      started.current.set(key, read);
      const settle = (result: FactRead<T>) => {
        if (started.current.get(key) === read) {
          setReads((current) => ({ ...current, [key]: { ...result, by: read } }));
        }
      };
      read(key).then(
        (data) => settle({ data, isError: false }),
        () => settle({ data: undefined, isError: true }),
      );
    }
  }, [keys, read]);
  return keys.map((key) => (read && reads[key]?.by === read ? reads[key] : PENDING));
}
