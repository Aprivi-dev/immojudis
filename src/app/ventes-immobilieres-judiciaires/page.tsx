import type { Metadata } from "next";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { pageMetadata } from "@/lib/page-metadata";
import { ResourcesPage } from "./resources-guide";

// Page pilier : le titre est posé tel quel (sans le suffixe du modèle du layout) et tient en
// 60 caractères au plus. Il porte l'expression exacte « ventes aux enchères judiciaires
// immobilières » (décision du propriétaire du 29/11/2026), reprise en tête du h1.
const title = "Ventes aux enchères judiciaires immobilières : le guide";
const description =
  "Le guide des enchères judiciaires au tribunal : trouver une vente judiciaire immobilière, procédure, frais, risques et méthode d’analyse avant d’enchérir.";

export const metadata: Metadata = pageMetadata({
  path: "/ventes-immobilieres-judiciaires",
  title: { absolute: title },
  description,
});

export default function Page() {
  return (
    <>
      <BreadcrumbJsonLd
        trail={[
          { name: "Ventes immobilières judiciaires", path: "/ventes-immobilieres-judiciaires" },
        ]}
      />
      <ResourcesPage />
    </>
  );
}
