"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import type * as React from "react";
import { useId, useRef } from "react";
import Landmark from "lucide-react/dist/esm/icons/landmark.js";
import MapPin from "lucide-react/dist/esm/icons/map-pin.js";
import RotateCcw from "lucide-react/dist/esm/icons/rotate-ccw.js";
import X from "lucide-react/dist/esm/icons/x.js";
import { PepiteIcon } from "@/components/PepiteBadge";
import { PEPITE_EXPLANATION, PEPITE_FILTER_LABEL } from "@/lib/pepite-copy";
import { DPE_CLASSES, dpeColor, type DpeClass } from "@/lib/dpe";
import { PRESUMED_SURFACE_CRITERIA_NOTE } from "@/lib/presumed-surface";
import {
  BELOW_RANGE_FILTER_HINT,
  BELOW_RANGE_FILTER_LABEL,
  HOME_TYPE_OPTIONS,
  NO_POINTS_TO_VERIFY_FILTER_HINT,
  NO_POINTS_TO_VERIFY_FILTER_LABEL,
  OCCUPANCY_OPTIONS,
  STATUS_OPTIONS,
} from "@/lib/search/search-filters";
import { YIELD_CRITERIA_SCOPE, yieldOccupancyConflict } from "@/lib/yield-criteria";
import { FieldError } from "@/components/ui/field-error";
import { firstRefusedNumber, useDraftNumbers } from "./use-draft-numbers";
import {
  draftNumber,
  hasRefusedNumber,
  type SearchDraft,
  surfaceRangeError,
  toggleValue,
} from "./search-page-state";
import { SaleTypeFilter } from "./SaleTypeFilter";
import { DateRangeFields } from "./DateRangeFields";
import { BedsBathsFilter, InlineTextFilter, PriceFilter } from "./SearchHeader";

