"use client";

import { useQuery } from "@tanstack/react-query";
import Megaphone from "lucide-react/dist/esm/icons/megaphone.js";
import { fetchLawyerDirectory } from "@/lib/client-api";
import type { LawyerDirectoryProfile } from "@/lib/lawyer-directory";
import { resolveFrenchGeoSearch } from "@/lib/search/french-geo-search";
import { cityDepartmentConflict, dataFiltersFromSearch } from "@/lib/search/search-filters";
import * as queryKeys from "@/lib/query-keys";
import {
  LAWYER_CONTACT_HREF,
  LAWYER_INVITATION_LABEL,
  LAWYER_RANKING_HREF,
  LAWYER_RANKING_LINK_LABEL,
  sponsoredPlacementDisclosure,
  sponsoredPlacementLabel,
} from "@/lib/lawyer-placement-label";

export type SearchLawyerPlacementProps = {
  geographicLabel?: string;
  department?: string;
  city?: string;
  className?: string;
  /** Le repère « Pépite » est ouvert au public : la mention d'indépendance le cite. */
  pepites?: boolean;
};

/**
 * Sponsored slot for a geographically scoped lawyer campaign, shown at the end of the results list
 * on the first page, once it holds at least four sales (see `SearchResultsList`).
 *
 * The slot is an advertisement paid for by the firm (or a free trial of that paid offer) and is
 * labelled « Publicité · Sponsorisé »; it never changes the order of the listings.
 *
 * The directory endpoint is public, but the component only renders a lawyer
 * when the endpoint explicitly returns a real, active Immojudis placement.
 * Demo rows and ordinary directory profiles intentionally fall back to the
 * transparent contact card below.
 */
