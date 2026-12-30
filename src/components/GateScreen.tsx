import type { AriaRole, ReactNode } from "react";
import { PageTitle } from "@/components/PageShell";

/** Une page que l'on n'atteint pas encore : accès vérifié, refusé, compte à compléter. */
export function GateScreen({
  title,
  description,
  role,
  children,
}: {
  title: string;
  description?: string;
  /** `alert` pour une erreur annoncée dès l'affichage. */
  role?: AriaRole;
  children: ReactNode;
}) {
  return (
    <main id="contenu" className="min-h-[80svh] px-(--page-gutter) pt-8 pb-20 lg:pt-12">
      <div role={role}>
        <PageTitle>{title}</PageTitle>
        <div className="mt-6 max-w-xl">
          {description ? (
            <p className="mb-8 text-lg leading-relaxed text-pretty">{description}</p>
          ) : null}
          <div className="flex flex-wrap gap-3">{children}</div>
        </div>
      </div>
    </main>
  );
}

/** Le temps de la vérification, sur une page qui connaît déjà son titre. */
export function GateLoading({ children }: { children: string }) {
  return (
    <main id="contenu" className="min-h-[80svh] px-(--page-gutter) pt-8 lg:pt-12">
      <p role="status" className="text-lg text-ink-soft">
        {children}
      </p>
    </main>
  );
}
