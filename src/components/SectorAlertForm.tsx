"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button, buttonClasses } from "@/components/ui/primitives";
import { useAuth } from "@/hooks/use-auth";
import { useCreateAlert } from "@/hooks/use-create-alert";
import { useHasAnalysisAccess } from "@/hooks/use-has-analysis-access";
import { alertCriteriaSummary } from "@/lib/alert-criteria-labels";
import { SECTOR_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/sector-alert";
import { FEES_SIMULATOR_DEPARTMENTS } from "@/components/fees-simulator/departments";
import { alertCreationPath, publicAlertCriteria } from "@/lib/discovery-alerts";
import type { SalesSearchUrlRecord } from "@/lib/search/search-url-state";
import { cn } from "@/lib/utils";

/**
 * Création d'une alerte pour un secteur (département…) depuis une page publique ou la page de
 * confirmation : les critères sont rappelés, l'email récapitulatif est une case NON cochée et la
 * création se fait en un clic. À utiliser seulement pour une personne connectée (le visiteur
 * passe par `SectorAlertCta`, puis par la connexion).
 */
export function SectorAlertForm({
  criteria,
  title = "Être prévenu des nouvelles ventes de ce secteur",
  intro,
  actionLabel = "Créer l’alerte",
  className,
}: {
  criteria: SalesSearchUrlRecord;
  title?: string;
  intro?: string;
  /** Libellé du bouton qui crée l'alerte. */
  actionLabel?: string;
  className?: string;
}) {
  const checkboxId = useId();
  const titleId = useId();
  const createdTitleRef = useRef<HTMLHeadingElement>(null);
  const { user } = useAuth();
  const hasAnalysisAccess = useHasAnalysisAccess(user?.id);
  const search = useMemo(() => publicAlertCriteria(criteria), [criteria]);
  const summary = useMemo(() => {
    const department = FEES_SIMULATOR_DEPARTMENTS.find(({ code }) => code === search.department);
    return alertCriteriaSummary({
      department: department
        ? `${department.name} (${department.code})`
        : (search.department ?? null),
      city: search.city ?? null,
      property_type: search.homeTypes?.[0] ?? null,
      max_price_eur: search.maxPrice ?? null,
      min_surface_m2: search.minSqft ?? null,
      occupancy_status: null,
      min_investment_score: null,
      max_price_per_m2: null,
      min_yield_pct: null,
      min_market_discount_pct: null,
      dpe_classes: [],
      require_house_with_land: false,
      advanced_criteria: {
        sale_type: search.saleType,
        tribunal: search.tribunal,
        pepite_only: search.pepite === true,
      },
    });
  }, [search]);
  const { createAlertFromSearch, saving } = useCreateAlert({
    returnTo: alertCreationPath(criteria),
  });
  // Jamais pré-cochée : l'email part seulement si la personne le demande.
  const [emailRecap, setEmailRecap] = useState(false);
  // L'offre Analyse reçoit un récapitulatif quotidien, l'offre gratuite un par semaine.
  const frequency = hasAnalysisAccess ? "daily" : "weekly";
  const emailConsentText = SECTOR_ALERT_EMAIL_CONSENT_TEXTS[frequency];
  const [created, setCreated] = useState(false);

  // Le panneau « Alerte créée » remplace le formulaire dont le bouton vient de disparaître : le
  // focus va à son titre, sinon il se perd sur la page.
  useEffect(() => {
    if (created) createdTitleRef.current?.focus();
  }, [created]);

  if (created) {
    return (
      <div role="status" className="grid gap-5">
        <h2 ref={createdTitleRef} tabIndex={-1} className="title-section outline-none">
          Alerte créée.
        </h2>
        <p>
          {emailRecap
            ? "Les nouvelles ventes de ce secteur arriveront aussi dans votre email récapitulatif."
            : "Les nouvelles ventes de ce secteur apparaîtront dans vos alertes."}{" "}
          Vous pouvez la modifier ou la supprimer à tout moment.
        </p>
        <div>
          <Link href="/alertes" className={buttonClasses({ variant: "primary" })}>
            Voir mes alertes
          </Link>
        </div>
      </div>
    );
  }

  async function create() {
    const result = await createAlertFromSearch(search, {
      ...(emailRecap ? { emailRecap: emailConsentText.version } : {}),
      frequency,
    });
    if (result.status === "created") setCreated(true);
  }

  return (
    <section
      aria-labelledby={titleId}
      className={cn("grid gap-x-16 gap-y-6 lg:grid-cols-2", className)}
    >
      <h2 id={titleId} className="title-section">
        {title}
      </h2>
      <div className="grid max-w-xl content-start gap-5">
        {intro ? <p>{intro}</p> : null}
        {summary.length > 0 ? (
          <ul
            aria-label="Critères de l'alerte"
            className="divide-y divide-rule border-y border-rule font-semibold"
          >
            {summary.map((criterion) => (
              <li key={criterion} className="py-2.5">
                {criterion}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex items-start gap-3">
          <input
            id={checkboxId}
            type="checkbox"
            checked={emailRecap}
            onChange={(event) => setEmailRecap(event.target.checked)}
            className="mt-1 size-5 shrink-0 accent-[var(--gold)]"
          />
          <label htmlFor={checkboxId} className="min-h-11 text-sm">
            <span className="font-semibold">{emailConsentText.label}</span>
            <span className="block text-ink-soft">{emailConsentText.help}</span>
          </label>
        </div>
        <div>
          <Button variant="primary" size="lg" disabled={saving} onClick={() => void create()}>
            {saving ? "Création…" : actionLabel}
          </Button>
        </div>
      </div>
    </section>
  );
}
