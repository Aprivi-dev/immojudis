import type { Metadata } from "next";
import { WithdrawalPage } from "./withdrawal-page";

export const metadata: Metadata = {
  title: "Renoncer au contrat",
  description:
    "Exercer en ligne son droit de rétractation d’un abonnement Analyse ou d’un achat à l’unité.",
};

/**
 * Page publique et indexée (listée dans `sitemap.ts`) : sans connexion, elle explique comment se
 * connecter ou écrire ; connectée, le formulaire. Exclue de la mesure d'audience
 * (`ANALYTICS_EXCLUDED_PATHS`).
 */
export default function Page() {
  return <WithdrawalPage />;
}