export function MoreFiltersModal({
  open,
  analysisLocked = false,
  preview = false,
  pepitesActive = false,
  draft,
  setDraft,
  activeFiltersCount,
  resultCount,
  onClose,
  onReset,
  returnFocusRef,
}: {
  open: boolean;
  /**
   * Bouton qui a ouvert la fenêtre, où le focus revient à la fermeture (Échap, « Fermer », clic à
   * côté). À l'ouverture, le focus est d'abord sur la fenêtre de chargement (`FiltersLoadingFallback`)
   * tant que ce module se télécharge : `document.activeElement` ne désigne alors plus le bouton.
   */
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  analysisLocked?: boolean;
  preview?: boolean;
  /** Les pépites sont ouvertes au public (liste non vide) : la bascule « Pépites seulement » est proposée. */
  pepitesActive?: boolean;
  draft: SearchDraft;
  setDraft: React.Dispatch<React.SetStateAction<SearchDraft>>;
  activeFiltersCount: number;
  /** Total des ventes pour les critères saisis ; `null` tant qu'il n'est pas connu. */
  resultCount?: number | null;
  onClose: () => void;
  onReset: () => void;
}) {
  const triggerRef = useRef<HTMLElement | null>(null);
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-ink-black/60" />
        <DialogPrimitive.Content
          onOpenAutoFocus={() => {
            triggerRef.current = document.activeElement as HTMLElement;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (returnFocusRef?.current ?? triggerRef.current)?.focus();
          }}
          aria-describedby={undefined}
          className="fixed inset-y-0 right-0 z-50 w-full max-w-3xl bg-surface outline-none"
        >
          <DialogPrimitive.Title className="sr-only">Tous les filtres</DialogPrimitive.Title>
          <MobileFilterDrawer
            analysisLocked={analysisLocked}
            preview={preview}
            pepitesActive={pepitesActive}
            draft={draft}
            setDraft={setDraft}
            activeFiltersCount={activeFiltersCount}
            resultCount={resultCount}
            onClose={onClose}
            onReset={onReset}
          />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
export function MobileFilterDrawer({
  analysisLocked = false,
  preview = false,
  pepitesActive = false,
  draft,
  setDraft,
  activeFiltersCount,
  resultCount,
  onClose,
  onReset,
}: {
  analysisLocked?: boolean;
  preview?: boolean;
  pepitesActive?: boolean;
  draft: SearchDraft;
  setDraft: React.Dispatch<React.SetStateAction<SearchDraft>>;
  activeFiltersCount: number;
  resultCount?: number | null;
  onClose: () => void;
  onReset: () => void;
}) {
  const surfaceError = surfaceRangeError(draft);
  const errorId = useId();
  const surfaceErrorId = `${errorId}-surface`;
  const { errorOf, field } = useDraftNumbers(draft, setDraft);
  const yieldConflict = yieldOccupancyConflict(draftNumber(draft, "minYield"), draft.occupancy);
  // Le total ne tient pas compte d'une saisie refusée : il n'est pas annoncé.
  const shownCount = hasRefusedNumber(draft) ? null : resultCount;
  const panelRef = useRef<HTMLElement>(null);
  const showResults = () => {
    const refused = firstRefusedNumber(panelRef.current!, draft);
    if (!refused) return onClose();
    // Sortir du champ fait dire son erreur, même s'il était encore en cours de frappe.
    refused.blur();
    refused.focus();
  };
  return (
    <aside
      ref={panelRef}
      className="relative ml-auto flex h-full w-full max-w-3xl flex-col overflow-hidden bg-surface"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-rule px-5 py-4 sm:px-10">
        <div>
          <h2 id="more-filters-title" className="title-row">
            Tous les filtres
          </h2>
          <p className="mt-1 text-note text-ink-soft">
            {activeFiltersCount.toLocaleString("fr-FR")} filtre{activeFiltersCount === 1 ? "" : "s"}{" "}
            actif{activeFiltersCount === 1 ? "" : "s"}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="-mr-3 grid min-h-11 min-w-11 cursor-pointer place-items-center transition-colors hover:text-gold-text"
          aria-label="Fermer"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-8 sm:px-10">
        <div className="mb-10">
          <SaleTypeFilter
            value={draft.saleType}
            onChange={(saleType) =>
              setDraft((current) => ({
                ...current,
                saleType,
                tribunal: !saleType || saleType === "tribunal" ? current.tribunal : "",
              }))
            }
          />
        </div>
        <div className="mb-12 grid gap-x-12 gap-y-6 sm:grid-cols-2">
          <fieldset className="min-w-0">
            <legend className="mb-2 font-semibold">Mise à prix</legend>
            <PriceFilter stacked draft={draft} setDraft={setDraft} />
          </fieldset>
          <fieldset className="min-w-0">
            <legend className="mb-2 font-semibold">Chambres et salles de bain</legend>
            <BedsBathsFilter draft={draft} setDraft={setDraft} />
          </fieldset>
          <InlineTextFilter
            label="Ville"
            icon={MapPin}
            value={draft.city}
            placeholder="Ex. Bordeaux"
            onChange={(city) => setDraft((c) => ({ ...c, city }))}
          />
          {(!draft.saleType || draft.saleType === "tribunal") && (
            <InlineTextFilter
              label="Tribunal"
              icon={Landmark}
              value={draft.tribunal}
              placeholder="Ex. TJ Bordeaux"
              onChange={(tribunal) => setDraft((c) => ({ ...c, tribunal }))}
            />
          )}
        </div>
        <div className="grid gap-x-12 gap-y-12 md:grid-cols-2">
          <AdvancedGroup title="Localisation">
            <FilterField label="Département">
              <input
                value={draft.department}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, department: event.target.value }))
                }
                placeholder="33 ou Gironde"
                className="field-line"
              />
            </FilterField>
            <fieldset disabled={preview} className="grid gap-5 disabled:opacity-60">
              {preview && <p className="text-note">La recherche par rayon nécessite un compte.</p>}
              <FilterField label="Autour de">
                <input
                  value={draft.aroundAddress}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      aroundAddress: event.target.value,
                      aroundRadius:
                        event.target.value && !current.aroundRadius ? "15" : current.aroundRadius,
                    }))
                  }
                  placeholder="Adresse, ville ou tribunal"
                  className="field-line"
                />
              </FilterField>
              <FilterField label="Rayon km">
                <input
                  {...field("aroundRadius", `${errorId}-aroundRadius`)}
                  placeholder="15"
                  className="field-line"
                />
              </FilterField>
              <FieldError id={`${errorId}-aroundRadius`} message={errorOf("aroundRadius")} />
            </fieldset>
          </AdvancedGroup>

          <AdvancedGroup title="Dates de vente">
            <DateRangeFields draft={draft} setDraft={setDraft} />
          </AdvancedGroup>

          <AdvancedGroup title="Prix et surface">
            <FilterField label="Surface minimum">
              <input
                {...field("minSqft", surfaceErrorId, surfaceError != null)}
                placeholder="60"
                className="field-line"
              />
            </FilterField>
            <FilterField label="Surface maximum">
              <input
                {...field("maxSqft", surfaceErrorId, surfaceError != null)}
                placeholder="180"
                className="field-line"
              />
            </FilterField>
            {/* Minimum au-dessus du maximum : la recherche ne trouverait rien, on le dit (comme le prix). */}
            <FieldError
              id={surfaceErrorId}
              message={surfaceError ?? errorOf("minSqft") ?? errorOf("maxSqft")}
            />
            <FilterField label={preview ? "Prix/m² max · avec un compte" : "Prix/m² max"}>
              <input
                {...field("maxPricePerM2", `${errorId}-maxPricePerM2`)}
                disabled={preview}
                placeholder="3500"
                className="field-line"
              />
            </FilterField>
            <FieldError id={`${errorId}-maxPricePerM2`} message={errorOf("maxPricePerM2")} />
          </AdvancedGroup>

          <fieldset disabled={analysisLocked} className="disabled:opacity-60">
            <AdvancedGroup title="Analyse du bien">
              {analysisLocked && <p>Ces critères nécessitent l’offre Analyse.</p>}
              <FilterField label="Occupation">
                <select
                  value={draft.occupancy || "all"}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      occupancy: event.target.value === "all" ? "" : event.target.value,
                    }))
                  }
                  className="field-line cursor-pointer"
                >
                  <option value="all">Toutes</option>
                  {OCCUPANCY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </FilterField>
              <FilterField label="Score d’investissement minimum">
                <input
                  {...field("minScore", `${errorId}-minScore`)}
                  placeholder="70"
                  className="field-line"
                />
              </FilterField>
              <FieldError id={`${errorId}-minScore`} message={errorOf("minScore")} />
              <FilterField label="Rendement brut min. à la mise à prix">
                <input
                  {...field("minYield", `${errorId}-minYield`)}
                  placeholder="5"
                  className="field-line"
                />
              </FilterField>
              <FieldError id={`${errorId}-minYield`} message={errorOf("minYield")} />
              <p className="text-note text-ink-soft">
                Calculé sur la mise à prix, {YIELD_CRITERIA_SCOPE}.
              </p>
              <details className="text-note leading-relaxed text-ink-soft">
                <summary className="flex min-h-11 cursor-pointer items-center font-semibold underline underline-offset-4">
                  Comment ce rendement est calculé
                </summary>
                <p>
                  Le loyer vient d’un repère départemental. La fiche, les alertes, les exports et
                  les statistiques utilisent la carte des loyers de l’ANIL (par commune, charges
                  comprises) : une même vente peut donc donner deux chiffres différents.{" "}
                  {PRESUMED_SURFACE_CRITERIA_NOTE}
                </p>
              </details>
              {yieldConflict ? (
                <p role="status" className="font-semibold">
                  {yieldConflict}
                </p>
              ) : null}

              <label className="flex min-h-11 cursor-pointer items-center gap-3 font-semibold">
                <input
                  type="checkbox"
                  checked={draft.houseWithLand}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, houseWithLand: event.target.checked }))
                  }
                  className="h-4 w-4 accent-gold"
                />
                Maison avec terrain
              </label>
              <div>
                <span className="mb-2 block font-semibold">Classe énergétique (DPE)</span>
                <div className="flex flex-wrap gap-1.5">
                  {DPE_CLASSES.map((dpeClass) => (
                    <DpeChipToggle
                      key={dpeClass}
                      dpeClass={dpeClass}
                      active={draft.dpeClasses.includes(dpeClass)}
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          dpeClasses: toggleValue(current.dpeClasses, dpeClass),
                        }))
                      }
                    />
                  ))}
                </div>
              </div>
            </AdvancedGroup>
          </fieldset>

          <AdvancedGroup title="Mots-clés et visites">
            <FilterField label="Mots-clés">
              <input
                value={draft.keywords}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, keywords: event.target.value }))
                }
                placeholder="jardin, garage, occupé..."
                className="field-line"
              />
            </FilterField>

            <label className="flex min-h-11 cursor-pointer items-center gap-3 font-semibold">
              <input
                type="checkbox"
                disabled={analysisLocked}
                checked={draft.openHouse}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, openHouse: event.target.checked }))
                }
                className="h-4 w-4 accent-gold"
              />
              Visite renseignée
              {analysisLocked && (
                <span className="text-note font-normal text-ink-soft">· offre Analyse</span>
              )}
            </label>

            <label className="flex min-h-11 cursor-pointer items-center gap-3 font-semibold">
              <input
                type="checkbox"
                disabled={analysisLocked}
                checked={draft.visitSoon}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, visitSoon: event.target.checked }))
                }
                className="h-4 w-4 accent-gold"
              />
              Visite dans les 7 jours
              {analysisLocked && (
                <span className="text-note font-normal text-ink-soft">· offre Analyse</span>
              )}
            </label>
            <p className="-mt-3 text-note text-ink-soft">
              Seules les visites dont la date complète est publiée sont retenues.
            </p>
          </AdvancedGroup>
        </div>

        <AdvancedGroup title="Repères sur les annonces" className="mt-12">
          {/* Ouvert aux visiteurs sans compte, et proposé seulement quand il y a des pépites à filtrer. */}
          {pepitesActive ? (
            <CheckboxFilter
              checked={draft.pepite}
              onChange={(pepite) => setDraft((current) => ({ ...current, pepite }))}
              label={
                <span className="inline-flex items-center gap-1.5">
                  <PepiteIcon />
                  {PEPITE_FILTER_LABEL}
                </span>
              }
              hint={PEPITE_EXPLANATION}
            />
          ) : null}
          <fieldset
            disabled={preview}
            className="grid gap-x-12 gap-y-5 disabled:opacity-60 md:grid-cols-2"
          >
            <legend className="sr-only">Repères sur les annonces</legend>
            {preview && (
              <p className="text-note md:col-span-2">Ces filtres nécessitent un compte.</p>
            )}
            <CheckboxFilter
              checked={draft.belowRange}
              onChange={(belowRange) => setDraft((current) => ({ ...current, belowRange }))}
              label={BELOW_RANGE_FILTER_LABEL}
              hint={BELOW_RANGE_FILTER_HINT}
            />
            <CheckboxFilter
              checked={draft.noPointsToVerify}
              onChange={(noPointsToVerify) =>
                setDraft((current) => ({ ...current, noPointsToVerify }))
              }
              label={NO_POINTS_TO_VERIFY_FILTER_LABEL}
              hint={NO_POINTS_TO_VERIFY_FILTER_HINT}
            />
          </fieldset>
        </AdvancedGroup>

        <AdvancedGroup title="Types de biens" className="mt-12">
          <div className="flex flex-wrap gap-x-7">
            {HOME_TYPE_OPTIONS.map((option) => (
              <ChipToggle
                key={option.value}
                active={draft.homeTypes.includes(option.value)}
                onClick={() =>
                  setDraft((current) => ({
                    ...current,
                    homeTypes: toggleValue(current.homeTypes, option.value),
                  }))
                }
              >
                {option.label}
              </ChipToggle>
            ))}
          </div>
        </AdvancedGroup>

        <AdvancedGroup title="Statut de la vente" className="mt-12">
          <div className="flex flex-wrap gap-x-7">
            {STATUS_OPTIONS.map((option) => (
              <ChipToggle
                key={option.value}
                active={draft.status.includes(option.value)}
                onClick={() =>
                  setDraft((current) => ({
                    ...current,
                    status: toggleValue(current.status, option.value),
                  }))
                }
              >
                {option.label}
              </ChipToggle>
            ))}
          </div>
        </AdvancedGroup>
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-rule px-5 py-4 sm:px-10">
        <button type="button" onClick={onReset} className="text-action">
          <RotateCcw className="h-4 w-4" />
          Réinitialiser
        </button>
        <p role="status" className="ml-auto text-note text-ink-soft empty:hidden">
          {shownCount === 0 ? "Aucune vente avec ces critères." : null}
        </p>
        <button
          type="button"
          onClick={showResults}
          className="inline-flex min-h-12 cursor-pointer items-center justify-center rounded-full bg-ink-black px-7 font-semibold text-surface transition-colors hover:bg-brand-navy-soft"
        >
          {showResultsLabel(shownCount)}
        </button>
      </div>
    </aside>
  );
}

