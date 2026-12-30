import type { Metadata } from "next";
import Link from "next/link";
import { FeesSimulator } from "@/components/fees-simulator/FeesSimulator";
import { Breadcrumb } from "@/components/Breadcrumb";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { SplitSection } from "@/components/SplitSection";
import { buttonClasses } from "@/components/ui/primitives";
import { DepartmentAlertProposal } from "@/components/DepartmentAlertProposalLazy";
import { ceilingAccessTextFromEnv } from "@/lib/fee-regime.server";
import { pageMetadata } from "@/lib/page-metadata";
import { getSurenchereReminder } from "@/lib/surenchere-reminder";

export const metadata: Metadata = pageMetadata({
  path: "/simulateur-frais-encheres",
  title: "Simulateur de frais d’enchères immobilières",
  description:
    "Estimez le coût total d’un bien adjugé aux enchères : émoluments, droits de mutation, frais préalables, honoraires et travaux, par département.",
});

export default function Page() {
  return (
    <>
      <BreadcrumbJsonLd
        trail={[{ name: "Simulateur de frais d’enchères", path: "/simulateur-frais-encheres" }]}
      />
      <PageContent />
    </>
  );
}

function PageContent() {
  return (
    <main id="contenu">
      <FeesSimulator
        header={
          <>
            <Breadcrumb current="Simulateur de frais" />
            <h1 className="title-page mt-4">Simulateur de frais d’enchères</h1>
          </>
        }
        surenchereReminder={getSurenchereReminder()}
      />

      <SplitSection
        id="suites"
        title="L’enchère plafond d’une vente"
        className="mx-(--page-gutter) border-t-0"
      >
        <p className="max-w-[60ch] leading-relaxed text-pretty">
          Elle fait le calcul inverse : elle part de la valeur estimée du bien et en déduit, selon
          vos hypothèses, l’enchère à ne pas dépasser. {ceilingAccessTextFromEnv()}
        </p>
        <Link href="/annonce-exemple" className={buttonClasses({ className: "mt-6" })}>
          Voir une fiche exemple
        </Link>
      </SplitSection>

      <DepartmentAlertProposal className="border-t border-rule px-(--page-gutter) py-12 lg:py-16" />
    </main>
  );
}
