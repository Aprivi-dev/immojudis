import { localDateKey, localToday, parisDateKey } from "@/lib/paris-time";
import { departmentCode } from "@/lib/department-code";
import { FRENCH_DEPARTMENTS } from "@/lib/departments";
import { formatDate, formatDayLongMonth } from "@/lib/format/dates";
import { formatNumber, formatPrice } from "@/lib/format/numbers";
import { propertyTypeLabel } from "@/lib/format/property-labels";
import { normalizeFrenchSearchText } from "@/lib/search/french-geo-search";
import { departmentAdjudications } from "@/lib/observatory-departments";
import { median } from "@/lib/stats";
import type { SaleVenueType } from "@/lib/types";
import { parseTimestamp as timestamp } from "@/lib/timestamp";
import { departmentIn } from "@/lib/department-grammar";
import { atPlace } from "@/lib/place-grammar";
import { isPastClosing, postponedSaleLabel } from "@/lib/postponed-sale";
import { clockZone, isDayOnly } from "@/lib/sale-timezone";

/**
 * Pages « Ventes aux enchères immobilières par département » : une page par département, qui
 * s'appuie sur les ventes à venir du catalogue public. Ce module ne contient que du calcul pur
 * (adresses, comptes, médiane, règle d'indexation, données structurées) ; la lecture de la base
 * est dans `department-pages.server.ts`.
 */
export const DEPARTMENT_PAGES_PATH = "/ventes-encheres-immobilieres";

/**
 * Durée maximale (secondes) des rendus qui peuvent déclencher la lecture complète : pages de
 * département, index et sitemap, et pages par type (`sale-landing-pages.server.ts`), qui lisent tout
 * leur filtre. Next.js exige un littéral dans chaque fichier ; les tests vérifient qu'ils valent tous
 * cette constante.
 */
export const DEPARTMENT_PAGES_MAX_DURATION_SECONDS = 60;

/** Ventes détaillées sur la page ; au-delà, le lien vers la recherche prend le relais. */
export const DEPARTMENT_PAGE_LISTED_SALES = 30;

export type DepartmentRef = { code: string; name: string; slug: string; path: string };

/** « Côte-d'Or » devient `cote-d-or`, « La Réunion » `la-reunion`. */
export function departmentSlug(name: string): string {
  return normalizeFrenchSearchText(name).replaceAll(" ", "-");
}

export const DEPARTMENTS: readonly DepartmentRef[] = FRENCH_DEPARTMENTS.map(({ code, name }) => {
  const slug = departmentSlug(name);
  return { code, name, slug, path: `${DEPARTMENT_PAGES_PATH}/${slug}` };
});

const BY_SLUG = new Map(DEPARTMENTS.map((department) => [department.slug, department]));
const BY_CODE = new Map(DEPARTMENTS.map((department) => [department.code, department]));

/** Le département d'une adresse, ou `null` : seule l'adresse exacte (en minuscules) existe. */
export function departmentFromSlug(slug: string): DepartmentRef | null {
  return BY_SLUG.get(slug) ?? null;
}

export function departmentFromCode(code: string | null | undefined): DepartmentRef | null {
  return BY_CODE.get(departmentCode(code) ?? "") ?? null;
}

/**
 * Le département d'une adresse écrite avec son numéro (`/ventes-encheres-immobilieres/13`, `2a`,
 * `971`), ou `null`. Une telle adresse n'est jamais servie : elle se redirige définitivement vers
 * l'adresse par nom. Seul un numéro est reconnu, pas un nom approchant.
 */
export function departmentFromNumberSlug(slug: string): DepartmentRef | null {
  return /^(?:\d{2,3}|2[ab])$/i.test(slug) ? departmentFromCode(slug) : null;
}

/** Lien vers la recherche des ventes du département (`/sales?department=33`). */
export function departmentSearchPath(department: Pick<DepartmentRef, "code">): string {
  return `/sales?department=${encodeURIComponent(department.code)}`;
}

