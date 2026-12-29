"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, lazy, useId, type ReactNode } from "react";
import { usePublicPathname } from "@/hooks/use-public-pathname";
import { HEARINGS_DEPARTMENT_PARAM, validHearingDepartment } from "@/lib/hearings-department";
import { RelativeDay } from "./relative-day";

// L'invitation à créer une alerte n'apparaît qu'une fois un département choisi : son code (session,
// formulaire) n'entre pas dans le JavaScript initial de la page.
const SectorAlertCta = lazy(() =>
  import("@/components/SectorAlertCta").then((module) => ({ default: module.SectorAlertCta })),
);

const count = new Intl.NumberFormat("fr-FR");

/** Les jours de la première fenêtre ouverts d'emblée sans filtre : les autres se déplient d'un clic. */
const OPEN_DAYS_WITHOUT_FILTER = 2;

export type HearingDepartmentOption = { code: string; label: string; count: number };

/**
 * Les audiences telles que le serveur les a mises en page (voir `hearings-rows.tsx`) : chaque ligne
 * est un élément déjà rendu, le navigateur ne fait que choisir lesquelles montrer.
 */
export type ListedHearing = {
  id: string;
  department: string | null;
  /** Fuseau du lieu d'une audience d'outre-mer ; absent à l'heure de Paris. */
  timeZone?: string;
  row: ReactNode;
};
export type ListedGroup = { key: string; heading: ReactNode; hearings: ListedHearing[] };
export type ListedDay = { dayKey: string; label: string; groups: ListedGroup[] };
/** Un jour du calendrier ; `month` au premier jour affiché et au premier de chaque mois. */
export type CalendarDay = {
  dayKey: string;
  number: number;
  weekday: string;
  month: string | null;
  weekend: boolean;
};
export type ListedWindows = {
  calendar: CalendarDay[];
  weekDays: number;
  windowDays: number;
  week: ListedDay[];
  later: ListedDay[];
};

type FilteredDay = ListedDay & { count: number };

function hearingWord(total: number): string {
  return total > 1 ? "audiences" : "audience";
}

/** Les jours réduits aux audiences d'un département (aucun filtre : tous), jours et tribunaux vides retirés. */
function filterDays(days: readonly ListedDay[], department: string | null): FilteredDay[] {
  const result: FilteredDay[] = [];
  for (const day of days) {
    const groups = day.groups
      .map((group) => ({
        ...group,
        hearings: department
          ? group.hearings.filter((hearing) => hearing.department === department)
          : group.hearings,
      }))
      .filter((group) => group.hearings.length > 0);
    const total = groups.reduce((sum, group) => sum + group.hearings.length, 0);
    if (total > 0) result.push({ ...day, groups, count: total });
  }
  return result;
}

function totalOf(days: readonly FilteredDay[]): number {
  return days.reduce((sum, day) => sum + day.count, 0);
}

const POINT = 8;
const PITCH = 11;

/** Une audience, un point : `count` points posés sur la ligne de base, `perRow` par rangée. */
function pointColumn(count: number, perRow: number, rows: number): string {
  let path = "";
  for (let row = 0; row * perRow < count; row += 1) {
    const points = Math.min(perRow, count - row * perRow);
    path += `M0 ${(rows - row) * PITCH - PITCH + POINT / 2}H${points * PITCH - (PITCH - POINT)}`;
  }
  return path;
}

/** Ouvre le jour choisi dans le calendrier : le lien, lui, y amène. */
function openDay(dayKey: string) {
  const day = document.getElementById(`jour-${dayKey}`)?.closest("details");
  if (day) day.open = true;
}

