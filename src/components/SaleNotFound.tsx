import Link from "next/link";
import { SaleSearchForm } from "@/components/SaleSearchForm";
import { StatusPage } from "@/components/StatusPage";
import { buttonClasses } from "@/components/ui/primitives";

/**
 * « Annonce introuvable » : rendue par `app/sales/[id]/not-found.tsx` (identifiant inconnu côté
 * serveur, vraie 404) et par la fiche quand la vente disparaît côté navigateur. Le `h1` reprend le
 * titre de l'onglet (« Annonce introuvable », `generateMetadata`).
 */
export function SaleNotFoundComponent() {
  return (
    <StatusPage
      note="Erreur 404"
      title="Annonce introuvable"
      description="Cette vente n’existe plus ou a été retirée. Elle peut avoir été adjugée ou supprimée par la source. Cherchez une autre vente par ville, département ou région."
      actions={
        <>
          <Link href="/sales" className={buttonClasses({ variant: "primary", size: "lg" })}>
            Voir les ventes
          </Link>
          <Link href="/tribunaux" className={buttonClasses({ size: "lg" })}>
            Ventes par tribunal
          </Link>
          <Link href="/" className={buttonClasses({ size: "lg" })}>
            Retour à l’accueil
          </Link>
        </>
      }
    >
      <SaleSearchForm />
    </StatusPage>
  );
}