/**
 * Statut d'une vente à venir. La fonction publique de recherche ne renvoie pas la colonne
 * `status` : le lecteur (`department-pages.server.ts`) repère les ventes reportées avec un second
 * appel filtré sur ce statut. Toute autre vente à venir est `scheduled`. La page d'un tribunal
 * (`get_public_tribunal_sales`) lit le statut : `unknown` y marque une vente dont la base ne connaît
 * pas le statut, qui n'est pas présentée comme « à venir » mais « à confirmer ».
 */
type DepartmentSaleStatus = "scheduled" | "postponed" | "unknown";

/** Une vente à venir du catalogue public, réduite à ce que la page affiche. */
export type DepartmentSale = {
  id: string;
  city: string | null;
  propertyType: string | null;
  /** Jour de la vente ; pour une vente ouverte aux offres plusieurs jours, sa clôture (`closing`). */
  saleDate: string | null;
  /** `saleDate` est une clôture (`saleClosesAt`) : la page le dit. */
  closing?: true;
  /** Fuseau du lieu (`saleTimeZone`) ; absent à l'heure de Paris. */
  timeZone?: string;
  startingPriceEur: number | null;
  surfaceM2: number | null;
  /** Type de vente (tribunal, notaire, État…) : il décide des mots et des prix affichés. */
  venueType: SaleVenueType | null;
  status: DepartmentSaleStatus;
  /** Nouvelle date d'une vente reportée (`postponed_new_date`) ; absente si elle n'est pas connue. */
  postponedNewDate?: string;
};

export type DepartmentSaleInput = DepartmentSale & { department: string | null };

type DepartmentTypeCount = { label: string; count: number };

/** Une commune et le nombre de ventes à venir qui s'y trouvent. */
export type DepartmentCityCount = { city: string; count: number };

/** Nombre de communes présentées dans « Communes les plus présentes ». */
const DEPARTMENT_TOP_CITIES = 5;

export type DepartmentStats = {
  code: string;
  /** Ventes à venir distinctes (un identifiant compte une fois). */
  upcomingCount: number;
  /**
   * Prochaine date de vente à venir : une date future, hors vente reportée (sa date n'est plus
   * valable). `null` sans date de ce genre.
   */
  nextSaleDate: string | null;
  /** Fuseau du lieu de cette vente ; absent à l'heure de Paris. */
  nextSaleTimeZone?: string;
  /** Cette date est la clôture d'une vente ouverte plusieurs jours. */
  nextSaleClosing?: true;
  /** Type de la vente qui porte `nextSaleDate` : il décide du mot (audience, échéance…). */
  nextSaleVenueType: SaleVenueType | null;
  /**
   * Médiane des mises à prix des seules ventes au tribunal. Une « mise à prix » est le prix de
   * départ d'une vente judiciaire ; chez un notaire le prix publié n'a pas le même statut et, pour
   * l'État, ce peut être un prix de cession : les mélanger donnerait un chiffre qui ne désigne
   * rien. `null` sans vente au tribunal chiffrée.
   */
  medianStartingPriceEur: number | null;
  /** Nombre de ventes au tribunal chiffrées sur lesquelles repose la médiane. */
  medianSampleSize: number;
  /** Types de vente présents parmi toutes les ventes ; `unknown` quand l'un n'est pas établi. */
  venueTypes: SaleVenueType[];
  /** Répartition par type de bien, la plus nombreuse d'abord. */
  types: DepartmentTypeCount[];
  /**
   * Les communes qui comptent le plus de ventes à venir (toutes les ventes du département, pas
   * seulement celles listées), la plus présente d'abord. Absent d'un catalogue mis en cache avant
   * l'ajout de ce champ : la page s'en passe.
   */
  cities?: DepartmentCityCount[];
  /** Les prochaines ventes, par date d'audience croissante. */
  sales: DepartmentSale[];
};

export type DepartmentCatalogue = {
  /** Date de lecture (ISO), pour dire « mis à jour le … ». */
  generatedAt: string;
  departments: Record<string, DepartmentStats>;
};

/**
 * Les communes les plus présentes parmi des ventes : une commune se reconnaît à son nom sans tenir
 * compte de la casse ni des espaces en trop ; le nom affiché est celui de la première vente
 * rencontrée. Une vente sans commune n'est comptée nulle part. Égalité : ordre alphabétique.
 */
