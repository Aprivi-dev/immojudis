import type { Metadata } from "next";
import { LegalDocument } from "@/components/reading/LegalDocument";
import { pageMetadata } from "@/lib/page-metadata";
import { TermsPage } from "@/routes/conditions-generales";

export const metadata: Metadata = pageMetadata({
  path: "/conditions-generales",
  title: "Conditions générales",
  description:
    "Conditions générales d’Immojudis : description des offres, commande, prix et paiement, compte, réclamations et droit applicable.",
});

/** Les parties du document, dans son ordre, pour le sommaire. */
const PARTS = [
  { id: "article-1", title: "1. Éditeur et champ d’application" },
  { id: "article-2", title: "2. Description des offres" },
  { id: "article-2-bis", title: "2 bis. Achat d’une vente à l’unité" },
  { id: "article-3", title: "3. Formation de la commande" },
  { id: "article-4", title: "4. Prix et paiement" },
  { id: "article-5", title: "5. Exécution et disponibilité" },
  { id: "article-6", title: "6. Droit de rétractation" },
  { id: "article-7", title: "7. Garantie légale de conformité" },
  { id: "article-8", title: "8. Nature des analyses et responsabilité" },
  { id: "article-9", title: "9. Compte et usages autorisés" },
  { id: "article-10", title: "10. Classement, référencement et mise en avant" },
  { id: "article-11", title: "11. Données personnelles" },
  { id: "article-12", title: "12. Réclamations, médiation et droit applicable" },
  { id: "article-13", title: "13. Fin de l’essai gratuit à l’inscription" },
  { id: "article-14", title: "14. Modification des conditions" },
] as const;

export default function Page() {
  return (
    <LegalDocument parts={PARTS}>
      <TermsPage />
    </LegalDocument>
  );
}
