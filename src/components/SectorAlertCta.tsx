"use client";

import Link from "next/link";
import { SectorAlertForm } from "@/components/SectorAlertFormLazy";
import { buttonClasses } from "@/components/ui/primitives";
import { useAuth } from "@/hooks/use-auth";
import { alertCreationLoginPath } from "@/lib/discovery-alerts";
import type { SalesSearchUrlRecord } from "@/lib/search/search-url-state";
import { cn } from "@/lib/utils";

// La création elle-même (droits, zone, consentement) n'est chargée que pour une personne
// connectée : une page publique n'en paie pas le JavaScript pour ses visiteurs (import dynamique
// partagé : `SectorAlertFormLazy`).

const DEFAULT_TITLE = "Être prévenu des nouvelles ventes";

/**
 * « Être prévenu des nouvelles ventes » : alerte en un clic depuis une page publique
 * (département, audiences, fiche). Un visiteur passe par la connexion (motif « alerte ») et retrouve ses
 * critères sur la page de confirmation ; une personne connectée crée l'alerte ici même. L'email
 * récapitulatif est toujours un choix explicite, jamais pré-coché.
 */
export function SectorAlertCta({
  criteria,
  intro,
  title,
  className,
}: {
  criteria: SalesSearchUrlRecord;
  intro?: string;
  /** Titre du bloc, quand la page nomme le secteur. */
  title?: string;
  className?: string;
}) {
  const { user, loading } = useAuth();
  if (user && !loading) {
    return (
      <SectorAlertForm criteria={criteria} intro={intro} title={title} className={className} />
    );
  }
  return (
    <section
      aria-label={title ?? DEFAULT_TITLE}
      className={cn("grid gap-x-16 gap-y-6 lg:grid-cols-2", className)}
    >
      <h2 className="title-section">{title ?? DEFAULT_TITLE}</h2>
      <div className="grid max-w-xl content-start gap-5">
        {intro ? <p>{intro}</p> : null}
        <div>
          <Link
            href={alertCreationLoginPath(criteria)}
            rel="nofollow"
            className={buttonClasses({ variant: "primary", size: "lg" })}
          >
            Créer l’alerte
          </Link>
        </div>
        <p className="text-sm text-ink-soft">
          Compte gratuit, sans carte bancaire. L’email récapitulatif est facultatif.
        </p>
      </div>
    </section>
  );
}