export function topCities(
  sales: ReadonlyArray<Pick<DepartmentSale, "city">>,
  limit: number = DEPARTMENT_TOP_CITIES,
): DepartmentCityCount[] {
  const byKey = new Map<string, DepartmentCityCount>();
  for (const { city } of sales) {
    const label = city?.trim().replace(/\s+/g, " ");
    if (!label) continue;
    const key = label.toLocaleLowerCase("fr");
    const entry = byKey.get(key);
    if (entry) entry.count += 1;
    else byKey.set(key, { city: label, count: 1 });
  }
  return [...byKey.values()]
    .sort((a, b) => b.count - a.count || a.city.localeCompare(b.city, "fr"))
    .slice(0, limit);
}

function isTribunalSale(sale: Pick<DepartmentSale, "venueType">): boolean {
  return sale.venueType === "tribunal";
}

/** « Prochaine audience » seulement pour une vente au tribunal ; le mot suit `sale-key-facts.ts`. */
export function departmentNextDateLabel(venueType: SaleVenueType | null, closing = false): string {
  if (venueType === "tribunal") return "Prochaine audience";
  if (venueType === "state" || closing) return "Prochaine échéance";
  return "Prochaine date de vente";
}

/** Libellé du prix d'une vente : « Mise à prix » seulement au tribunal, « Prix publié » sinon. */
export function departmentPriceLabel(sale: Pick<DepartmentSale, "venueType">): string {
  return isTribunalSale(sale) ? "Mise à prix" : "Prix publié";
}

/**
 * Annonces dont la ligne de liste est identique (même commune, type, surface, date, prix et type de
 * vente) : plusieurs lots d'une même vente, ou des annonces distinctes. La liste publique n'expose ni
 * numéro de lot ni adresse (fonction `search_auction_sales_preview_v3`) : la page ne dédoublonne rien et
 * dit seulement « annonce 2 sur 4 de même description », pour que la répétition ne passe pas pour une
 * erreur. Renvoie, par identifiant, le rang et le nombre d'annonces du groupe (groupes d'au moins 2).
 */
export function identicalSaleRanks(
  sales: ReadonlyArray<
    Pick<
      DepartmentSale,
      "id" | "city" | "propertyType" | "surfaceM2" | "saleDate" | "startingPriceEur" | "venueType"
    >
  >,
): Map<string, { rank: number; of: number }> {
  const groups = new Map<string, string[]>();
  for (const sale of sales) {
    const key = JSON.stringify([
      sale.city?.trim().toLowerCase() ?? null,
      sale.propertyType,
      sale.surfaceM2,
      sale.saleDate,
      sale.startingPriceEur,
      sale.venueType,
    ]);
    groups.set(key, [...(groups.get(key) ?? []), sale.id]);
  }
  const ranks = new Map<string, { rank: number; of: number }>();
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    ids.forEach((id, index) => ranks.set(id, { rank: index + 1, of: ids.length }));
  }
  return ranks;
}

/** Le mot de la date d'une vente, comme `sale-key-facts.ts` (audience, séance, échéance). */
function saleDateWord(venueType: SaleVenueType | null): string {
  if (venueType === "tribunal") return "audience";
  if (venueType === "notary") return "séance";
  if (venueType === "state") return "échéance";
  return "vente";
}

/**
 * Vrai pour une date passée. Un jour seul est enregistré à minuit UTC (`isDayOnly`) : il n'est passé que le
 * lendemain, à Paris, pas dès le matin même.
 */
export function isPastSaleDate(value: string | null, now: Date): boolean {
  const time = timestamp(value);
  if (value == null || time == null) return false;
  return isDayOnly(value)
    ? parisDateKey(new Date(time)) < parisDateKey(now)
    : time <= now.getTime();
}

/** Une clôture est passée à son heure (`isPastClosing`), une date de vente selon `isPastSaleDate`. */
function isPastSale(
  { saleDate, closing, timeZone }: Pick<DepartmentSale, "saleDate" | "closing" | "timeZone">,
  now: Date,
): boolean {
  return closing ? isPastClosing(saleDate, timeZone, now) : isPastSaleDate(saleDate, now);
}

