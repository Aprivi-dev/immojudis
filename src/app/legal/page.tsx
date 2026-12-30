import type { Metadata } from "next";
import { LegalDocument } from "@/components/reading/LegalDocument";
import { pageMetadata } from "@/lib/page-metadata";
import { LegalPage } from "@/routes/legal";

export const metadata: Metadata = pageMetadata({
  path: "/legal",
  title: "Mentions légales",
  description:
    "Mentions légales d’Immojudis : éditeur et responsable de publication, hébergement, objet du service et propriété intellectuelle.",
});

/** Les parties du document, dans son ordre, pour le sommaire. */
const PARTS = [
  { id: "editeur", title: "Éditeur et responsable de publication" },
  { id: "hebergement", title: "Hébergement" },
  { id: "objet", title: "Objet du service et sources" },
  { id: "estimations", title: "Estimations, rapports et responsabilité" },
  { id: "donnees-publiques", title: "Données publiques réutilisées" },
  { id: "avocats", title: "Mise en relation avec un avocat" },
  { id: "propriete-intellectuelle", title: "Propriété intellectuelle et réutilisation" },
  { id: "documents", title: "Documents contractuels et données personnelles" },
] as const;

export default function Page() {
  return (
    <LegalDocument parts={PARTS}>
      <LegalPage />
    </LegalDocument>
  );
}
