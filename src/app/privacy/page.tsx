import type { Metadata } from "next";
import { LegalDocument } from "@/components/reading/LegalDocument";
import { pageMetadata } from "@/lib/page-metadata";
import { courtRegistryDailyCap } from "@/lib/information-agent/court-registry-fallback";
import { PrivacyPage } from "@/routes/privacy";

export const metadata: Metadata = pageMetadata({
  path: "/privacy",
  title: "Confidentialité",
  description:
    "Politique de confidentialité d’Immojudis : traitements de données, durées, destinataires, cookies et exercice de vos droits.",
});

/** Les parties du document, dans son ordre, pour le sommaire. */
const PARTS = [
  { id: "responsable", title: "Responsable du traitement et contact" },
  { id: "traitements", title: "Traitements, bases juridiques et durées" },
  {
    id: "professionnels",
    title:
      "Professionnels contactés par Immojudis (avocats, notaires, services de l’État, commissaires de justice, gestionnaires, organisateurs de ventes)",
  },
  { id: "personnes-citees", title: "Personnes citées dans une annonce ou visibles sur une photo" },
  {
    id: "opposition-lecture-pieces",
    title: "Votre droit de vous opposer à la lecture automatique des pièces",
  },
  { id: "donnees-obligatoires", title: "Données obligatoires et conséquences" },
  { id: "destinataires", title: "Destinataires et sous-traitants" },
  { id: "transferts", title: "Transferts hors de l’Espace économique européen" },
  { id: "cookies", title: "Cookies, stockage local et mesure d’audience" },
  { id: "decisions-automatisees", title: "Décisions automatisées et enrichissements" },
  { id: "droits", title: "Vos droits" },
  { id: "effacement", title: "Effacement du compte et exceptions" },
] as const;

export default function Page() {
  return (
    <LegalDocument parts={PARTS}>
      <PrivacyPage courtRegistryDailyCap={courtRegistryDailyCap()} />
    </LegalDocument>
  );
}