type DatedDepartmentSale = Pick<
  DepartmentSale,
  "venueType" | "status" | "saleDate" | "closing" | "postponedNewDate" | "timeZone"
>;

/**
 * Date d'une vente pour une ligne de liste, ou `null` sans date. « audience le … » seulement au
 * tribunal, « clôture le … » pour une vente ouverte plusieurs jours ; une vente reportée ne dit que sa nouvelle date (`postponedSaleLabel`), une date passée
 * n'est pas annoncée comme à venir (mêmes mots que `listingSaleStatus`).
 */
export function departmentSaleDateText(
  sale: DatedDepartmentSale,
  formatted: { date: string | null; time: string | null },
  now: Date = new Date(),
): string | null {
  if (sale.status === "postponed") {
    return postponedSaleLabel(sale.postponedNewDate, sale.timeZone, now);
  }
  if (!formatted.date) return null;
  if (isPastSale(sale, now)) return "Date de vente passée";
  return `${sale.closing ? "clôture" : saleDateWord(sale.venueType)} le ${formatted.date}${formatted.time ? ` à ${formatted.time}` : ""}`;
}

/**
 * Heure d'une vente pour une ligne de liste dont la date est déjà affichée à part (pavé de date) :
 * « audience à 14 h 00 », « séance, heure à confirmer »… Mêmes mots et mêmes cas que
 * `departmentSaleDateText` : une vente reportée ne dit que sa nouvelle date, une date passée
 * n'est pas annoncée comme à venir. `null` sans date.
 */
export function departmentSaleTimeText(
  sale: DatedDepartmentSale,
  time: string | null,
  now: Date = new Date(),
): string | null {
  if (sale.status === "postponed") {
    return postponedSaleLabel(sale.postponedNewDate, sale.timeZone, now);
  }
  if (timestamp(sale.saleDate) == null) return null;
  if (isPastSale(sale, now)) return "Date de vente passée";
  // Sans heure, une clôture est à la fin du jour.
  if (sale.closing) return time ? `clôture à ${time}` : "clôture";
  const word = saleDateWord(sale.venueType);
  return time ? `${word} à ${time}` : `${word}, heure à confirmer`;
}

/**
 * Libellé de la pastille du type de vente d'une ligne de liste ; `null` quand le type n'est pas
 * établi (aucune pastille plutôt qu'une supposition).
 */
export function departmentVenueLabel(venueType: SaleVenueType | null): string | null {
  if (venueType === "tribunal") return "Au tribunal";
  if (venueType === "notary") return "Chez le notaire";
  if (venueType === "state") return "Vente de l’État";
  return null;
}

// ── Communes à arrondissements ────────────────────────────────────────────

const ARRONDISSEMENT_CITIES: Readonly<Record<string, readonly [name: string, count: number]>> = {
  paris: ["Paris", 20],
  lyon: ["Lyon", 9],
  marseille: ["Marseille", 16],
};

// « Paris 13ème », « Paris 13e Arrondissement », « PARIS 13E », « Marseille 1er Arr. », « Lyon - 3 ».
const ARRONDISSEMENT_PATTERN =
  /^(paris|lyon|marseille)(?:\s*-\s*|\s+)0?(\d{1,2})\s*(?:ième|ieme|ème|eme|er|re|e|è)?(?:\s+arr(?:ondissement|\.)?)?$/iu;

/**
 * Nom de commune tel que les pages par département l'affichent et le regroupent : les espaces sont
 * resserrés, et les arrondissements de Paris, Lyon et Marseille prennent une seule écriture
 * (« Paris 13ème » et « Paris 13e Arrondissement » deviennent « Paris 13e », « Marseille 1er
 * Arrondissement » « Marseille 1er », « MARSEILLE » « Marseille »), pour qu'un même arrondissement
 * ne soit pas compté deux fois dans « Communes les plus présentes ». Un numéro hors des
 * arrondissements de la ville est laissé tel quel. Les données en base ne changent pas.
 */
