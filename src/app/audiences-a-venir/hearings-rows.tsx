import Link from "next/link";
import ChevronRight from "lucide-react/dist/esm/icons/chevron-right.js";
import { SaleDetailLink } from "@/components/SaleDetailLink";
import { addDays } from "@/lib/calendar-day";
import {
  formatStartingPrice,
  formatWeekdayDate,
  propertyTypeLabel,
  unbrokenTime,
} from "@/lib/format";
import { localToday } from "@/lib/paris-time";
import {
  HEARINGS_WEEK_DAYS,
  HEARINGS_WINDOW_DAYS,
  type HearingDay,
  type HearingWindows,
} from "@/lib/upcoming-hearings";
import type { CalendarDay, ListedDay, ListedWindows } from "./hearings-list";

function listDay(day: HearingDay, tribunalPaths: Readonly<Record<string, string>>): ListedDay {
  return {
    dayKey: day.dayKey,
    // « (aujourd’hui) » et « (demain) » s'ajoutent dans le navigateur (`RelativeDay`).
    label: formatWeekdayDate(day.dayKey),
    groups: day.tribunals.map((group) => {
      const tribunalPath = group.tribunalCode ? tribunalPaths[group.tribunalCode] : null;
      return {
        key: group.key,
        heading: (
          <h4 className="mb-3 font-sans text-base font-semibold tracking-normal">
            {tribunalPath ? (
              <Link
                href={tribunalPath}
                className="underline underline-offset-4 hover:text-gold-text"
              >
                {group.label}
              </Link>
            ) : (
              group.label
            )}
          </h4>
        ),
        hearings: group.hearings.map((hearing) => ({
          id: hearing.id,
          department: hearing.department?.trim() || null,
          timeZone: hearing.timeZone,
          row: (
            <SaleDetailLink
              saleId={hearing.id.toLowerCase()}
              returnTo="/audiences-a-venir"
              className="group/row grid grid-cols-[minmax(0,1fr)_auto_1rem] items-center gap-x-5 py-3.5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_12.5rem_1rem] lg:py-4"
            >
              <span className="title-row group-hover/row:text-gold-text">
                {hearing.city || "Commune à confirmer"}
                {hearing.department ? ` (${hearing.department})` : ""}
              </span>
              <span className="text-note text-ink-soft max-lg:row-start-2">
                {propertyTypeLabel(hearing.propertyType)},{" "}
                {hearing.time ? `à ${unbrokenTime(hearing.time)}` : "heure à confirmer"}
              </span>
              <span className="text-right whitespace-nowrap max-lg:row-span-2">
                <span className="block text-sm text-ink-soft">Mise à prix </span>
                <span className="text-lg font-semibold tabular-nums">
                  {formatStartingPrice(hearing.startingPriceEur)}
                </span>
              </span>
              <ChevronRight
                aria-hidden
                className="size-4 text-ink-soft max-lg:col-start-3 max-lg:row-span-2 max-lg:row-start-1"
              />
            </SaleDetailLink>
          ),
        })),
      };
    }),
  };
}

const WEEKDAY = new Intl.DateTimeFormat("fr-FR", { weekday: "short", timeZone: "UTC" });
const MONTH = new Intl.DateTimeFormat("fr-FR", { month: "short", timeZone: "UTC" });

/**
 * Les jours du calendrier : les 30 prochains à l'heure de Paris, élargis au jour d'une audience
 * d'outre-mer dont la date locale a déjà (ou pas encore) changé.
 */
function calendarDays(windows: HearingWindows, now: Date): CalendarDay[] {
  const today = localToday(now, undefined);
  const keys = [
    today,
    addDays(today, HEARINGS_WINDOW_DAYS - 1),
    ...[...windows.week, ...windows.later].map((day) => day.dayKey),
  ].sort();
  const last = keys.at(-1)!;
  const days: CalendarDay[] = [];
  for (let dayKey = keys[0]!; dayKey <= last; dayKey = addDays(dayKey, 1)) {
    const date = new Date(`${dayKey}T00:00:00Z`);
    days.push({
      dayKey,
      number: date.getUTCDate(),
      weekday: WEEKDAY.format(date),
      month: days.length === 0 || date.getUTCDate() === 1 ? MONTH.format(date) : null,
      weekend: date.getUTCDay() % 6 === 0,
    });
  }
  return days;
}

/**
 * Les audiences mises en page par le serveur (lien de chaque fiche, tribunal, prix, libellés) :
 * le filtre par département, qui s'exécute dans le navigateur, ne reçoit que ces lignes déjà
 * prêtes et ne charge ni le formatage ni le calcul des audiences (budget de JavaScript initial).
 */
export function listHearings(
  windows: HearingWindows,
  tribunalPaths: Readonly<Record<string, string>>,
  now: Date,
): ListedWindows {
  return {
    calendar: calendarDays(windows, now),
    weekDays: HEARINGS_WEEK_DAYS,
    windowDays: HEARINGS_WINDOW_DAYS,
    week: windows.week.map((day) => listDay(day, tribunalPaths)),
    later: windows.later.map((day) => listDay(day, tribunalPaths)),
  };
}
