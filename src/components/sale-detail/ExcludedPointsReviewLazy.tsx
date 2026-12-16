"use client";

import dynamic from "next/dynamic";
import { useInvestorProfile } from "@/hooks/use-investor-profile";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { AuctionSale } from "@/lib/types";

// Le bilan et ses règles : chargés à la demande, seul un compte qui a coché des points les affiche
// (budget de JavaScript client de la fiche, voir `check-build-budgets.mjs`).
const ExcludedPointsReview = dynamic(
  () => import("./ExcludedPointsReview").then((module) => module.ExcludedPointsReview),
  { loading: () => null },
);

/**
 * Le bilan « Mes points à écarter » de la fiche : seulement pour un compte connecté qui a l'offre
 * Analyse (fiche complète, hors annonce exemple) et au moins un point enregistré. Sinon, ou si le
 * profil n'a pas pu être lu, rien : ni bloc, ni accroche. Le profil est celui que la fiche lit
 * déjà pour le plafond (même requête).
 */
export function ExcludedPointsReviewLazy({
  access,
  publicDemo,
  userId,
  sale,
  dateBlocked,
}: {
  access: SaleAccessMode;
  publicDemo: boolean;
  userId: string | undefined;
  sale: AuctionSale;
  dateBlocked: boolean;
}) {
  const { profile } = useInvestorProfile(userId);
  const points = profile?.excludedPoints ?? [];
  if (access !== "analysis" || publicDemo || !userId || !points.length) return null;
  return <ExcludedPointsReview points={points} sale={sale} dateBlocked={dateBlocked} />;
}
