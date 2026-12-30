import Link from "next/link";
import { DepartmentAlertProposal } from "@/components/DepartmentAlertProposalLazy";
import { buttonClasses } from "@/components/ui/primitives";

export function ResourcesNextStep() {
  return (
    <div className="on-dark grid gap-x-22 gap-y-12 bg-ink-black px-(--page-gutter) py-12 lg:grid-cols-[minmax(0,0.5fr)_minmax(0,1fr)] lg:py-16">
      <section aria-labelledby="next-step-title">
        <h2 id="next-step-title" className="title-section">
          Ventes à venir
        </h2>
        <Link
          href="/sales"
          className={buttonClasses({ variant: "primary", size: "lg", className: "mt-6" })}
        >
          Voir les ventes
        </Link>
      </section>
      <DepartmentAlertProposal />
    </div>
  );
}
