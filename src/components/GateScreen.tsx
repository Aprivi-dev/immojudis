import type { ReactNode } from "react";
import { PageTitle } from "@/components/PageShell";

/** Une page que l'on n'atteint pas encore : accès vérifié, refusé, compte à compléter. */
export function GateScreen({
  role,
  note,
  title,
  description,
  children,
}: {
  role?: "status";
  /** L'espace concerné, en un mot. */
  note?: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <main id="contenu" className="min-h-[80svh] px-(--page-gutter) pt-10 pb-20 lg:pt-20">
      <div role={role}>
        <PageTitle>{title}</PageTitle>
        <div className="mt-8 max-w-xl lg:mt-10">
          {note ? <p className="mb-3 font-semibold text-gold-text">{note}</p> : null}
          <p className="text-lg leading-relaxed text-pretty">{description}</p>
          <div className="mt-8 flex flex-wrap gap-3">{children}</div>
        </div>
      </div>
    </main>
  );
}

/** Le temps de la vérification, sur une page qui connaît déjà son titre. */
export function GateLoading({ children }: { children: string }) {
  return (
    <main id="contenu" className="min-h-[80svh] px-(--page-gutter) pt-10 lg:pt-20">
      <p role="status" className="text-lg text-ink-soft">
        {children}
      </p>
    </main>
  );
}
