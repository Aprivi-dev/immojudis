import type { Metadata } from "next";
import Link from "next/link";
import { FeesSimulator } from "@/components/fees-simulator/FeesSimulator";
import { formatScaleDate } from "@/components/fees-simulator/scale-date";
import { Breadcrumb } from "@/components/Breadcrumb";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { buttonClasses } from "@/components/ui/primitives";
import { DepartmentAlertProposal } from "@/components/DepartmentAlertProposalLazy";
import { ceilingAccessTextFromEnv } from "@/lib/fee-regime.server";
import { loginPathWithRedirect } from "@/lib/navigation";
import { pageMetadata } from "@/lib/page-metadata";
import { EMOLUMENT_SCALE_DATE, EMOLUMENT_SCALE_REFERENCE } from "@/lib/profitability";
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
            <h1 className="title-page mt-5 text-[clamp(41px,5.4vw,86px)]">
              Combien coûte vraiment un bien adjugé&nbsp;?
            </h1>
            <p className="mt-6 text-lg leading-relaxed text-pretty">
              Saisissez vos hypothèses : le coût total se met à jour en direct.
            </p>
          </>
        }
        surenchereReminder={getSurenchereReminder()}
      />

      <div className="grid gap-x-20 gap-y-14 px-(--page-gutter) py-14 lg:grid-cols-2 lg:py-24">
        <section aria-labelledby="suites">
          <h2 id="suites" className="title-section">
            Et ensuite&nbsp;?
          </h2>
          <p className="mt-6 max-w-[56ch] text-lg leading-relaxed text-pretty">
            Vous connaissez maintenant les frais. Le plafond fait le chemin inverse sur une vraie
            vente : il part de la valeur estimée du bien et calcule, selon vos hypothèses, l’enchère
            à ne pas dépasser. {ceilingAccessTextFromEnv()}
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link href="/sales" className={buttonClasses({ variant: "primary", size: "lg" })}>
              Trouver une vente
            </Link>
            <Link href="/annonce-exemple" className={buttonClasses({ size: "lg" })}>
              Essayer l’enchère plafond sur un exemple
            </Link>
            <Link
              href={loginPathWithRedirect("/sales", { reason: "simulateur" })}
              className={buttonClasses({ size: "lg" })}
            >
              Créer mon compte gratuit
            </Link>
          </div>
        </section>
        <section aria-labelledby="inclus" className="max-w-[68ch] leading-relaxed text-ink-soft">
          <h2 id="inclus" className="title-row mb-5 text-brand-navy">
            Ce qui est inclus
          </h2>
          <p>
            Le prix d’adjudication n’est qu’une partie de la dépense. S’y ajoutent les émoluments
            proportionnels de vente (répartis entre l’avocat poursuivant et l’avocat de
            l’adjudicataire), les droits de mutation, les frais préalables de la procédure, les
            honoraires de votre avocat et, le cas échéant, les travaux. Vous pouvez aussi partir de
            votre budget pour trouver le prix d’adjudication maximal, ou calculer une surenchère du
            dixième.
          </p>
          <p className="mt-6 border-t border-rule pt-6">
            <strong className="font-semibold text-brand-navy">
              {`Barème au ${formatScaleDate(EMOLUMENT_SCALE_DATE)}`}
            </strong>{" "}
            ({EMOLUMENT_SCALE_REFERENCE})
          </p>
          <p className="mt-2">
            Estimation indicative : les frais préalables réels figurent dans le cahier des
            conditions de vente&nbsp;; faites vérifier le montant par l’avocat.
          </p>
        </section>
      </div>

      <DepartmentAlertProposal className="border-t border-rule px-(--page-gutter) py-14 lg:py-24" />
    </main>
  );
}
