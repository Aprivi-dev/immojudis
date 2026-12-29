import * as PopoverPrimitive from "@radix-ui/react-popover";
import dynamic from "next/dynamic";
import type * as React from "react";
import { useEffect, useId, useRef, useState } from "react";
import Bell from "lucide-react/dist/esm/icons/bell.js";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.js";
import Download from "lucide-react/dist/esm/icons/download.js";
import LayoutPanelLeft from "lucide-react/dist/esm/icons/layout-panel-left.js";
import LoaderCircle from "lucide-react/dist/esm/icons/loader-circle.js";
import SearchIcon from "lucide-react/dist/esm/icons/search.js";
import SlidersHorizontal from "lucide-react/dist/esm/icons/sliders-horizontal.js";
import { HOME_TYPE_OPTIONS, SORT_OPTIONS, searchSortApplies } from "@/lib/search/search-filters";
import { SAVE_SEARCH_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/save-search";
import type { AlertEmailConsentTextVersion } from "@/lib/alert-email-consent-texts";
import { ALERT_EMAIL_RECAP_ENABLED_TEXT } from "@/lib/alert-email-recap-enabled";
import { PLAN_LIMITS } from "@/lib/plan-limits";
import { resolveFrenchGeoSearch } from "@/lib/search/french-geo-search";
import type { ResultsView } from "@/lib/search/results-view";
import { AGENDA_VIEW, type SearchSortKey } from "@/lib/search/search-url-state";
import { MobileFilterChips } from "./MobileFilterChips";
import { FORCED_COLORS_SELECTED } from "./forced-colors";
import { SaleTypeFilter } from "./SaleTypeFilter";
import { FieldError } from "@/components/ui/field-error";
import { useDraftNumbers } from "./use-draft-numbers";
import { priceRangeError, type SearchDraft } from "./search-page-state";

const LazyDateFilter = dynamic(() => import("./DateFilter").then((module) => module.DateFilter), {
  // Same box as the real trigger (label, icons, padding): the toolbar must not
  // change width, and wrap, when the filter finishes loading.
  loading: () => (
    <span aria-hidden className={SEARCH_CELL_CLASSES}>
      Date de vente
      <ChevronDown className="h-4 w-4" />
    </span>
  ),
});
/** Une case de la rangée de recherche, séparée de la précédente par un filet. */
const SEARCH_CELL_CLASSES =
  "relative flex min-h-13 items-center gap-2 border-l border-rule px-4 font-medium text-brand-navy lg:min-h-17 xl:px-5";
const SEARCH_CELL_FOCUS_CLASSES =
  "focus-within:outline-2 focus-within:-outline-offset-4 focus-within:outline-gold-soft";

/**
 * Haut du contenu de /sales, sous l'en-tête du site : l'en-tête du catalogue (`intro` : titre,
 * actions, suivi), puis UNE rangée de recherche posée sur un trait, qui reste à l'écran au
 * défilement (à partir de `lg`) : lieu, type de bien, mise à prix, date de vente, tous les filtres,
 * et dessous les types de vente.
 *
 * Sur mobile, elle défile avec la page : le champ du lieu, une rangée de filtres qui défile
 * (« Filtres », type de bien, mise à prix, date…), puis la rangée des types de vente.
 *
 * La hauteur de la barre est écrite dans `--sales-header-height` (sur l'élément `main` de la page) : la carte et la
 * barre du comparateur se collent juste dessous.
 */
export function SearchHeader({
  draft,
  setDraft,
  activeFiltersCount,
  filtersOpen,
  signedIn = false,
  pepitesActive = false,
  signupLinks,
  isDesktop = false,
  intro,
  onFiltersOpenChange,
  onReset,
}: {
  draft: SearchDraft;
  setDraft: React.Dispatch<React.SetStateAction<SearchDraft>>;
  activeFiltersCount: number;
  filtersOpen: boolean;
  signedIn?: boolean;
  /** Les pépites sont ouvertes au public : la pastille « Pépites seulement » est proposée. */
  pepitesActive?: boolean;
  /** Adresses d'inscription des pastilles réservées aux comptes (visiteur sans compte). */
  signupLinks?: { belowRange: string; noPointsToVerify: string };
  isDesktop?: boolean;
  /** En-tête du catalogue, entre l'en-tête du site et la barre de filtres. */
  intro?: React.ReactNode;
  /** `trigger` : le bouton qui ouvre la fenêtre des filtres, où le focus reviendra à sa fermeture. */
  onFiltersOpenChange: (open: boolean, trigger?: HTMLElement) => void;
  onReset: () => void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = barRef.current;
    const main = bar?.closest("main");
    if (!bar || !main) return;
    const update = () =>
      main.style.setProperty("--sales-header-height", `${bar.getBoundingClientRect().height}px`);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  const filtersButtonLabel = (
    <>
      Tous les filtres
      {activeFiltersCount > 0 && (
        <span className="rounded-md bg-brand-navy px-2 py-0.5 text-xs text-white">
          {activeFiltersCount}
        </span>
      )}
    </>
  );
  return (
    <>
      {intro}
      <div
        ref={barRef}
        data-sales-filters=""
        className="z-30 border-b border-rule bg-background px-(--page-gutter) pb-1 lg:sticky lg:top-0 lg:pb-2"
      >
        {/* Une seule colonne bornée à la largeur de l'écran : les rangées qui défilent (filtres,
            types de vente) ne doivent pas élargir la grille. */}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-y-1.5">
          <div className="flex items-stretch border-b-2 border-ink-black">
            <GeographicSearch draft={draft} setDraft={setDraft} />
            <div className="hidden shrink-0 lg:flex">
              <HomeTypeFilter draft={draft} setDraft={setDraft} />
              <PriceFilter draft={draft} setDraft={setDraft} />
              <LazyDateFilter draft={draft} setDraft={setDraft} />
              <button
                type="button"
                aria-expanded={filtersOpen}
                onClick={(event) => onFiltersOpenChange(!filtersOpen, event.currentTarget)}
                className={`${SEARCH_CELL_CLASSES} cursor-pointer !pr-0 hover:text-gold-text focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-gold-soft`}
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden />
                {filtersButtonLabel}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1 lg:hidden">
            <MobileFilterChips
              draft={draft}
              setDraft={setDraft}
              preview={!signedIn}
              pepitesActive={pepitesActive}
              signupLinks={signupLinks}
              activeFiltersCount={activeFiltersCount}
              filtersOpen={filtersOpen}
              onOpenFilters={(trigger) => onFiltersOpenChange(true, trigger)}
            />
            {!isDesktop && activeFiltersCount > 0 && (
              <button
                type="button"
                onClick={onReset}
                className="inline-flex min-h-11 cursor-pointer items-center px-1 text-sm font-semibold text-ink-soft underline underline-offset-4"
              >
                Effacer les filtres
              </button>
            )}
          </div>
          <div className="flex min-w-0 items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <SaleTypeFilter
                bar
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
            {/* Écran large : au bout de la rangée des types de vente, pour que la barre de filtres
                tienne sur une ligne. */}
            {isDesktop && activeFiltersCount > 0 && (
              <button
                type="button"
                onClick={onReset}
                className="inline-flex min-h-11 shrink-0 cursor-pointer items-center px-2 text-sm font-semibold text-ink-soft underline underline-offset-4 hover:text-brand-navy"
              >
                Effacer les filtres
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function GeographicSearch({
  draft,
  setDraft,
}: {
  draft: SearchDraft;
  setDraft: React.Dispatch<React.SetStateAction<SearchDraft>>;
}) {
  const selected = draft.city || draft.query || draft.department;
  const [value, setValue] = useState(selected);
  const [open, setOpen] = useState(false);
  useEffect(() => setValue(selected), [selected]);
  const scope = resolveFrenchGeoSearch(value);
  const kind =
    scope.kind === "text"
      ? "Ville"
      : scope.kind === "region"
        ? "Région"
        : scope.kind === "department"
          ? scope.departments.length > 1
            ? "Départements"
            : "Département"
          : "Code postal";
  function apply() {
    const text = value.trim();
    setDraft((c) => ({
      ...c,
      city: scope.kind === "text" ? text : "",
      query: scope.kind !== "text" ? text : "",
      department: "",
    }));
    setOpen(false);
  }
  return (
    <form
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        apply();
      }}
      className={`relative flex min-w-0 flex-1 items-center ${SEARCH_CELL_FOCUS_CLASSES}`}
    >
      <input
        aria-label="Ville, département ou région"
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
        placeholder="Ville, département ou région"
        autoComplete="off"
        className="h-14 w-full min-w-0 text-ellipsis bg-transparent font-display text-[1.625rem] font-medium leading-none outline-none placeholder:text-ink-soft lg:h-17 lg:text-[1.375rem] xl:text-[2.125rem]"
      />
      <button
        type="submit"
        aria-label="Rechercher la localisation"
        className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full hover:bg-surface-tint lg:mr-2"
      >
        <SearchIcon className="size-5" />
      </button>
      {open && value.trim() && value !== selected && (
        <div className="absolute inset-x-0 top-full z-50 border border-rule bg-surface p-2 shadow-lg">
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={apply}
            className="w-full rounded px-3 py-3 text-left text-sm hover:bg-surface-tint"
          >
            <strong>{value}</strong>
            <span className="ml-2 text-ink-soft">{kind}</span>
          </button>
        </div>
      )}
    </form>
  );
}

export function PriceFilter({
  draft,
  setDraft,
  stacked = false,
}: {
  draft: SearchDraft;
  setDraft: React.Dispatch<React.SetStateAction<SearchDraft>>;
  /** Dans le panneau de filtres : un libellé visible au-dessus de chaque champ. */
  stacked?: boolean;
}) {
  // Minimum au-dessus du maximum : la recherche ne trouverait rien, on le dit à côté des champs.
  const rangeError = priceRangeError(draft);
  const errorId = useId();
  const { errorOf, field } = useDraftNumbers(draft, setDraft);
  const errorMessage = (
    <FieldError id={errorId} message={rangeError ?? errorOf("minPrice") ?? errorOf("maxPrice")} />
  );
  if (stacked) {
    return (
      <div className="grid gap-2">
        <div className="grid grid-cols-2 gap-3">
          <StackedField label="Minimum (€)">
            <input
              {...field("minPrice", errorId, rangeError != null)}
              placeholder="Aucun"
              className="form-input h-11"
            />
          </StackedField>
          <StackedField label="Maximum (€)">
            <input
              {...field("maxPrice", errorId, rangeError != null)}
              placeholder="Aucun"
              className="form-input h-11"
            />
          </StackedField>
        </div>
        {errorMessage}
      </div>
    );
  }
  return (
    <>
      <div className={`${SEARCH_CELL_CLASSES} ${SEARCH_CELL_FOCUS_CLASSES}`}>
        <span className="whitespace-nowrap">Mise à prix</span>
        <input
          aria-label="Prix minimum"
          {...field("minPrice", errorId, rangeError != null)}
          placeholder="min €"
          className="h-11 w-16 bg-transparent font-semibold tabular-nums outline-none placeholder:font-normal placeholder:text-ink-soft"
        />
        <span aria-hidden="true" className="text-ink-soft">
          –
        </span>
        <input
          aria-label="Prix maximum"
          {...field("maxPrice", errorId, rangeError != null)}
          placeholder="max €"
          className="h-11 w-16 bg-transparent font-semibold tabular-nums outline-none placeholder:font-normal placeholder:text-ink-soft"
        />
      </div>
      {errorMessage}
    </>
  );
}

function StackedField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="grid gap-1.5 text-sm">
      <span className="font-semibold text-brand-navy">{label}</span>
      {children}
    </label>
  );
}

export function BedsBathsFilter({
  draft,
  setDraft,
  stacked = false,
}: {
  draft: SearchDraft;
  setDraft: React.Dispatch<React.SetStateAction<SearchDraft>>;
  stacked?: boolean;
}) {
  const errorId = useId();
  const { errorOf, field } = useDraftNumbers(draft, setDraft);
  const errorMessage = (
    <FieldError id={errorId} message={errorOf("minBeds") ?? errorOf("minBaths")} />
  );
  if (stacked) {
    return (
      <div className="grid gap-2">
        <div className="grid grid-cols-2 gap-3">
          <StackedField label="Chambres minimum">
            <input {...field("minBeds", errorId)} placeholder="Aucun" className="form-input h-11" />
          </StackedField>
          <StackedField label="Salles de bain minimum">
            <input
              {...field("minBaths", errorId)}
              placeholder="Aucun"
              className="form-input h-11"
            />
          </StackedField>
        </div>
        {errorMessage}
      </div>
    );
  }
  return (
    <>
      <div className="inline-flex h-10 shrink-0 items-center overflow-hidden rounded-md border border-line bg-white shadow-sm">
        <span className="px-3 text-sm font-semibold text-brand-navy">Chambres / bains</span>
        <input
          aria-label="Nombre minimum de chambres"
          {...field("minBeds", errorId)}
          placeholder="ch."
          className="h-full w-16 border-l border-line-soft bg-transparent px-2 text-sm font-semibold outline-none"
        />
        <input
          aria-label="Nombre minimum de salles de bain"
          {...field("minBaths", errorId)}
          placeholder="sdb"
          className="h-full w-16 border-l border-line-soft bg-transparent px-2 text-sm font-semibold outline-none"
        />
      </div>
      {errorMessage}
    </>
  );
}

export function HomeTypeFilter({
  draft,
  setDraft,
}: {
  draft: SearchDraft;
  setDraft: React.Dispatch<React.SetStateAction<SearchDraft>>;
}) {
  return (
    <label className={`${SEARCH_CELL_CLASSES} ${SEARCH_CELL_FOCUS_CLASSES} !px-0`}>
      <span className="sr-only">Type de bien</span>
      <select
        value={draft.homeTypes[0] ?? "all"}
        onChange={(event) =>
          setDraft((current) => ({
            ...current,
            homeTypes: event.target.value === "all" ? [] : [event.target.value],
          }))
        }
        className="h-full cursor-pointer appearance-none bg-transparent pl-4 pr-10 outline-none xl:pl-5"
      >
        <option value="all">Tous biens</option>
        {HOME_TYPE_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 h-4 w-4 text-ink-soft" />
    </label>
  );
}

export function SortDropdown({
  preview = false,
  hasCenter = false,
  investmentScore = false,
  sort,
  onChange,
}: {
  preview?: boolean;
  hasCenter?: boolean;
  /** Offre Analyse : propose aussi le tri par score d'investissement (absent ailleurs). */
  investmentScore?: boolean;
  sort: SearchSortKey;
  onChange: (sort: SearchSortKey) => void;
}) {
  const context = { allowInvestmentScore: investmentScore, preview, hasCenter };
  return (
    <label className="relative inline-flex min-h-11 min-w-0 max-w-full items-center focus-within:outline-2 focus-within:outline-gold-soft">
      <span className="sr-only">Tri</span>
      <select
        value={sort}
        onChange={(event) => onChange(event.target.value as SearchSortKey)}
        className="h-11 w-full min-w-0 cursor-pointer appearance-none text-ellipsis bg-transparent pr-6 font-semibold text-brand-navy outline-none"
      >
        {SORT_OPTIONS.filter(
          // Sans adresse, il n'y a rien à mesurer : « Distance » reste visible mais grisée.
          (option) => searchSortApplies(option.value, { ...context, hasCenter: true }),
        ).map((option) => {
          const unavailable = !searchSortApplies(option.value, context);
          return (
            <option key={option.value} value={option.value} disabled={unavailable}>
              {unavailable ? `${option.label} (saisissez une adresse)` : option.label}
            </option>
          );
        })}
      </select>
      <ChevronDown className="pointer-events-none absolute right-0 h-4 w-4 text-ink-soft" />
    </label>
  );
}

const RESULTS_VIEW_OPTIONS = [
  { value: "cards", label: "Cartes" },
  {
    value: "list",
    // Un seul bouton, deux noms selon la largeur : la liste est le tableau sur écran large. Le
    // libellé masqué par le CSS ne compte pas dans le nom accessible.
    label: (
      <>
        <span className="lg:hidden">Liste</span>
        <span className="hidden lg:inline">Tableau</span>
      </>
    ),
  },
  { value: AGENDA_VIEW, label: "Agenda" },
] as const satisfies readonly { value: ResultsView; label: React.ReactNode }[];

/**
 * « Cartes / Liste / Agenda » (« Cartes / Tableau / Agenda » sur écran large) : l'affichage des
 * résultats.
 */
export function ResultsViewToggle({
  view,
  onChange,
}: {
  view: ResultsView;
  onChange: (view: ResultsView) => void;
}) {
  return (
    <fieldset className="min-w-0 border-0 p-0">
      <legend className="sr-only">Affichage des résultats</legend>
      <div className="flex gap-x-5">
        {RESULTS_VIEW_OPTIONS.map(({ value, label }) => {
          const active = view === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(value)}
              className={`point-tab ${active ? FORCED_COLORS_SELECTED : ""}`}
            >
              {label}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

export type AlertFrequencyChoice = "daily" | "weekly";

/**
 * Alertes actives d'un compte gratuit : celles de l'offre Découverte (`PLAN_LIMITS`, une seule ; la
 * base refuse la suivante, voir `20260909121656_discovery_geographic_alerts.sql`). Le repli `1` ne
 * sert qu'au typage (`null` voudrait dire « sans limite ») ; un test garde les deux d'accord.
 */
export const FREE_ALERT_LIMIT = PLAN_LIMITS.decouverte.watchedZones ?? 1;

export type FreeAlertUsage = { used: number; limit: number };

/** « 1 alerte gratuite (0/1 utilisée) » : ce que le compte gratuit permet, dit avant de créer. */
function freeAlertUsageText({ used, limit }: FreeAlertUsage): string {
  return `${limit} alerte${limit > 1 ? "s" : ""} gratuite${limit > 1 ? "s" : ""} (${Math.min(used, limit)}/${limit} utilisée${limit > 1 ? "s" : ""})`;
}

export type SaveSearchOptions = {
  frequency: AlertFrequencyChoice;
  /**
   * Case « email récapitulatif » cochée : version du texte accepté, le consentement est donné à la
   * création de l'alerte. Absente quand la case n'est pas cochée.
   */
  emailRecap?: AlertEmailConsentTextVersion;
};

export function SaveSearchButton({
  saving,
  signedIn = false,
  dailyAllowed = false,
  emailRecapEnabled = false,
  freeAlertUsage = null,
  unfollowedNote = null,
  onOpen,
  label = "Créer une alerte",
  secondary = false,
  onClick,
}: {
  saving: boolean;
  /** Bouton secondaire (cadre, sans fond) : à côté d'une action principale, comme dans l'état vide. */
  secondary?: boolean;
  /** Texte du bouton. */
  label?: string;
  /** Connecté : on propose le choix de la fréquence ; sinon on envoie vers la connexion. */
  signedIn?: boolean;
  dailyAllowed?: boolean;
  emailRecapEnabled?: boolean;
  /** Compte gratuit : l'usage de l'alerte gratuite, rappelé dans la fenêtre de création. */
  freeAlertUsage?: FreeAlertUsage | null;
  /** Critères de la recherche que l'alerte ne suivra pas, dits avant de la créer. */
  unfollowedNote?: string | null;
  /** Appelé à l'ouverture de la fenêtre de création (compte connecté). */
  onOpen?: () => void;
  onClick: (options?: SaveSearchOptions) => void;
}) {
  const [open, setOpen] = useState(false);
  // Jamais pré-cochée : l'email part seulement si la personne le demande.
  const [emailRecap, setEmailRecap] = useState(false);
  // The free alert sends one weekly email; the daily digest belongs to Analyse.
  const [frequency, setFrequency] = useState<AlertFrequencyChoice>(
    dailyAllowed ? "daily" : "weekly",
  );
  const emailConsentText = SAVE_SEARCH_ALERT_EMAIL_CONSENT_TEXTS[frequency];
  const button = (
    <button
      type="button"
      disabled={saving}
      title="Créer une alerte à partir de cette recherche"
      onClick={signedIn ? undefined : () => onClick()}
      className={`inline-flex min-h-13 shrink-0 cursor-pointer items-center justify-center gap-2.5 rounded-full px-6 font-semibold max-sm:w-full max-sm:px-3 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft disabled:cursor-not-allowed disabled:bg-surface-tint disabled:text-ink-soft ${
        secondary
          ? "border border-line text-brand-navy hover:border-brand-navy"
          : "bg-ink-black text-surface hover:bg-brand-navy"
      }`}
    >
      {saving ? <LoaderCircle className="size-4.5 animate-spin" /> : <Bell className="size-4.5" />}
      {label}
    </button>
  );
  if (!signedIn) return button;
  return (
    <PopoverPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) onOpen?.();
      }}
    >
      <PopoverPrimitive.Trigger asChild>{button}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="end"
          sideOffset={8}
          className="z-[70] w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-white p-4 text-sm text-foreground shadow-xl outline-none"
        >
          <p className="font-display text-xl font-semibold">Créer une alerte</p>
          <p className="mt-1 text-ink-soft">{emailConsentText.intro}</p>
          {freeAlertUsage ? (
            <p className="mt-2 font-semibold text-brand-navy" data-testid="free-alert-usage">
              {freeAlertUsageText(freeAlertUsage)}
              {freeAlertUsage.used >= freeAlertUsage.limit ? (
                <span className="mt-0.5 block text-xs font-normal text-ink-soft">
                  Pour en créer une autre, modifiez ou supprimez votre alerte depuis « Mes alertes
                  ».
                </span>
              ) : null}
            </p>
          ) : null}
          {unfollowedNote ? <p className="mt-2 text-ink-soft">{unfollowedNote}</p> : null}

          <fieldset className="mt-3">
            <legend className="mb-1 font-semibold">Fréquence</legend>
            <label
              className={`flex min-h-11 items-center gap-2 ${dailyAllowed ? "cursor-pointer" : "text-ink-soft"}`}
            >
              <input
                type="radio"
                name="alert-frequency"
                disabled={!dailyAllowed}
                checked={frequency === "daily"}
                onChange={() => setFrequency("daily")}
              />
              Quotidienne
              {dailyAllowed ? null : <span className="text-xs">(offre Analyse)</span>}
            </label>
            <label className="flex min-h-11 cursor-pointer items-center gap-2">
              <input
                type="radio"
                name="alert-frequency"
                checked={frequency === "weekly"}
                onChange={() => setFrequency("weekly")}
              />
              Hebdomadaire
            </label>
          </fieldset>
          {emailRecapEnabled ? (
            <p className="mt-2 text-xs text-ink-soft">{ALERT_EMAIL_RECAP_ENABLED_TEXT}</p>
          ) : (
            <label className="mt-2 flex min-h-11 cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                checked={emailRecap}
                onChange={(event) => setEmailRecap(event.target.checked)}
                className="mt-1"
              />
              <span>
                {emailConsentText.label}
                <span className="block text-xs text-ink-soft">{emailConsentText.help}</span>
              </span>
            </label>
          )}
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onClick({
                frequency,
                ...(!emailRecapEnabled && emailRecap
                  ? { emailRecap: emailConsentText.version }
                  : {}),
              });
              setEmailRecap(false);
            }}
            className="mt-3 inline-flex min-h-11 w-full cursor-pointer items-center justify-center rounded-md bg-gold font-semibold text-brand-navy hover:bg-gold-light focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft"
          >
            Créer l’alerte
          </button>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export function CsvExportButton({
  exporting,
  locked,
  onClick,
}: {
  exporting: boolean;
  locked: boolean;
  onClick: () => void;
}) {
  // À droite du titre du catalogue, sous l'alerte, sur grand écran seulement. Mêmes droits qu'avant : le clic d'un visiteur ou de l'offre Découverte explique, il ne télécharge rien.
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={exporting}
      title={locked ? "Export CSV réservé à l'offre Analyse" : "Exporter les résultats en CSV"}
      className="text-action max-lg:hidden disabled:cursor-not-allowed disabled:text-ink-soft"
    >
      {exporting ? (
        <LoaderCircle className="h-4 w-4 animate-spin" />
      ) : (
        <Download className="h-4 w-4" />
      )}
      Exporter en CSV
    </button>
  );
}

export function LayoutToggle({ wideMap, onToggle }: { wideMap: boolean; onToggle: () => void }) {
  const label = wideMap ? "Plus de résultats" : "Agrandir la carte";
  return (
    <button type="button" onClick={onToggle} className="text-action max-2xl:hidden">
      <LayoutPanelLeft className="h-4 w-4" />
      {label}
    </button>
  );
}

/**
 * Compteur de la barre de liste : « 833 annonces · page 1 sur 35 ». Seul le nombre d'annonces est
 * annoncé aux lecteurs d'écran (région polie), pas toute la ligne. Le titre en phrase du catalogue
 * dit déjà la zone : elle n'est plus répétée ici.
 */
export function ResultsSummary({
  displayCount,
  isLoading,
  hasError = false,
  geocoding,
  page,
  totalPages,
  refreshing = false,
}: {
  displayCount: number;
  isLoading: boolean;
  hasError?: boolean;
  geocoding: boolean;
  page: number;
  /** Pages de la recherche ; 0 tant que le total n'est pas connu. */
  totalPages: number;
  /** La liste se met à jour (page, filtre) : un petit indicateur dans la ligne du compteur. */
  refreshing?: boolean;
}) {
  return (
    <p className="mr-auto min-w-0 text-ink-soft">
      <strong className="font-semibold text-brand-navy tabular-nums" aria-live="polite">
        {isLoading
          ? "Recherche en cours…"
          : hasError
            ? "Catalogue momentanément indisponible"
            : `${displayCount.toLocaleString("fr-FR")} annonce${displayCount === 1 ? "" : "s"}`}
      </strong>
      {/* Indicateur visuel seul (l'annonce « Mise à jour des résultats » existe pour les
          lecteurs d'écran) : plus petit que la ligne, il ne change pas sa hauteur. */}
      {refreshing ? (
        <span
          aria-hidden="true"
          data-testid="results-refreshing"
          className="ml-1.5 inline-block size-3 animate-spin rounded-full border-2 border-current border-t-transparent align-[-1px] motion-reduce:animate-none"
        />
      ) : null}
      {!isLoading && !hasError && totalPages > 1 ? (
        <span className="hidden tabular-nums sm:inline">
          {` · page ${page.toLocaleString("fr-FR")} sur ${totalPages.toLocaleString("fr-FR")}`}
        </span>
      ) : null}
      {geocoding ? " · localisation en cours" : ""}
    </p>
  );
}

export function InlineTextFilter({
  label,
  icon: Icon,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="grid min-w-0 gap-1.5 text-sm">
      <span className="font-semibold text-brand-navy">{label}</span>
      <span className="flex min-h-11 min-w-0 items-center gap-2 rounded-md border border-field-border px-3 focus-within:outline-2 focus-within:outline-gold-soft">
        <Icon className="h-4 w-4 shrink-0" />
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          className="h-11 min-w-0 flex-1 bg-transparent text-sm outline-none"
        />
      </span>
    </label>
  );
}
