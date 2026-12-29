import type { ReactNode } from "react";
import { HomePainting } from "@/components/home/HomePainting";
import { cn } from "@/lib/utils";

/**
 * La connexion et ses suites (mot de passe, confirmation d'adresse) : la clé tendue sur un champ
 * bordeaux à gauche, le formulaire à droite. Sur un téléphone, le champ n'est plus qu'un bandeau
 * au-dessus du formulaire.
 */
export function AuthPage({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  return (
    <main
      id="contenu"
      data-flush-footer
      className="grid text-foreground lg:grid-cols-[minmax(0,1.12fr)_minmax(0,0.88fr)]"
    >
      <section
        data-under-header
        className="on-dark relative flex min-h-75 flex-col overflow-hidden bg-brand-navy-soft px-(--page-gutter) pt-27 lg:min-h-[min(100svh,60rem)] lg:pt-34 lg:pr-16"
      >
        {aside}
        <div aria-hidden className="pointer-events-none lg:min-h-[23vw] lg:grow" />
        {/*
         * Le haut de la peinture se fond dans le champ, de la même teinte. Sur un grand écran, le bord
         * doré de la table est coupé : la moulure du pied de page, juste dessous, en tient lieu.
         */}
        <div
          className={cn(
            "pointer-events-none absolute right-0 bottom-0 h-42 w-full mask-[linear-gradient(transparent,black_22%)] *:object-cover *:object-[72%_60%] lg:aspect-[2000/858] lg:h-auto lg:translate-y-[13.5%]",
            aside ? "lg:w-[118%]" : "lg:w-[150%]",
          )}
        >
          <HomePainting name="08-cle" alt="" sizes="(min-width: 1024px) 70vw, 100vw" eager />
        </div>
      </section>
      <section className="flex flex-col px-(--page-gutter) pt-7 pb-16 lg:pt-36 lg:pl-18">
        {children}
      </section>
    </main>
  );
}

/** La phrase du champ bordeaux ; ce qui l'explique ne se lit que sur un grand écran. */
export function AuthAside({
  title,
  testId,
  children,
}: {
  title: string;
  testId?: string;
  children?: ReactNode;
}) {
  return (
    <div data-testid={testId} className="relative z-10">
      <p className="figure max-w-[9em] text-[clamp(40px,7.1vw,102px)] leading-[0.96] text-balance max-lg:max-w-none">
        {title}
      </p>
      {children ? (
        <div className="mt-7 max-w-[60ch] leading-relaxed text-ink-soft max-lg:hidden">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** Le trait et les grands caractères d'un champ à remplir ; l'erreur passe le trait au rouge. */
export const AUTH_INPUT =
  "figure min-h-13 w-full min-w-0 border-b-2 border-brand-navy bg-transparent text-[1.625rem]! leading-none! placeholder:text-ink-soft/70 hover:border-gold-text focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold-soft aria-invalid:border-danger lg:min-h-14 lg:text-[1.75rem]!";

/** Un champ et son nom. */
export function AuthField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="block text-note font-semibold">{label}</span>
      {children}
    </label>
  );
}
