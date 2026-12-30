import { clockZone } from "@/lib/sale-timezone";

/**
 * Heure de Paris (Europe/Paris), fuseau de l'application : jour civil d'un instant, minuit de Paris en
 * UTC, début du jour et « date passée ». Les fonctions `local…` suivent la même règle sur le lieu d'une
 * vente d'outre-mer (`saleTimeZone`), et à Paris sans fuseau. Le calcul sur des jours « AAAA-MM-JJ »
 * sans fuseau (écart, ajout, validité) est dans `calendar-day.ts`.
 */

export const PARIS_TIME_ZONE = "Europe/Paris";

function clock(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });
}

// Un seul format pour Paris : ce module est dans le JavaScript initial des pages (fiche, exemple, compte).
const PARIS_CLOCK = clock(PARIS_TIME_ZONE);

function wallParts(instant: Date | number, timeZone = PARIS_TIME_ZONE): Record<string, string> {
  const parts: Record<string, string> = {};
  const format = timeZone === PARIS_TIME_ZONE ? PARIS_CLOCK : clock(timeZone);
  for (const { type, value } of format.formatToParts(instant)) parts[type] = value;
  return parts;
}

/** Jour civil à Paris (« 2026-11-06 ») de cet instant. */
export function parisDateKey(instant: Date): string {
  return localToday(instant, undefined);
}

/** Jour civil de `now` sur le lieu d'une vente. */
export function localToday(now: Date, timeZone: string | undefined): string {
  const { year, month, day } = wallParts(now, timeZone);
  return `${year}-${month}-${day}`;
}

/** Jour civil d'une date de vente sur son lieu ; minuit UTC est un jour sans heure (`clockZone`). */
export function localDateKey(date: Date | string, timeZone: string | undefined): string {
  return localToday(new Date(date), clockZone(date, timeZone));
}

/** Jour civil à Paris d'une date écrite (ISO ou tout texte que `Date` lit) ; `null` sinon. */
export function parisDateKeyOrNull(value: string | null | undefined): string | null {
  return localDateKeyOrNull(value, undefined);
}

export function localDateKeyOrNull(
  value: string | null | undefined,
  timeZone: string | undefined,
): string | null {
  if (!value) return null;
  return Number.isFinite(Date.parse(value)) ? localDateKey(value, timeZone) : null;
}

/**
 * Instant UTC de 00 h 00 à Paris le jour `day` (AAAA-MM-JJ). L'heure affichée à Paris à 00 h 00 UTC
 * ce jour-là est le décalage (1 ou 2) : Paris ne change jamais d'heure entre minuit et 3 h, donc ce
 * décalage est aussi celui de son minuit, changements d'heure compris.
 */
export function parisMidnightUtc(day: string): Date {
  return localMidnightUtc(day, undefined);
}

/**
 * Le même calcul sur le lieu d'une vente. À l'ouest de Greenwich, 00 h 00 UTC s'y lit la veille au soir
 * (20 h pour UTC-4) : une heure après midi est un décalage négatif, et midi est UTC+12 (Wallis-et-Futuna).
 */
export function localMidnightUtc(day: string, timeZone: string | undefined): Date {
  const [year, month, date] = day.split("-").map(Number);
  const utcMidnight = Date.UTC(year, month - 1, date);
  const hour = Number(wallParts(utcMidnight, timeZone).hour);
  return new Date(utcMidnight - (hour < 13 ? hour : hour - 24) * 3_600_000);
}

/** Début (00 h 00 à Paris) du jour civil qui contient `now`. */
export function startOfParisDay(now: Date): Date {
  return parisMidnightUtc(parisDateKey(now));
}

/**
 * La date est passée : son jour civil à Paris est avant celui de `now`. Un événement d'aujourd'hui,
 * même plus tôt dans la journée, n'est pas passé. Règle de « Date de vente passée » sur la fiche.
 */
export function isPastParisDay(value: string | null | undefined, now: Date = new Date()): boolean {
  return isPastLocalDay(value, undefined, now);
}

/** La même règle, au jour civil du lieu de la vente. */
export function isPastLocalDay(
  value: string | null | undefined,
  timeZone: string | undefined,
  now: Date = new Date(),
): boolean {
  const day = localDateKeyOrNull(value, timeZone);
  return day != null && day < localToday(now, timeZone);
}
