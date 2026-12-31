import Link from "next/link";
import { Notice } from "@/components/ui/primitives";

/**
 * Bandeau de la fiche juste après le déblocage automatique (`sale-auto-unlock.ts`) : ce qui s'est
 * passé et pourquoi, quand le déblocage est rendu, et ce qui est enregistré. Chargé à la demande :
 * la plupart des fiches ne l'affichent jamais, et le premier JavaScript de la fiche a un plafond
 * (`scripts/check-build-budgets.mjs`).
 */
export function SaleAutoUnlockNotice() {
  // Sous la barre de navigation fixe (6 rem), comme le bandeau « Vente débloquée » de la page.
  return (
    <Notice tone="success" role="status" className="mx-auto mt-24 max-w-[1260px]">
      <p className="font-medium">L’analyse complète de cette vente est ouverte</p>
      <p>
        Votre compte gratuit comprend le déblocage d’une vente : il s’est appliqué à celle-ci, la
        première dont vous ouvrez la fiche. Il vous est rendu si la vente est retirée ou annulée
        avant d’avoir lieu (conditions générales, article 2). Le déblocage est enregistré sur votre
        compte (vente et date).{" "}
        <Link href="/privacy" className="font-semibold underline underline-offset-4">
          Politique de confidentialité
        </Link>
      </p>
    </Notice>
  );
}
