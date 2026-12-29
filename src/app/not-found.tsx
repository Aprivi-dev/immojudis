import type { Metadata } from "next";
import Link from "next/link";
import { SaleSearchForm } from "@/components/SaleSearchForm";
import { StatusPage } from "@/components/StatusPage";
import { buttonClasses } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "Page introuvable" };

export default function NotFound() {
  return (
    <StatusPage
      note="Erreur 404"
      title="Page introuvable"
      description="La page demandée n’existe pas ou a été déplacée. Cherchez une vente par ville, département ou région, ou revenez à l’accueil."
      actions={
        <>
          <Link href="/sales" className={buttonClasses({ variant: "primary", size: "lg" })}>
            Voir les ventes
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