export function normalizeDepartmentCity(city: string | null | undefined): string | null {
  const label = city?.trim().replace(/\s+/g, " ");
  if (!label) return null;
  const match = ARRONDISSEMENT_PATTERN.exec(label);
  if (match) {
    const [name, count] = ARRONDISSEMENT_CITIES[match[1].toLowerCase()];
    const number = Number(match[2]);
    if (number >= 1 && number <= count) return `${name} ${number === 1 ? "1er" : `${number}e`}`;
    return label;
  }
  return ARRONDISSEMENT_CITIES[label.toLowerCase()]?.[0] ?? label;
}

// ── Dates d'une liste de ventes (heure de Paris) ─────────────────────────

/** Vrai quand la date tombe le même jour calendaire que `now`, sur le lieu de la vente. */
export function isSaleToday(
  value: string | null,
  timeZone: string | undefined,
  now: Date = new Date(),
): boolean {
  // Le texte, pas un `Date` : son décalage distingue une clôture d'outre-mer d'un jour seul (`isDayOnly`).
  return (
    value != null &&
    timestamp(value) != null &&
    localDateKey(value, timeZone) === localToday(now, timeZone)
  );
}

/** Pavé de date d'une ligne de liste : « 6 » et « nov. », sur le lieu de la vente. `null` sans date. */
export function saleDateBlock(
  value: string | null,
  timeZone: string | undefined,
): { day: string; month: string } | null {
  const time = timestamp(value);
  if (value == null || time == null) return null;
  const date = new Date(time);
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("fr-FR", {
      ...options,
      timeZone: clockZone(value, timeZone),
    }).format(date);
  return { day: part({ day: "numeric" }), month: part({ month: "short" }) };
}

/** Lundi de la semaine d'un jour civil (`AAAA-MM-JJ`), en jour UTC à minuit. */
function weekStart(dayKey: string): Date {
  const [year, month, day] = dayKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const fromMonday = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - fromMonday);
  return date;
}

export type DepartmentSaleWeek<T extends DepartmentSale = DepartmentSale> = {
  /** Lundi de la semaine (`AAAA-MM-JJ`), ou `later` pour les ventes sans date valable. */
  key: string;
  label: string;
  sales: T[];
};

/**
 * Regroupe des ventes (déjà triées par date) par semaine du lundi au dimanche, à Paris : « Semaine
 * en cours », puis « Semaine du 9 novembre » (l'année n'est écrite que si elle diffère de celle de
 * `now`). Une vente reportée, sans date, ou d'une semaine déjà passée va dans un dernier groupe
 * « Date à confirmer ». Les ventes gardent leurs autres champs (le département d'une liste nationale).
 */
export function groupDepartmentSalesByWeek<T extends DepartmentSale>(
  sales: readonly T[],
  now: Date = new Date(),
): DepartmentSaleWeek<T>[] {
  const current = weekStart(parisDateKey(now));
  const currentKey = current.toISOString().slice(0, 10);
  const currentYear = Number(parisDateKey(now).slice(0, 4));
  const weeks = new Map<string, DepartmentSaleWeek<T>>();
  const later: T[] = [];
  for (const sale of sales) {
    const time = timestamp(sale.saleDate);
    if (sale.status === "postponed" || sale.saleDate == null || time == null) {
      later.push(sale);
      continue;
    }
    const start = weekStart(localDateKey(sale.saleDate, sale.timeZone));
    const key = start.toISOString().slice(0, 10);
    if (key < currentKey) {
      later.push(sale);
      continue;
    }
    let week = weeks.get(key);
    if (!week) {
      const label =
        key === currentKey
          ? "Semaine en cours"
          : `Semaine du ${
              start.getUTCFullYear() !== currentYear ? formatDate(key) : formatDayLongMonth(key)
            }`;
      week = { key, label, sales: [] };
      weeks.set(key, week);
    }
    week.sales.push(sale);
  }
  const ordered = [...weeks.values()].sort((a, b) => a.key.localeCompare(b.key));
  return later.length
    ? [...ordered, { key: "later", label: "Date à confirmer", sales: later }]
    : ordered;
}

/** Vrai pour une vente dont la date est à venir et valable (la date d'une vente reportée ne l'est plus). */
function isDatedAhead(
  sale: Pick<DepartmentSale, "status" | "saleDate" | "closing" | "timeZone">,
  now: Date,
): boolean {
  return sale.status !== "postponed" && timestamp(sale.saleDate) != null && !isPastSale(sale, now);
}