export function SearchLawyerPlacement({
  geographicLabel,
  department,
  city,
  className = "",
  pepites = false,
}: SearchLawyerPlacementProps) {
  const place = dataFiltersFromSearch({ city, department });
  const cityValue = cleanScopeValue(place.city);
  // L'annuaire lit un seul département ; « Bastia (20) » en désigne deux, la ville suffit alors.
  const writtenDepartment = place.departments?.length === 1 ? place.departments[0] : null;
  const departmentValue =
    cleanScopeValue(department) ?? writtenDepartment ?? singleDepartmentFromLabel(geographicLabel);
  // Une ville et un département qui se contredisent ne désignent aucun secteur.
  const hasScope =
    Boolean(cityValue || departmentValue) && !cityDepartmentConflict({ city, department });
  const areaLabel =
    cleanScopeValue(geographicLabel) ||
    [cityValue, departmentValue].filter(Boolean).join(" · ") ||
    "votre secteur";

  const directoryQuery = useQuery({
    queryKey: queryKeys.searchLawyerPlacement(cityValue, departmentValue),
    queryFn: () =>
      fetchLawyerDirectory({
        city: cityValue ?? undefined,
        department: departmentValue ?? undefined,
      }),
    enabled: hasScope,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const sponsoredLawyer = selectRealSponsoredLawyer(directoryQuery.data?.lawyers, {
    isDemo: directoryQuery.data?.isDemo ?? false,
  });

  if (sponsoredLawyer) {
    return (
      <SponsoredLawyerCard
        lawyer={sponsoredLawyer}
        areaLabel={areaLabel}
        className={className}
        pepites={pepites}
      />
    );
  }

  return (
    <OpenLawyerPlacement loading={hasScope && directoryQuery.isLoading} className={className} />
  );
}

function SponsoredLawyerCard({
  lawyer,
  areaLabel,
  className,
  pepites,
}: {
  lawyer: LawyerDirectoryProfile;
  areaLabel: string;
  className: string;
  pepites: boolean;
}) {
  const title = lawyer.firmName || lawyer.displayName;
  const matchingArea = lawyer.matchingLabel || areaLabel;

  return (
    <section
      aria-labelledby="search-lawyer-placement-label search-lawyer-placement-title"
      className={`flex min-h-[320px] flex-col rounded-lg border border-gold-light bg-surface p-4 shadow-sm ${className}`.trim()}
    >
      <p
        id="search-lawyer-placement-label"
        className="flex items-center gap-2 text-xs font-semibold text-gold-text"
      >
        <Megaphone className="h-4 w-4 shrink-0" aria-hidden />
        {sponsoredPlacementLabel(lawyer.placement)}
      </p>
      <h2
        id="search-lawyer-placement-title"
        className="mt-2 font-display text-lg font-semibold leading-tight text-brand-navy"
      >
        {title}
      </h2>
      <p className="mt-1 text-sm font-medium text-ink-soft">{lawyer.displayName}</p>
      <p className="mt-3 text-sm leading-relaxed text-ink-soft">
        Ce cabinet présente son activité pour les ventes immobilières judiciaires sur {matchingArea}
        .
      </p>
      {lawyer.barAssociation || lawyer.city || lawyer.department ? (
        <p className="mt-3 text-xs text-ink-soft">
          {[lawyer.barAssociation, lawyer.city, lawyer.department].filter(Boolean).join(" · ")}
        </p>
      ) : null}
      <a
        href={directoryHref(lawyer)}
        className="mt-auto inline-flex min-h-10 items-center justify-center rounded-full border border-gold/45 bg-white px-3 py-2 text-xs font-semibold text-gold-text transition-colors hover:border-gold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft"
      >
        Voir l’annuaire du secteur
      </a>
      <p className="mt-3 text-xs leading-relaxed text-ink-soft">
        {sponsoredPlacementDisclosure(lawyer.placement, { pepites })}{" "}
        <a
          href={LAWYER_RANKING_HREF}
          className="font-semibold text-gold-text underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft"
        >
          {LAWYER_RANKING_LINK_LABEL}
        </a>
      </p>
    </section>
  );
}

function OpenLawyerPlacement({ loading, className }: { loading: boolean; className: string }) {
  return (
    <section
      aria-labelledby="search-lawyer-placement-label search-lawyer-placement-title"
      aria-busy={loading}
      className={`flex min-h-[320px] flex-col rounded-lg border border-gold-light bg-surface p-4 shadow-sm ${className}`.trim()}
    >
      <p
        id="search-lawyer-placement-label"
        className="flex items-center gap-2 text-xs font-semibold text-gold-text"
      >
        <Megaphone className="h-4 w-4 shrink-0" aria-hidden />
        {LAWYER_INVITATION_LABEL}
      </p>
      <h2
        id="search-lawyer-placement-title"
        className="mt-2 font-display text-lg font-semibold leading-tight text-brand-navy"
      >
        Vous êtes avocat ? Présentez votre cabinet ici
      </h2>
      <p className="mt-2 text-sm leading-relaxed text-ink-soft">
        Présentez votre cabinet aux acquéreurs qui recherchent un bien dans ce secteur.
      </p>
      <a
        href={LAWYER_CONTACT_HREF}
        className="mt-auto inline-flex min-h-10 items-center justify-center rounded-full bg-ink-black px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-brand-navy focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft"
      >
        Présenter mon cabinet
      </a>
    </section>
  );
}

function selectRealSponsoredLawyer(
  lawyers: LawyerDirectoryProfile[] | undefined,
  { isDemo }: { isDemo: boolean },
): LawyerDirectoryProfile | null {
  if (isDemo) return null;
  return lawyers?.find((lawyer) => lawyer.source === "immojudis" && lawyer.isSponsored) ?? null;
}

function cleanScopeValue(value: string | undefined): string | null {
  const normalized = value?.trim();
  return normalized || null;
}

function singleDepartmentFromLabel(value: string | undefined): string | null {
  const resolution = resolveFrenchGeoSearch(value);
  return resolution.kind === "department" && resolution.departments.length === 1
    ? (resolution.departments[0] ?? null)
    : null;
}

function directoryHref(lawyer: LawyerDirectoryProfile): string {
  const params = new URLSearchParams();
  if (lawyer.city) params.set("city", lawyer.city);
  if (lawyer.department) params.set("department", lawyer.department);
  const query = params.toString();
  return query ? `/avocats?${query}` : "/avocats";
}
