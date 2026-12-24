import { useEffect, useState } from "react";
import { OFFERS_SALE_PARAM } from "@/lib/navigation";
import { salePaymentReturnPath } from "@/lib/sale-return-path";

/**
 * La fiche d'où la personne est venue sur `/offres` (`offersPathFromSale`), gardée pendant le détour
 * par Stripe : `undefined` sans fiche, ou pour toute autre adresse. Lue après le premier rendu :
 * `/offres` est générée à l'avance, sans connaître ses paramètres.
 */
export function useOffersSaleReturn(): string | undefined {
  const [path, setPath] = useState<string>();
  useEffect(() => {
    const value = new URLSearchParams(window.location.search).get(OFFERS_SALE_PARAM);
    setPath(salePaymentReturnPath(value));
  }, []);
  return path;
}