/**
 * Les ventes du prochain jour de vente (jour civil sur leur lieu), la plus proche d'abord : ni reportée, ni
 * passée, ni sans date. Vide quand aucune date valable n'est connue.
 */
export function nextDaySales<
  T extends Pick<DepartmentSale, "status" | "saleDate" | "closing" | "timeZone">,
>(sales: readonly T[], now: Date = new Date()): T[] {
  const time = (sale: T) => Date.parse(sale.saleDate!);
  const ahead = sales.filter((sale) => isDatedAhead(sale, now)).sort((a, b) => time(a) - time(b));
  const day = (sale: T) => localDateKey(sale.saleDate!, sale.timeZone);
  return ahead.filter((sale) => day(sale) === day(ahead[0]));
}

export function positivePrice(value: number | null): value is number {
  return value != null && Number.isFinite(value) && value > 0;
}

/**
 * Ordre des listes de ventes à venir : date de vente croissante, les ventes sans date à la fin,
 * puis l'identifiant. La liste est triée ici une fois toutes ses pages lues et ses doublons
 * retirés : elle ne dépend pas de l'ordre de lecture. Pages de département et pages par type de
 * vente ou de bien (`sale-landing-pages.server.ts`).
 */
export function compareSalesByDate(
  a: Pick<DepartmentSale, "id" | "saleDate">,
  b: Pick<DepartmentSale, "id" | "saleDate">,
): number {
  const left = timestamp(a.saleDate);
  const right = timestamp(b.saleDate);
  if (left == null && right == null) return a.id.localeCompare(b.id);
  if (left == null) return 1;
  if (right == null) return -1;
  return left - right || a.id.localeCompare(b.id);
}

/**
 * Regroupe les ventes publiques par département. Un identifiant de vente est compté une seule
 * fois (la pagination de la recherche ne peut donc pas gonfler un compte) ; une vente dont le
 * département n'est pas reconnu n'est dans aucune page, comme elle n'est dans aucun filtre
 * `?department=` de la recherche.
 */
export function aggregateDepartments(
  rows: readonly DepartmentSaleInput[],
  now: Date = new Date(),
): DepartmentCatalogue {
  const seen = new Set<string>();
  const byDepartment = new Map<string, DepartmentSale[]>();
  for (const { department, ...row } of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const code = departmentFromCode(department)?.code;
    if (!code) continue;
    // Une seule écriture par arrondissement : la liste, les communes et les doublons s'y fient.
    const sale = { ...row, city: normalizeDepartmentCity(row.city) };
    byDepartment.set(code, [...(byDepartment.get(code) ?? []), sale]);
  }

  const departments: Record<string, DepartmentStats> = {};
  for (const [code, sales] of byDepartment) {
    const sorted = [...sales].sort(compareSalesByDate);
    const typeCounts = new Map<string, number>();
    for (const sale of sorted) {
      const label = propertyTypeLabel(sale.propertyType);
      typeCounts.set(label, (typeCounts.get(label) ?? 0) + 1);
    }
    const nextSale = sorted.find((sale) => isDatedAhead(sale, now));
    const tribunalPrices = sorted
      .filter(isTribunalSale)
      .map((sale) => sale.startingPriceEur)
      .filter(positivePrice);
    departments[code] = {
      code,
      upcomingCount: sorted.length,
      nextSaleDate: nextSale?.saleDate ?? null,
      nextSaleTimeZone: nextSale?.timeZone,
      nextSaleClosing: nextSale?.closing,
      nextSaleVenueType: nextSale?.venueType ?? null,
      medianStartingPriceEur: median(tribunalPrices),
      medianSampleSize: tribunalPrices.length,
      venueTypes: [...new Set(sorted.map((sale) => sale.venueType ?? "unknown"))],
      types: [...typeCounts]
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "fr")),
      cities: topCities(sorted),
      sales: sorted.slice(0, DEPARTMENT_PAGE_LISTED_SALES),
    };
  }
  return { generatedAt: now.toISOString(), departments };
}

