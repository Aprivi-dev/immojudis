import Link from "next/link";
import { DepartmentAlertProposal } from "@/components/DepartmentAlertProposalLazy";
import { buttonClasses } from "@/components/ui/primitives";

export function ResourcesNextStep() {
  return (
    <div className="on-dark grid gap-x-22 gap-y-14 bg-ink-black px-(--page-gutter) py-16 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)] lg:py-26">
      <section aria-labelledby="next-step-title">
        <h2 id="next-step-title" className="title-section">
          Un dossier en vue ?<br />
          Prenez le temps de l’analyser.
        </h2>
        <p className="mt-6 mb-8 max-w-[54ch] leading-relaxed text-ink-soft">
          Retrouvez les annonces référencées, leurs documents disponibles et les points à vérifier
          avant de vous engager.
        </p>
        <Link href="/sales" className={buttonClasses({ variant: "primary", size: "lg" })}>
          Explorer les ventes
        </Link>
      </section>
      <DepartmentAlertProposal />
    </div>
  );
}