/**
 * Libellé du bouton qui referme la fenêtre : il annonce le total quand il est connu, pour savoir
 * avant de refermer si les critères trouvent quelque chose.
 */
export function showResultsLabel(count: number | null | undefined): string {
  if (!count) return "Afficher les résultats";
  if (count === 1) return "Afficher la vente";
  return `Afficher ${count.toLocaleString("fr-FR")} ventes`;
}

function AdvancedGroup({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={className}>
      <h3 className="title-row border-b border-rule pb-3">{title}</h3>
      <div className="mt-5 grid gap-5">{children}</div>
    </section>
  );
}

/**
 * Case à cocher d'un filtre, avec sous le libellé la phrase qui dit ce qu'il couvre (reliée à la case
 * par `aria-describedby`).
 */
function CheckboxFilter({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: React.ReactNode;
  hint: string;
}) {
  const hintId = useId();
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 font-semibold">
      <input
        type="checkbox"
        checked={checked}
        aria-describedby={hintId}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-1 h-4 w-4 shrink-0 accent-gold"
      />
      <span>
        {label}
        <span id={hintId} className="mt-0.5 block text-note font-normal leading-snug text-ink-soft">
          {hint}
        </span>
      </span>
    </label>
  );
}

function FilterField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block font-semibold">{label}</span>
      {children}
    </label>
  );
}

function ChipToggle({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active} className="point-tab">
      {children}
    </button>
  );
}

function DpeChipToggle({
  active,
  dpeClass,
  onClick,
}: {
  active: boolean;
  dpeClass: DpeClass;
  onClick: () => void;
}) {
  const color = dpeColor(dpeClass);

  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center border font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft"
      style={{
        backgroundColor: active ? color?.background : "transparent",
        borderColor: color?.border,
        color: active ? color?.foreground : "var(--brand-navy)",
      }}
    >
      {dpeClass}
    </button>
  );
}