/** Nombre de ventes à venir d'un département dans le catalogue (0 s'il n'en a aucune). */
export function departmentSaleCount(catalogue: DepartmentCatalogue, code: string): number {
  return catalogue.departments[code]?.upcomingCount ?? 0;
}

/** En dessous, la page complète ses propres ventes avec celles des départements limitrophes. */
const DEPARTMENT_FEW_SALES = 3;

export function hasFewDepartmentSales(upcomingCount: number): boolean {
  return upcomingCount < DEPARTMENT_FEW_SALES;
}

/** Ventes des départements limitrophes montrées sur une page qui a peu de ventes. */
export const DEPARTMENT_NEARBY_SALES = 6;

/**
 * Les prochaines ventes datées des départements `codes`, la plus proche d'abord. Une seule par groupe
 * d'annonces identiques : les lots d'une même audience prendraient toute la place.
 */
export function nearbyDepartmentSales(
  catalogue: DepartmentCatalogue,
  codes: readonly string[],
  now: Date = new Date(),
): DepartmentSaleInput[] {
  const sales = codes
    .flatMap((code) =>
      (catalogue.departments[code]?.sales ?? []).map((sale) => ({ ...sale, department: code })),
    )
    .filter((sale) => isDatedAhead(sale, now))
    .sort(compareSalesByDate);
  const ranks = identicalSaleRanks(sales);
  return sales
    .filter((sale) => (ranks.get(sale.id)?.rank ?? 1) === 1)
    .slice(0, DEPARTMENT_NEARBY_SALES);
}

/**
 * Vrai quand la page du département peut être indexée et figurer au sitemap : elle annonce au moins une
 * vente, ou elle a un contenu qui ne dépend pas du stock du jour (les adjudications enregistrées
 * depuis 2014). Un seuil sur les seules ventes à venir faisait entrer et sortir de l'index les pages des
 * petits départements. Sans l'un ni l'autre, la page reste consultable, en `noindex, follow`.
 */
export function isDepartmentPageIndexable(code: string, upcomingCount: number): boolean {
  return upcomingCount > 0 || departmentAdjudications(code) != null;
}

/**
 * Les départements dont la page est indexable, dans l'ordre des codes. Sans catalogue (base
 * indisponible), ceux que leur historique suffit à indexer.
 */
export function indexableDepartments(catalogue: DepartmentCatalogue | null): DepartmentRef[] {
  return DEPARTMENTS.filter(({ code }) =>
    isDepartmentPageIndexable(code, catalogue ? departmentSaleCount(catalogue, code) : 0),
  );
}

/**
 * `ItemList` schema.org des ventes listées sur une page de département. Absolue, dans l'ordre
 * de la page ; `null` sans vente.
 */
export function departmentItemListStructuredData(
  origin: string,
  sales: readonly Pick<DepartmentSale, "id">[],
): Record<string, unknown> | null {
  if (!sales.length) return null;
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    numberOfItems: sales.length,
    itemListElement: sales.map((sale, index) => ({
      "@type": "ListItem",
      position: index + 1,
      url: `${origin}/sales/${sale.id.toLowerCase()}`,
    })),
  };
}

const DESCRIPTION_MAX_LENGTH = 158;

/** Titre de l'index des départements (le gabarit du site ajoute « - Immojudis »). */
export const DEPARTMENT_INDEX_TITLE = "Ventes aux enchères immobilières par département";

const TITLE_MAX_LENGTH = 60;

/**
 * Titre d'une page de département, sans le suffixe du site : « Ventes aux enchères immobilières en
 * Haute-Savoie (74) ». Au-delà de 60 caractères, une forme plus courte plutôt qu'un titre coupé.
 */
export function departmentPageTitle(department: Pick<DepartmentRef, "code" | "name">): string {
  const { code, name } = department;
  const titles = [
    `Ventes aux enchères immobilières ${departmentIn(department)} (${code})`,
    `Ventes aux enchères immobilières : ${name} (${code})`,
  ];
  return (
    titles.find((title) => title.length <= TITLE_MAX_LENGTH) ??
    `Enchères immobilières : ${name} (${code})`
  );
}

const VENUE_PHRASES: Partial<Record<SaleVenueType, string>> = {
  tribunal: "au tribunal",
  notary: "chez le notaire",
  state: "par l’État",
};

