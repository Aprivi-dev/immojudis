import Link from "next/link";
import { BrandMark } from "@/components/BrandMark";
import { SaleSearchForm } from "@/components/SaleSearchForm";
import { Card, Eyebrow, buttonClasses } from "@/components/ui/primitives";

/**
 * « Annonce introuvable » : rendue par `app/sales/[id]/not-found.tsx` (identifiant inconnu côté
 * serveur, vraie 404) et par la fiche quand la vente disparaît côté navigateur. Le `h1` reprend le
 * titre de l'onglet (« Annonce introuvable », `generateMetadata`) : repasse design n° 46.
 */
export function SaleNotFoundComponent() {
  return (
    <main id="contenu" className="mx-auto w-full max-w-2xl px-4 py-16 sm:px-6 sm:py-24">
      <Card className="text-center sm:!p-10">
        <BrandMark decorative className="mx-auto h-14 w-14" />
        <Eyebrow className="mt-5">Erreur 404</Eyebrow>
        <h1 className="mt-3 font-display text-4xl font-semibold sm:text-5xl">
          Annonce introuvable
        </h1>
        <p className="mx-auto mt-3 max-w-md text-ink-soft">
          Cette vente n’existe plus ou a été retirée. Elle peut avoir été adjugée ou supprimée par
          la source. Cherchez une autre vente par ville, département ou région.
        </p>
        <SaleSearchForm />
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/sales" className={buttonClasses({ variant: "primary" })}>
            Voir les ventes
          </Link>
          <Link href="/tribunaux" className={buttonClasses()}>
            Ventes par tribunal
          </Link>
          <Link href="/" className={buttonClasses()}>
            Retour à l’accueil
          </Link>
        </div>
      </Card>
    </main>
  );
}