/** Les 30 jours, une colonne de points par jour ; chaque jour qui a des audiences mène à sa liste. */
function Calendar({
  listing,
  week,
  later,
}: {
  listing: ListedWindows;
  week: readonly FilteredDay[];
  later: readonly FilteredDay[];
}) {
  const weekKeys = new Set(week.map((day) => day.dayKey));
  const counts = new Map<string, number>();
  for (const day of [...week, ...later]) {
    counts.set(day.dayKey, (counts.get(day.dayKey) ?? 0) + day.count);
  }
  // La taille d'un point vient de la liste entière : elle ne change pas avec le département choisi.
  const highest = Math.max(
    1,
    ...[...listing.week, ...listing.later].map((day) =>
      day.groups.reduce((sum, group) => sum + group.hearings.length, 0),
    ),
  );
  // Trois points de front ; plus quand un jour très chargé dépasserait environ six fois sa largeur.
  const perRow = Math.max(3, Math.ceil(Math.sqrt(highest / 6)));
  const rows = Math.ceil(highest / perRow);
  const labels = new Map([...week, ...later].map((day) => [day.dayKey, day.label]));
  return (
    <div className="on-dark bg-ink-black py-14">
      <div className="mb-9 flex flex-wrap justify-between gap-x-12 gap-y-3 px-(--page-gutter)">
        {[
          { key: "week", title: weekTitle(listing), total: totalOf(week), color: "bg-gold" },
          { key: "later", title: laterTitle(listing), total: totalOf(later), color: "bg-current" },
        ].map(({ key, title, total, color }) => (
          <p key={key} className="flex items-center gap-2.5">
            <span aria-hidden className={`size-2.5 ${color}`} />
            {title} · {count.format(total)} {hearingWord(total)}
          </p>
        ))}
      </div>
      <ol className="flex gap-1.5 overflow-x-auto px-(--page-gutter) pb-2">
        {listing.calendar.map((day) => {
          const total = counts.get(day.dayKey) ?? 0;
          const column = (
            <>
              <svg
                viewBox={`0 0 ${perRow * PITCH - (PITCH - POINT)} ${rows * PITCH - (PITCH - POINT)}`}
                className={`mb-3 block w-full ${weekKeys.has(day.dayKey) ? "text-(--gold)" : ""}`}
                aria-hidden
              >
                <path
                  d={pointColumn(total, perRow, rows)}
                  stroke="currentColor"
                  strokeWidth={POINT}
                  strokeDasharray={`${POINT} ${PITCH - POINT}`}
                />
              </svg>
              <span className="figure block text-2xl">{day.number}</span>
              <span className="block text-caption">{day.weekday}</span>
              <span className="block min-h-[1.5em] text-caption">{day.month}</span>
            </>
          );
          return (
            <li
              key={day.dayKey}
              className={`flex-1 max-lg:min-w-10 ${day.weekend || total === 0 ? "text-ink-soft" : ""}`}
            >
              {total > 0 ? (
                <a
                  href={`#jour-${day.dayKey}`}
                  onClick={() => openDay(day.dayKey)}
                  aria-label={`${labels.get(day.dayKey)} : ${count.format(total)} ${hearingWord(total)}`}
                  className="block hover:bg-brand-navy-soft hover:shadow-[0_0_0_0.375rem_var(--brand-navy-soft)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--gilt)"
                >
                  {column}
                </a>
              ) : (
                column
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function weekTitle({ weekDays }: ListedWindows): string {
  return `Dans les ${weekDays} prochains jours`;
}

function laterTitle({ weekDays, windowDays }: ListedWindows): string {
  return `Du ${weekDays + 1}e au ${windowDays}e jour`;
}

/** Une fenêtre d'audiences. Son titre se lit dans la légende du calendrier : ici, pour les lecteurs d'écran. */
function HearingWindow({
  id,
  title,
  days,
  openAll,
  openFirst,
}: {
  id: string;
  title: string;
  days: readonly FilteredDay[];
  /** Tous les jours ouverts (liste filtrée, donc courte). */
  openAll: boolean;
  /** Nombre de premiers jours ouverts quand `openAll` est faux. */
  openFirst: number;
}) {
  const total = totalOf(days);
  if (total === 0) return null;
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="sr-only">
        {title} · {count.format(total)} {hearingWord(total)}
      </h2>
      {days.map((day, index) => (
        // Un jour par bloc repliable : 800 lignes d'un coup faisaient une page de 79 000 px. Le contenu
        // reste dans le HTML (lisible par les robots) ; « ouvert » ne dépend que de l'écran.
        <section key={`${day.dayKey}-${openAll}`} aria-labelledby={`jour-${day.dayKey}`}>
          <details
            open={openAll || index < openFirst}
            className="group border-t border-rule open:pb-12 lg:open:grid lg:open:grid-cols-[21rem_minmax(0,1fr)] lg:open:gap-x-16 lg:open:pt-12"
          >
            <summary className="flex cursor-pointer list-none items-baseline justify-between gap-6 py-5 lg:group-open:sticky lg:group-open:top-28 lg:group-open:block lg:group-open:self-start lg:group-open:py-0 [&::-webkit-details-marker]:hidden">
              <h3
                id={`jour-${day.dayKey}`}
                className="title-row scroll-mt-32 group-open:text-[clamp(2rem,3.1vw,3.125rem)] group-open:leading-none"
              >
                <RelativeDay
                  dayKey={day.dayKey}
                  label={day.label}
                  timeZones={day.groups.flatMap((group) =>
                    group.hearings.map((hearing) => hearing.timeZone),
                  )}
                />{" "}
                <span className="font-sans text-base font-normal tracking-normal whitespace-nowrap text-ink-soft group-open:mt-3 group-open:block max-lg:block">
                  <span className="group-open:sr-only max-lg:sr-only">· </span>
                  {count.format(day.count)} {hearingWord(day.count)}
                </span>
              </h3>
              <span className="text-action group-open:hidden">Afficher</span>
            </summary>
            <div className="grid gap-9">
              {day.groups.map((group) => (
                <div key={group.key}>
                  {group.heading}
                  <ul className="divide-y divide-rule border-y border-rule">
                    {group.hearings.map((hearing) => (
                      <li key={hearing.id}>{hearing.row}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </details>
        </section>
      ))}
    </section>
  );
}

/** Liste déroulante des départements ; sans script (avant l'hydratation) elle reste visible et grisée. */
function DepartmentFilter({
  departments,
  value,
  onChange,
  disabled,
}: {
  departments: readonly HearingDepartmentOption[];
  value: string | null;
  onChange?: (code: string | null) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="text-note font-semibold">
        Département
      </label>
      <select
        id={id}
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => onChange?.(event.target.value || null)}
        className="field-line min-h-14 cursor-pointer font-display text-2xl font-medium lg:text-[1.75rem]"
      >
        <option value="">Tous les départements</option>
        {departments.map((department) => (
          <option key={department.code} value={department.code}>
            {department.label} · {count.format(department.count)} {hearingWord(department.count)}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * Les deux fenêtres d'audiences pour un département donné (ou tous). Sans script (rendu du serveur,
 * ou avant l'hydratation) c'est la liste complète : le HTML garde toutes les audiences pour les
 * moteurs de recherche, la page n'est qu'un peu plus lourde.
 */
export function HearingsListing({
  listing,
  departments,
  department,
  onDepartmentChange,
}: {
  listing: ListedWindows;
  departments: readonly HearingDepartmentOption[];
  department: string | null;
  /** Absent avant l'hydratation : le filtre est alors grisé. */
  onDepartmentChange?: (code: string | null) => void;
}) {
  const week = filterDays(listing.week, department);
  const later = filterDays(listing.later, department);
  const total = totalOf(week) + totalOf(later);
  const option = departments.find((candidate) => candidate.code === department);
  return (
    <>
      <Calendar listing={listing} week={week} later={later} />

      {departments.length > 0 ? (
        <section
          aria-label="Filtrer par département"
          className="grid gap-x-16 gap-y-5 px-(--page-gutter) py-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-end"
        >
          <DepartmentFilter
            departments={departments}
            value={department}
            onChange={onDepartmentChange}
            disabled={!onDepartmentChange}
          />
          {department && option ? (
            <p className="max-w-[34rem] text-ink-soft" role="status">
              {count.format(total)} {hearingWord(total)} dans le département {option.label}.{" "}
              <button
                type="button"
                onClick={() => onDepartmentChange?.(null)}
                className="cursor-pointer font-semibold text-gold-text underline underline-offset-4"
              >
                Voir tous les départements
              </button>
            </p>
          ) : (
            <p className="max-w-[34rem] text-ink-soft">
              Choisissez un département pour ne voir que ses audiences et être prévenu de ses
              nouvelles ventes.
            </p>
          )}
        </section>
      ) : null}

      <div className="px-(--page-gutter)">
        <HearingWindow
          id="sept-jours"
          title={weekTitle(listing)}
          days={week}
          openAll={department !== null}
          openFirst={OPEN_DAYS_WITHOUT_FILTER}
        />
        <HearingWindow
          id="trente-jours"
          title={laterTitle(listing)}
          days={later}
          openAll={department !== null}
          openFirst={0}
        />
        {department && total === 0 ? (
          <section
            aria-labelledby="aucune-departement"
            className="max-w-[45rem] border-t border-rule py-14"
          >
            <h2 id="aucune-departement" className="title-section">
              Aucune audience dans ce département
            </h2>
            <p className="mt-5 text-ink-soft">
              Aucune vente au tribunal n’y a, pour le moment, une date d’audience annoncée dans les{" "}
              {listing.windowDays} prochains jours.
            </p>
          </section>
        ) : null}
      </div>

      {department ? (
        <div className="on-dark mt-6 bg-brand-navy-soft px-(--page-gutter) py-16 lg:py-24">
          <Suspense fallback={null}>
            <SectorAlertCta
              criteria={{ department }}
              intro={`Recevez les nouvelles ventes du département ${option?.label ?? department}, dont les prochaines audiences.`}
            />
          </Suspense>
        </div>
      ) : null}
    </>
  );
}

/**
 * La liste filtrée par `?departement=` : le choix est dans l'adresse (partageable, bouton retour). Lue
 * dans le navigateur pour que la page reste produite à l'avance et mise en cache ; la frontière
 * Suspense de la page garde, en attendant, la liste complète.
 */
export function HearingsFilteredListing({
  listing,
  departments,
}: {
  listing: ListedWindows;
  departments: readonly HearingDepartmentOption[];
}) {
  const router = useRouter();
  const pathname = usePublicPathname();
  const searchParams = useSearchParams();
  const department = validHearingDepartment(
    searchParams.get(HEARINGS_DEPARTMENT_PARAM),
    departments,
  );

  function change(code: string | null) {
    const next = new URLSearchParams(searchParams.toString());
    if (code) next.set(HEARINGS_DEPARTMENT_PARAM, code);
    else next.delete(HEARINGS_DEPARTMENT_PARAM);
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }

  return (
    <HearingsListing
      listing={listing}
      departments={departments}
      department={department}
      onDepartmentChange={change}
    />
  );
}
