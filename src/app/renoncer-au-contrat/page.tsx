import type { Metadata } from "next";
import { WithdrawalPage } from "./withdrawal-page";

export const metadata: Metadata = {
  title: "Renoncer au contrat",
  description:
    "Exercer en ligne son droit de rétractation d’un abonnement Analyse ou d’un achat à l’unité.",
  robots: { index: false, follow: false },
};

/** Page publique : sans connexion, elle explique comment se connecter ou écrire ; connectée, le formulaire. */
export default function Page() {
  return <WithdrawalPage />;
}
