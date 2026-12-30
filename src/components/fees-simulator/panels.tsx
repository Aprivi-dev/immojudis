import Link from "next/link";
import type { ReactNode } from "react";
import { HomePainting } from "@/components/home/HomePainting";
import { buttonClasses } from "@/components/ui/primitives";

/**
 * Les deux moitiés du simulateur, posées par la grille de `FeesSimulator` : la saisie à gauche sous
 * le choix du calcul, le résultat à droite sur toute la hauteur.
 */

export function SimulatorForm({
  id,
  title,
  label,
  children,
}: {
  /** Identifiant du titre, qui nomme la section. */
  id: string;
  title: string;
  /** Nom du formulaire. */
  label: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="min-w-0 px-(--page-gutter) pt-8 pb-12 lg:pt-10 lg:pr-[5vw] lg:pb-16"
    >
      <h2 id={id} className="title-row">
        {title}
      </h2>
      <form className="mt-2" onSubmit={(event) => event.preventDefault()} aria-label={label}>
        {children}
      </form>
    </section>
  );
}

export function SimulatorResult({
  id,
  label,
  result,
  isAmount = true,
  before,
  children,
}: {
  /** Identifiant du titre qui nomme la section ; chaque calcul pose ce titre à sa place. */
  id: string;
  label: string;
  result: string;
  /** Faux quand rien n'est encore calculé : `result` est alors une phrase. */
  isAmount?: boolean;
  before?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="on-dark flex min-w-0 flex-col bg-brand-navy-soft px-(--page-gutter) pt-12 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:pt-32 lg:pl-[5vw]"
    >
      <div className="@container">
        {before}
        <p className="title-row">{label}</p>
        <p
          aria-live="polite"
          aria-atomic="true"
          className={isAmount ? "figure mt-3 whitespace-nowrap" : "title-section mt-3"}
          // Un chiffre de Cormorant occupe 0,42 em : le montant tient toujours sur une ligne.
          style={
            isAmount
              ? { fontSize: `min(7rem, ${Math.floor(100 / (result.length * 0.42))}cqw)` }
              : undefined
          }
        >
          {result}
        </p>
        {children}
      </div>
      <div className="relative mt-auto -mr-(--page-gutter) h-80 overflow-hidden lg:h-[29rem]">
        <div className="absolute right-0 -bottom-[12%] aspect-592/674 h-[118%] [mask-image:linear-gradient(90deg,transparent,#000_16%)]">
          <HomePainting name="balance-pesee" alt="" sizes="(min-width: 1024px) 30rem, 20rem" />
        </div>
      </div>
    </section>
  );
}

/** Phrase sous le résultat : ce qu'il contient, ou ce qu'il manque pour le calculer. */
export function ResultNote({ children }: { children: ReactNode }) {
  return <p className="mt-4 max-w-[52ch] text-lg leading-relaxed text-pretty">{children}</p>;
}

/** Une règle à connaître avec ce résultat, entre deux filets. */
export function ResultRule({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mt-9 border-y border-rule py-6 leading-relaxed">
      <p className="title-row mb-3">{title}</p>
      {children}
    </div>
  );
}

/** L’action de fin de résultat, la même pour les trois calculs. */
export function SalesLink() {
  return (
    <Link
      href="/sales"
      className={buttonClasses({ variant: "primary", size: "lg", className: "mt-7" })}
    >
      Voir les ventes
    </Link>
  );
}
