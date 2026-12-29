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

export const SECTOR_ALERT_LABEL = "Recevoir les nouvelles ventes de ce secteur";
const DEFAULT_TITLE = "Être prévenu des nouvelles ventes";

/**
 * « Recevoir les nouvelles ventes de ce secteur » : alerte en un clic depuis une page publique
 * (département, tribunaux). Un visiteur passe par la connexion (motif « alerte ») et retrouve ses
 * critères sur la page de confirmation ; une personne connectée crée l'alerte ici même. L'email
 * récapitulatif est toujours un choix explicite, jamais pré-coché.
 */
export function SectorAlertCta({
  criteria,
  intro,
  title,
  label = SECTOR_ALERT_LABEL,
  className,
}: {
  criteria: SalesSearchUrlRecord;
  intro?: string;
  /** Titre du bloc, quand l'alerte ne porte pas sur un secteur (par exemple un tribunal). */
  title?: string;
  /** Libellé du bouton qui crée l'alerte. */
  label?: string;
  className?: string;
}) {
  const { user, loading } = useAuth();
  if (user && !loading) {
    return (
      <SectorAlertForm
        criteria={criteria}
        intro={intro}
        title={title}
        actionLabel={label}
        className={className}
      />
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
            {label}
          </Link>
        </div>
        <p className="text-sm text-ink-soft">
          Compte gratuit, sans carte bancaire. Vous retrouvez ce secteur après la connexion ;
          l’email récapitulatif reste facultatif.
        </p>
      </div>
    </section>
  );
}