/**
 * « au tribunal, chez le notaire ou par l’État » : les seuls types de vente présents, toujours dans cet
 * ordre. `null` dès qu'une vente n'a pas de type établi : la liste serait incomplète.
 */
function venuesPhrase(venueTypes: readonly SaleVenueType[]): string | null {
  if (!venueTypes.length || venueTypes.some((type) => !VENUE_PHRASES[type])) return null;
  const phrases = (Object.keys(VENUE_PHRASES) as SaleVenueType[])
    .filter((type) => venueTypes.includes(type))
    .map((type) => VENUE_PHRASES[type]);
  const last = phrases.pop();
  return phrases.length ? `${phrases.join(", ")} ou ${last}` : last!;
}

/**
 * Phrase d'ouverture d'une page de département qui a des ventes : leur nombre, leurs types et la prochaine
 * date annoncée. La commune est celle du bien, pas celle de la vente. `updated` : le jour du catalogue.
 */
export function departmentAnswer(
  department: Pick<DepartmentRef, "code" | "name">,
  stats: Pick<DepartmentStats, "upcomingCount" | "venueTypes" | "sales">,
  updated: string | null,
  now: Date = new Date(),
): string {
  const total = stats.upcomingCount;
  const venues = venuesPhrase(stats.venueTypes);
  // « relevé » : le catalogue n'est pas exhaustif.
  // Des types de vente non établis : la phrase dit ce que couvre le catalogue, pas ce qui s'y trouve.
  const scope = venues ? "" : " des ventes au tribunal, chez le notaire et de l’État";
  const source = `D’après le catalogue public${scope}${updated ? ` au ${updated}` : ""}`;
  const found = `${source}, nous avons relevé ${formatNumber(total)} ${
    total > 1 ? "ventes immobilières" : "vente immobilière"
  } à venir ${departmentIn(department)}${venues ? `, ${venues}` : ""}.`;
  const nextSales = nextDaySales(stats.sales, now);
  const [next] = nextSales;
  if (!next) return found;
  // « date » vaut pour une audience, une séance et l'échéance d'une vente de l'État.
  const date = `La prochaine date annoncée est le ${formatDate(next.saleDate, null, next.timeZone)}`;
  if (nextSales.length > 1) return `${found} ${date}, avec plusieurs ventes ce jour-là.`;
  return `${found} ${date}${next.city ? `, pour un bien situé ${atPlace(next.city)}` : ""}.`;
}

/**
 * Description d'une page de département, calculée sur les chiffres de la page. Elle tient en 158
 * caractères : si tout n'y rentre pas, la médiane, puis les types de vente, puis la date sont retirés
 * plutôt que de couper la phrase.
 */
export function departmentPageDescription(
  department: Pick<DepartmentRef, "code" | "name">,
  stats: Pick<
    DepartmentStats,
    "upcomingCount" | "nextSaleDate" | "nextSaleTimeZone" | "venueTypes" | "medianStartingPriceEur"
  > | null,
): string {
  const count = stats?.upcomingCount ?? 0;
  if (!stats || count === 0) {
    return `Aucune vente immobilière aux enchères à venir référencée pour le moment (${department.name}, ${department.code}). Créez une alerte pour être prévenu des prochaines.`;
  }
  const head = `${count} ${count > 1 ? "ventes aux enchères immobilières" : "vente immobilière aux enchères"} à venir ${departmentIn(department)} (${department.code})`;
  const venues = venuesPhrase(stats.venueTypes);
  const next = formatDate(stats.nextSaleDate, null, stats.nextSaleTimeZone);
  const date = next ? ` Prochaine date : ${next}.` : "";
  const median =
    stats.medianStartingPriceEur != null
      ? ` Mise à prix médiane au tribunal : ${formatPrice(stats.medianStartingPriceEur)}.`
      : "";
  const withVenues = `${head}${venues ? `, ${venues}` : ""}.${date}`;
  const texts = [`${withVenues}${median}`, withVenues, `${head}.${date}`];
  return texts.find((text) => text.length <= DESCRIPTION_MAX_LENGTH) ?? `${head}.`;
}
