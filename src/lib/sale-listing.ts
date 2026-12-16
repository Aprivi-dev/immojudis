import { safeExternalHttpUrl } from "@/lib/external-url";
import { isInFrance } from "@/lib/france-bounds";
import { formatClock, formatDate, formatDateTime } from "@/lib/format";
import { getDisplaySurface, getMarketValuationSurfaces } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";
import {
  publishedDay,
  publishedVisit,
  sourceVisitExcerpt,
  visitDay,
  type PublishedVisit,
} from "./listing-evidence";
import { calendarDaysBetween } from "@/lib/calendar-day";
import { parisDateKey } from "@/lib/paris-time";
import { cleanDateForListing, cleanListingAddress, cleanVisitText } from "./listing-data-cleanup";

export function listingAddress(sale: AuctionSale): string {
  const address = cleanListingAddress(sale.address) ?? "";
  const normalize = (value: string) =>
    value
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
  const normalized = normalize(address);
  const missing = [sale.postal_code, sale.city].filter((value): value is string =>
    Boolean(value?.trim() && !normalized.includes(normalize(value))),
  );
  return [address, missing.join(" ")].filter(Boolean).join(", ");
}

export function positiveListingNumber(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

export function listingSurface(sale: AuctionSale) {
  const display = getDisplaySurface(sale);
  const marketSurfaces = getMarketValuationSurfaces(sale);
  const surface =
    marketSurfaces.surfaceKind === "land"
      ? { ...display, value: marketSurfaces.landSurfaceM2, kind: "land" as const, estimated: false }
      : display;
  const price = positiveListingNumber(sale.starting_price_eur);
  const label = surface.estimated
    ? "Surface estimée"
    : surface.kind === "land"
      ? "Surface du terrain"
      : /carrez/i.test(sale.app_surface_kind ?? "") ||
          (sale.app_surface_m2 == null &&
            sale.habitable_surface_m2 == null &&
            sale.carrez_surface_m2 != null)
        ? "Surface Carrez"
        : "Surface";
  return {
    ...surface,
    label,
    formatted:
      surface.value == null
        ? "Non renseignée"
        : `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(surface.value)} m²`,
    // A provisional studio surface or a plot is not a measured living area.
    pricePerM2:
      price != null && surface.value != null && surface.kind === "recorded"
        ? price / surface.value
        : null,
  };
}

/**
 * Point de la vente, s'il est en France (métropole ou outre-mer). Les ventes sont toutes françaises :
 * (0, 0), des coordonnées inversées ou un point à l'étranger sont des erreurs de géocodage, que les
 * bornes ±90/±180 laissaient passer jusqu'aux cartes.
 */
export function listingCoordinates(sale: AuctionSale): { lat: number; lng: number } | null {
  const { latitude: lat, longitude: lng } = sale;
  return lat != null && lng != null && isInFrance(lat, lng) ? { lat, lng } : null;
}

export function listingDate(value: string | null | undefined): string {
  const cleaned = cleanDateForListing(value);
  if (!cleaned) return "Date non renseignée";
  const text = cleaned;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    const date = new Date(`${text}T12:00:00Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== text) return text;
    return formatDate(text);
  }
  // Human-readable visit slots have no timezone. Keep their published local time.
  const visit = /^(\d{4}-\d{2}-\d{2})\s+(?:à\s+)?(\d{1,2})[:h](\d{2})(.*)$/.exec(text);
  if (visit && Number(visit[2]) < 24 && Number(visit[3]) < 60) {
    // Une plage publiée (« 14:00–15:00 ») garde sa fin, écrite elle aussi « 15 h 00 ».
    const rest = visit[4].replace(/\b(\d{1,2})[:h](\d{2})\b/g, (_, hour: string, minute: string) =>
      formatClock(hour, minute),
    );
    return `${listingDate(visit[1])} · ${formatClock(visit[2], visit[3])}${rest}`;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text)) {
    // Unzoned times are local to the sale, not the browser or build server.
    if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
      const local = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(text);
      return local ? listingDate(`${local[1]} à ${local[2]}`) : text;
    }
    const formatted = formatDateTime(text);
    return formatted === "—" ? text : formatted;
  }
  return text;
}

/** Visites publiées d'une vente : `visit_dates`, à défaut les blocs de la source. */
function retainedVisits(sale: AuctionSale): string[] {
  const values = Array.isArray(sale.visit_dates)
    ? sale.visit_dates.filter((value): value is string => Boolean(cleanVisitText(value)))
    : cleanVisitText(sale.visit_dates)
      ? [cleanVisitText(sale.visit_dates)!]
      : [];
  const fallback = ["visites", "visite", "date_de_visite", "detail_date_de_visite", "visit_dates"]
    .map((key) => sale.source_blocks?.[key])
    .map((value) => cleanVisitText(value))
    .filter((value): value is string => Boolean(value));
  return values.length ? values : fallback;
}

/** Les visites retenues, nettoyées puis jugées sur ce texte (`publishedVisit`). */
function cleanedVisits(values: string[]): PublishedVisit[] {
  return values.flatMap((value) => {
    const text = cleanVisitText(value);
    return text ? [publishedVisit(text)] : [];
  });
}

/**
 * Visites publiées d'une vente, telles qu'affichées : l'extrait de la description à défaut d'une
 * visite datée dans les visites retenues, puis celles-ci. Chacune n'est jugée qu'une fois : l'extrait
 * l'est déjà par `sourceVisitExcerpt`, avec la phrase qui le porte.
 */
export function publishedVisits(sale: AuctionSale): PublishedVisit[] {
  const retained = retainedVisits(sale);
  const sourceVisit = retained.some((value) => publishedDay(value))
    ? null
    : sourceVisitExcerpt(sale);
  const excerpt = sourceVisit && cleanVisitText(sourceVisit.text);
  const visits = new Map<string, boolean>();
  for (const { text, denied } of [
    ...(sourceVisit && excerpt ? [{ ...sourceVisit, text: excerpt }] : []),
    ...cleanedVisits(retained),
  ]) {
    const shown = listingDate(text);
    if (!visits.has(shown)) visits.set(shown, denied);
  }
  return [...visits].map(([text, denied]) => ({ text, denied }));
}

export function listingVisits(sale: AuctionSale): string[] {
  return publishedVisits(sale).map((visit) => visit.text);
}

/** « Visite dans les 7 jours » : aujourd'hui et les six jours suivants (comme la page des audiences). */
const VISIT_SOON_DAYS = 7;

/**
 * Jours (Europe/Paris, `AAAA-MM-JJ`) des visites publiées avec une date complète (jour, mois et
 * année, ou instant daté), que leur texte ne nie pas (`visitDay`). Un créneau sans année (« mardi
 * 20 octobre »), « sur rendez-vous » ou un texte libre n'a pas de jour sourcé : il n'en donne aucun,
 * on ne le devine jamais.
 */
export function listingVisitDays(sale: AuctionSale): string[] {
  const days = cleanedVisits(retainedVisits(sale))
    .map(visitDay)
    .filter((day): day is string => Boolean(day));
  return [...new Set(days)].sort();
}

/** Vrai si une visite à date publiée tombe aujourd'hui ou dans les six jours suivants. */
export function saleHasVisitSoon(
  sale: AuctionSale,
  now: Date = new Date(),
  windowDays: number = VISIT_SOON_DAYS,
): boolean {
  const today = parisDateKey(now);
  return listingVisitDays(sale).some((day) => {
    const offset = calendarDaysBetween(today, day);
    return offset != null && offset >= 0 && offset < windowDays;
  });
}

export type ListingContactLink = {
  label: string;
  href: string;
  kind: "email" | "phone" | "website";
};

export function listingContactLinks(value: string | null | undefined): ListingContactLink[] {
  if (!value) return [];
  const links: ListingContactLink[] = [];
  const withoutUrls = value.replace(/https?:\/\/[^\s<>"']+/gi, (raw) => {
    const url = safeExternalHttpUrl(raw.replace(/[.,;)]+$/, ""));
    if (url) links.push({ label: new URL(url).hostname, href: url, kind: "website" });
    return " ";
  });
  const withoutEmails = withoutUrls.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, (email) => {
    links.push({ label: email, href: `mailto:${email}`, kind: "email" });
    return " ";
  });
  for (const match of withoutEmails.matchAll(
    /(?<![\d+])(?:\+33\s?(?:\(0\)\s?)?|0)[1-9](?:[ .-]?\d{2}){4}(?!\d)/g,
  )) {
    const prefix = withoutEmails.slice(0, match.index);
    if (/(?:fax|télécopie|telecopie|télécopieur|telecopieur)\s*[.:]?\s*$/i.test(prefix)) continue;
    const phone = match[0];
    links.push({
      label: phone,
      href: `tel:${phone.replace(/\(0\)/, "").replace(/[^\d+]/g, "")}`,
      kind: "phone",
    });
  }
  return links.filter(
    (link, index) => links.findIndex((other) => other.href === link.href) === index,
  );
}

export function parseBudgetAmount(value: string): number | null {
  const normalized = value
    .trim()
    .replace(/[\s\u00a0\u202f]/g, "")
    .replace(",", ".");
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const amount = Number(normalized);
  return Number.isFinite(amount) && amount <= 1_000_000_000 ? amount : null;
}
