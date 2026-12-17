"use client";

import dynamic from "next/dynamic";
import { useEffect } from "react";
import { useInvestorProfile } from "@/hooks/use-investor-profile";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { AuctionSale } from "@/lib/types";

/**
 * Le module du bilan, chargé par un seul `import()` : le préchargement et `dynamic` passent par lui
 * (deux `import()` feraient copier le module dans deux fichiers).
 */
const loadReview = () => import("./ExcludedPointsReview");

function NoReview() {
  return null;
}

// Le bilan et ses règles : chargés à la demande, seul un compte qui a coché des points les affiche
// (budget de JavaScript client de la fiche, voir `check-build-budgets.mjs`). Si le module ne se
// télécharge pas (réseau coupé), le bloc n'est pas affiché : le reste de la fiche ne bouge pas.
const ExcludedPointsReview = dynamic(
  () =>
    loadReview().then(
      (module) => module.ExcludedPointsReview,
      () => NoReview,
    ),
  { loading: () => null },
);

/**
 * Le bilan « Mes points à écarter » de la fiche : seulement pour un compte connecté qui a l'offre
 * Analyse (fiche complète, hors annonce exemple) et au moins un point enregistré. Sinon, ou si le
 * profil n'a pas pu être lu, rien : ni bloc, ni accroche. Le profil est celui que la fiche lit
 * déjà pour le plafond (même requête). Le module du bilan se télécharge dès que le compte y a droit,
 * pendant la lecture du profil, pour que le bloc arrive avec lui.
 */
export function ExcludedPointsReviewLazy({
  access,
  publicDemo,
  userId,
  sale,
  dateBlocked,
  occupancyBlocked,
}: {
  access: SaleAccessMode;
  publicDemo: boolean;
  userId: string | undefined;
  sale: AuctionSale;
  dateBlocked: boolean;
  occupancyBlocked: boolean;
}) {
  const { profile } = useInvestorProfile(userId);
  const eligible = access === "analysis" && !publicDemo && Boolean(userId);
  useEffect(() => {
    // Un échec ici est sans conséquence : l'affichage du bloc refait la demande.
    if (eligible) void loadReview().catch(() => undefined);
  }, [eligible]);
  const points = profile?.excludedPoints ?? [];
  if (!eligible || !points.length) return null;
  return (
    <ExcludedPointsReview
      points={points}
      sale={sale}
      dateBlocked={dateBlocked}
      occupancyBlocked={occupancyBlocked}
    />
  );
}
