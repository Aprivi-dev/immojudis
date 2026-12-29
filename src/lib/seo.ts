import { isQualifiedPropertyType, propertyTypeLabel } from "@/lib/format";
import { COMPANY_DESCRIPTION, COMPANY_NAME } from "@/lib/company-description";
import { departmentFromCode } from "@/lib/department-pages";
import { propertyImages } from "@/lib/sale-media";
import { saleCityName } from "@/lib/search/city-name";
import type { AuctionSale, SaleVenueType } from "@/lib/types";
import { parseDateOrNull as parseDate } from "@/lib/parse-date";
import { clockZone, isDayOnly, localTimeNote, saleTimeZone } from "@/lib/sale-timezone";

/**
 * Search-engine text for a public sale page.
 *
 * Everything here is derived from the facts the public catalogue already
 * shows (type, surface, city, department, hearing date, tribunal, starting
 * price). Nothing is invented: a missing fact is left out, never replaced by
 * a plausible value.
 *
 * The root layout appends " - Immojudis" to every title (`title.template`),
 * so titles produced here must NOT contain the site name.
 *
 * The sale type (`venueType`) is given by the caller, from the procedure read once by
 * `getSaleProcedure` where the sale arrives: the public sale page imports this module in the
 * browser, which must not load the procedure schema (zod).
 */
export const GENERIC_SALE_SEO_TITLE = "Vente aux enchères immobilière";

/** Length of the suffix added by the layout template (" - Immojudis"). */
const TITLE_SUFFIX_LENGTH = " - Immojudis".length;
/** Search engines display about 60 characters of a title. */
const TITLE_BUDGET = 60;
export const SALE_TITLE_MAX_LENGTH = TITLE_BUDGET - TITLE_SUFFIX_LENGTH;

const DESCRIPTION_MAX_LENGTH = 158;

type SaleFacts = Pick<
  AuctionSale,
  | "id"
  | "property_type"
  | "app_surface_m2"
  | "city"
  | "department"
  | "sale_date"
  | "starting_price_eur"
  | "tribunal"
  | "tribunal_name"
  | "tribunal_city"
> &
  Partial<AuctionSale>;

function squash(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function cleanText(value: string | null | undefined): string | null {
  const text = squash(value ?? "");
  return text ? text : null;
}

function upperFirst(value: string): string {
  return value.charAt(0).toLocaleUpperCase("fr-FR") + value.slice(1);
}

function lowerFirst(value: string): string {
  return value.charAt(0).toLocaleLowerCase("fr-FR") + value.slice(1);
}

export function seoPropertyLabel(propertyType: string | null | undefined): string {
  return isQualifiedPropertyType(propertyType)
    ? propertyTypeLabel(propertyType)
    : "Bien immobilier";
}

export function seoSurface(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  return `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 })
    .format(value)
    .replaceAll(" ", " ")
    .replaceAll(" ", " ")} m²`;
}

function seoPrice(value: number): string {
  return `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 })
    .format(value)
    .replaceAll(" ", " ")
    .replaceAll(" ", " ")} €`;
}

/**
 * Même sortie que `formatDate(value, null)` (`format/dates.ts`, vérifié par `seo.test.ts`). Copie
 * gardée exprès : importer `format/dates` ici change le découpage de Turbopack et alourdit le
 * JavaScript client total d'environ 50 ko (mesuré le 13/11/2026). Les pages appellent `formatDate`.
 */
function seoLongDate(value: string | null | undefined, timeZone?: string): string | null {
  const date = parseDate(value);
  if (!date) return null;
  return new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: clockZone(value ?? date, timeZone),
  })
    .formatToParts(date)
    .map(({ type, value: part }) => (type === "day" && part === "1" ? "1er" : part))
    .join("");
}

function localParts(value: string, timeZone?: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: clockZone(value, timeZone),
    })
      .formatToParts(new Date(value))
      .map(({ type, value: part }) => [type, part]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

/**
 * The public catalogue stores a date-only hearing as midnight (UTC or Paris).
 * A real time of day is only shown when it is neither of those. `timeZone`: where an overseas sale
 * takes place (`saleTimeZone`).
 */
export function saleHearingTime(
  value: string | null | undefined,
  timeZone?: string,
): string | null {
  const date = parseDate(value);
  if (!value || !date) return null;
  const local = localParts(value, timeZone);
  if (isDayOnly(value) || (local.hour === 0 && local.minute === 0)) return null;
  return `${local.hour} h ${String(local.minute).padStart(2, "0")}`;
}

/** L'heure d'une vente telle qu'un écran l'écrit : « 14 h 00 », ou « 14 h 00 (heure locale) » outre-mer. */
export function saleDisplayTime(
  value: string | null | undefined,
  timeZone?: string,
): string | null {
  const time = saleHearingTime(value, timeZone);
  return time && `${time}${localTimeNote(value, timeZone)}`;
}

/** Schema.org date: a plain day when the hour is unknown, an instant otherwise. */
export function saleHearingStartDate(
  value: string | null | undefined,
  timeZone?: string,
): string | null {
  const date = parseDate(value);
  if (!value || !date) return null;
  return saleHearingTime(value, timeZone) ? date.toISOString() : localParts(value, timeZone).date;
}

/**
 * "TJ Perpignan", "Tribunal judiciaire de Bordeaux", "TJ d'Aix-en-Provence"
 * all reduce to the city the court sits in.
 */
export function tribunalCityName(raw: string | null | undefined): string | null {
  const text = cleanText(raw);
  if (!text) return null;
  const city = text
    .replace(/^(?:tribunal judiciaire|tribunal de grande instance|tj|tgi)\b\s*/i, "")
    .replace(/^(?:de la|de l['’]|de|du|des|d['’])\s*/i, "")
    .trim();
  return city ? city : null;
}

function withArticle(city: string): string {
  if (/^Le\s/i.test(city)) return `du ${city.slice(3)}`;
  if (/^Les\s/i.test(city)) return `des ${city.slice(4)}`;
  if (/^[aeiouyàâäéèêëîïôöùûüh]/i.test(city)) return `d’${city}`;
  return `de ${city}`;
}

/** "tribunal judiciaire de Perpignan", never "Tribunal judiciaire Tribunal judiciaire …". */
export function tribunalDisplayName(sale: {
  tribunal?: string | null;
  tribunal_name?: string | null;
  tribunal_city?: string | null;
}): string | null {
  const raw = cleanText(sale.tribunal_name) ?? cleanText(sale.tribunal);
  if (!raw) return null;
  if (/^(?:tj|tgi|tribunal judiciaire|tribunal de grande instance)\b/i.test(raw)) {
    const city = tribunalCityName(raw) ?? cleanText(sale.tribunal_city);
    return city ? `Tribunal judiciaire ${withArticle(city)}` : "Tribunal judiciaire";
  }
  return raw;
}

/** "au tribunal judiciaire de Bordeaux": a court named in a sentence, article included. Anything that is not a tribunal keeps "auprès de". */
export function atTribunal(name: string): string {
  const display = tribunalDisplayName({ tribunal_name: name }) ?? name;
  return /^tribunal/i.test(display) ? `au ${lowerFirst(display)}` : `auprès de ${display}`;
}

/** Phrase used in the page heading: "vente au tribunal", "vente chez le notaire"… */
function venuePhrase(type: SaleVenueType): string {
  return {
    tribunal: "vente au tribunal",
    notary: "vente chez le notaire",
    state: "vente par l’État",
    online: "vente aux enchères en ligne",
    unknown: "vente aux enchères",
  }[type];
}

/**
 * Short form for titles, where every character counts. Each one carries the word « vente » or
 * « enchères », the words people type: « vente au tribunal », « enchères notaire ».
 */
function venueTitleToken(type: SaleVenueType): string {
  return {
    tribunal: "vente au tribunal",
    notary: "enchères notaire",
    state: "vente par l’État",
    online: "enchères en ligne",
    unknown: "enchères",
  }[type];
}

function department(sale: SaleFacts): string | null {
  const value = cleanText(sale.department);
  return value ? `(${value})` : null;
}

/** "Appartement 50 m² à Romainville (93)": the property, without the sale type. */
function propertyLine(sale: SaleFacts, options: { surface?: boolean; department?: boolean } = {}) {
  const { surface = true, department: withDepartment = true } = options;
  const city = saleCityName(sale.city);
  return [
    seoPropertyLabel(sale.property_type),
    surface ? seoSurface(sale.app_surface_m2) : null,
    city ? `à ${city}` : null,
    city && withDepartment ? department(sale) : null,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * What replaces the recorded date in the texts below. The caller gives it: reading the rules here would
 * weigh on every page that loads this module.
 */
export type SaleWhen = {
  /** Status of a sale that is over (`publicSaleOverNotice`). */
  over?: string | null;
  /** Closing of a sale open to bids for several days (`saleDueDate`): the recorded date is its opening. */
  closesAt?: string | null;
};

/**
 * Visible page heading: "Appartement 50 m² à Romainville (93) – vente au tribunal
 * le 20 octobre 2026". The short reference printed next to it is added by the page.
 */
export function saleHeadline(
  sale: SaleFacts | null | undefined,
  venueType: SaleVenueType,
  { over, closesAt }: SaleWhen = {},
): string {
  if (!sale) return GENERIC_SALE_SEO_TITLE;
  const date = seoLongDate(closesAt ?? sale.sale_date, saleTimeZone(sale));
  const when = over
    ? ` · ${lowerFirst(over)}`
    : date
      ? `${closesAt ? " · clôture" : ""} le ${date}`
      : "";
  return `${propertyLine(sale)} – ${venuePhrase(venueType)}${when}`;
}

/**
 * Titre visible court de la fiche publique : « Appartement de 39 m² à Beure ». Sans surface :
 * « Maison à Pau » ; sans ville : « Terrain de 1 663 m² » ; sans rien : « Bien immobilier ». Il nomme
 * aussi la fiche dans le fil d'Ariane et le BreadcrumbList ; `saleHeadline` reste le nom du
 * `RealEstateListing` et le texte alternatif de la photo.
 */
export function saleShortHeading(
  sale: Pick<AuctionSale, "property_type" | "app_surface_m2" | "city"> | null | undefined,
): string {
  if (!sale) return GENERIC_SALE_SEO_TITLE;
  return shortHeadingText(sale, saleCityName(sale.city));
}

/** Le titre court, avec un nom de commune déjà mis en forme (`saleCityName`) ou `null`. */
export function shortHeadingText(
  sale: Pick<AuctionSale, "property_type" | "app_surface_m2">,
  city: string | null,
): string {
  const surface = seoSurface(sale.app_surface_m2);
  return [
    seoPropertyLabel(sale.property_type),
    surface ? `de ${surface}` : null,
    city ? `à ${city}` : null,
  ]
    .filter(Boolean)
    .join(" ");
}

/** « Vente au tribunal », « Vente chez le notaire »… : le type de vente en tête du sous-titre. */
export function saleVenueSentence(venueType: SaleVenueType): string {
  const phrase = venuePhrase(venueType);
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

/**
 * Ligne sous le titre court de la fiche complète : « Vente au tribunal ·
 * Doubs (25) · audience le 24 octobre 2026 à 17 h 30 ». `withDate: false` retire la date (date en
 * cours de vérification sur la fiche complète). `closesAt` : la clôture d'une vente ouverte aux offres
 * plusieurs jours, montrée (« clôture le … ») au lieu de la date de vente, qui en est l'ouverture. Le
 * composant la donne (`saleClosesAt`) : lire le calendrier ici alourdirait la page publique, qui
 * charge ce module.
 */
export function saleHeadingSubtitle(
  sale: SaleFacts,
  venueType: SaleVenueType,
  { withDate = true, closesAt = null }: { withDate?: boolean; closesAt?: string | null } = {},
): string {
  const department = departmentFromCode(sale.department);
  const day = closesAt ?? sale.sale_date;
  const date = withDate ? seoLongDate(day, saleTimeZone(sale)) : null;
  const time = date ? saleDisplayTime(day, saleTimeZone(sale)) : null;
  const lead = closesAt ? "clôture le" : venueType === "tribunal" ? "audience le" : "le";
  return [
    saleVenueSentence(venueType),
    department
      ? `${department.name} (${department.code})`
      : sale.department
        ? `Département ${sale.department}`
        : null,
    date ? `${lead} ${date}${time ? ` à ${time}` : ""}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Eight-character reference shown with the heading so that two lots never share one. */
export function saleReference(id: string): string {
  return id
    .replace(/[^0-9a-z]/gi, "")
    .slice(0, 8)
    .toLowerCase();
}

/**
 * Document title WITHOUT the site name (added by the layout template).
 * The longest variant that fits the 60-character budget is used.
 */
export function saleSeoTitle(sale: SaleFacts | null | undefined, venueType: SaleVenueType): string {
  if (!sale) return GENERIC_SALE_SEO_TITLE;
  const token = venueTitleToken(venueType);
  const bare = propertyLine(sale, { surface: false, department: false });
  const candidates = [
    `${propertyLine(sale)} – ${token}`,
    `${propertyLine(sale, { surface: false })} – ${token}`,
    `${bare} – ${token}`,
    // The title always keeps a search word: the shortest one when the long token does not fit.
    `${bare} – enchères`,
    `${seoPropertyLabel(sale.property_type)} aux enchères`,
  ];
  const fitting = candidates.find((candidate) => candidate.length <= SALE_TITLE_MAX_LENGTH);
  if (fitting) return fitting;
  const last = candidates[candidates.length - 1];
  return last.length <= SALE_TITLE_MAX_LENGTH
    ? last
    : `${last.slice(0, SALE_TITLE_MAX_LENGTH - 1).trimEnd()}…`;
}

function truncateDescription(value: string): string {
  if (value.length <= DESCRIPTION_MAX_LENGTH) return value;
  const cut = value.slice(0, DESCRIPTION_MAX_LENGTH - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 80 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/** Meta description: starts with a capital, written from the same public facts. */
export function saleSeoDescription(
  sale: SaleFacts | null | undefined,
  venueType: SaleVenueType,
  { over, closesAt }: SaleWhen = {},
): string {
  if (!sale) {
    return "Vente aux enchères immobilière : organisation de la vente et règles de participation vérifiées par Immojudis.";
  }
  const tribunal = venueType === "tribunal" ? tribunalDisplayName(sale) : null;
  const date = seoLongDate(closesAt ?? sale.sale_date, saleTimeZone(sale));
  const place = {
    tribunal: tribunal ? `au ${lowerFirst(tribunal)}` : "au tribunal",
    notary: "chez le notaire",
    state: "par l’État",
    online: "aux enchères en ligne",
    unknown: "aux enchères",
  }[venueType];
  const when = over ? `. ${over}` : date ? `${closesAt ? ", clôture" : ""} le ${date}` : "";
  const price =
    sale.starting_price_eur != null && sale.starting_price_eur > 0
      ? ` Mise à prix : ${seoPrice(sale.starting_price_eur)}.`
      : "";
  const base = `${upperFirst(propertyLine(sale))}, vente ${place}${when}.${price}`;
  // Closing sentence: the longest one that still fits, so nothing is cut mid-sentence.
  const closing = [
    " Règles de participation et dossier détaillé sur Immojudis.",
    " Règles de participation sur Immojudis.",
    " Détails sur Immojudis.",
  ].find((sentence) => (base + sentence).length <= DESCRIPTION_MAX_LENGTH);
  return truncateDescription(base + (closing ?? ""));
}

/** A description of at least this many characters documents a sale on its own. */
export const INDEXABLE_DOCUMENTED_DESCRIPTION_LENGTH = 500;
const SALE_DATE_IMPLAUSIBLE_FLAG = "sale_date_implausible";

/** Facts the indexability predicate reads. Anything missing counts as "not known". */
export type IndexableSaleFacts = {
  city?: string | null;
  sale_date?: string | null;
  property_type?: string | null;
  app_surface_m2?: number | null;
  starting_price_eur?: number | null;
  quality_flags?: unknown;
  primary_source?: string | null;
  sale_venue_type?: string | null;
  /** Number of case documents (public details of the sale). */
  document_count?: number | null;
  description?: string | null;
};

/**
 * Whether the public page of a sale is worth a place in a search index. A "thin" page (no city, no
 * usable date, no precise type, neither surface nor starting price) is served with
 * `noindex, follow` and left out of the sitemap.
 *
 * Mirror of `app_private.is_indexable_public_sale` (migration 20261025120000), which is the single
 * source of truth for the sitemap and, through `get_public_sale_indexability`, for the page. This
 * copy is used when that function is not deployed yet and by the tests; a shared table of cases
 * (seo-indexable-cases.json) keeps both in line. The completeness tier plays no part in it.
 *
 * 1. city filled (not blank, not "-");
 * 2. hearing date present and not flagged `sale_date_implausible`, except State disposals
 *    (`primary_source = cessions_etat` or `sale_venue_type = state`), which have no hearing date;
 * 3. precise property type (not `other`/`unknown`), except a documented sale (at least one case
 *    document, or a description of 500 characters or more);
 * 4. a surface or a starting price greater than zero.
 */
export function isIndexablePublicSale(sale: IndexableSaleFacts): boolean {
  const city = sale.city?.trim();
  if (!city || city === "-") return false;

  const isStateDisposal =
    sale.primary_source === "cessions_etat" || sale.sale_venue_type === "state";
  const flags = Array.isArray(sale.quality_flags) ? sale.quality_flags : [];
  const hasUsableDate =
    parseDate(sale.sale_date) !== null && !flags.includes(SALE_DATE_IMPLAUSIBLE_FLAG);
  if (!isStateDisposal && !hasUsableDate) return false;

  const type = sale.property_type?.trim().toLowerCase();
  const hasPreciseType = Boolean(type) && type !== "other" && type !== "unknown";
  const isDocumented =
    (sale.document_count ?? 0) >= 1 ||
    (sale.description?.length ?? 0) >= INDEXABLE_DOCUMENTED_DESCRIPTION_LENGTH;
  if (!hasPreciseType && !isDocumented) return false;

  return (sale.app_surface_m2 ?? 0) > 0 || (sale.starting_price_eur ?? 0) > 0;
}

type StructuredDataContext = SaleWhen & {
  origin: string;
  now?: Date;
  /** Day of the new hearing of a postponed sale (`postponedSaleDay`), read at the same time as `over`. */
  newDay?: string | null;
};

/**
 * `eventStatus` of the hearing. Postponed without a known new date, the event keeps its recorded
 * `startDate`, as schema.org asks; the status says that the date no longer holds.
 */
function hearingEventStatus(status: string | null | undefined, newDay?: string | null): string {
  const event =
    status !== "postponed" ? "EventScheduled" : newDay ? "EventRescheduled" : "EventPostponed";
  return `https://schema.org/${event}`;
}

/**
 * Image of the JSON-LD: the first photo the page itself would show (`propertyImages`, the filter of
 * the sale page), served over https. A photo the page rejects (logo, navigation asset, source
 * withdrawn from the catalogue, duplicate) is never put in the structured data.
 */
function thumbnail(sale: SaleFacts): string | null {
  const media = sale.media as AuctionSale["media"] | null | undefined;
  const image = propertyImages(media).find(
    (item) => (item.type ?? "image") === "image" && /^https:\/\//i.test(item.url),
  );
  return image?.url ?? null;
}

/**
 * JSON-LD for a public sale page. Absolute URLs; only facts the page shows.
 * - The starting price is described as a price specification named "Mise à prix":
 *   it is the auction's opening bid, not an asking price.
 * - No `availability`: nothing verifies that a sale is sold out after its hearing (it may be
 *   postponed or unsold), and a limited availability does not describe an auction.
 * - The hearing is a separate Event, emitted only when its date and venue are known.
 */
export function saleStructuredData(
  sale: SaleFacts,
  venueType: SaleVenueType,
  { origin, newDay, ...when }: StructuredDataContext,
): Record<string, unknown> {
  const url = `${origin}/sales/${encodeURIComponent(sale.id)}`;
  const image = thumbnail(sale);
  const city = saleCityName(sale.city);
  const headline = saleHeadline(sale, venueType, when);
  const description = saleSeoDescription(sale, venueType, when);
  const hasPrice = sale.starting_price_eur != null && sale.starting_price_eur > 0;
  // Date of the last VISIBLE change (price, date, status, address, surface, rooms, photo), or nothing:
  // the technical `updated_at` of the row moves with every collection run and is never published.
  const modified = parseDate(sale.content_changed_at);

  const listing: Record<string, unknown> = {
    "@type": "RealEstateListing",
    "@id": `${url}#annonce`,
    name: headline,
    url,
    description,
    inLanguage: "fr-FR",
    ...(image ? { image: [image] } : {}),
    ...(modified ? { dateModified: modified.toISOString() } : {}),
    ...(city
      ? {
          about: {
            "@type": "Place",
            name: `${seoPropertyLabel(sale.property_type)} à ${city}`,
            address: {
              "@type": "PostalAddress",
              addressLocality: city,
              ...(cleanText(sale.department) ? { addressRegion: cleanText(sale.department) } : {}),
              addressCountry: "FR",
            },
          },
        }
      : {}),
    ...(hasPrice
      ? {
          offers: {
            "@type": "Offer",
            url,
            priceSpecification: {
              "@type": "PriceSpecification",
              name: "Mise à prix",
              price: sale.starting_price_eur,
              priceCurrency: "EUR",
            },
            // Pas d'`availability` : « SoldOut » après l'audience serait une affirmation que rien
            // ne vérifie (le bien peut être reporté, ou resté sans adjudicataire), et
            // « LimitedAvailability » ne décrit pas une vente aux enchères.
          },
        }
      : {}),
  };

  const startDate = saleHearingStartDate(sale.sale_date, saleTimeZone(sale));
  const tribunal = venueType === "tribunal" ? tribunalDisplayName(sale) : null;
  const tribunalCity =
    tribunalCityName(sale.tribunal_name ?? sale.tribunal) ?? cleanText(sale.tribunal_city);
  const graph: Record<string, unknown>[] = [listing];
  if (startDate && tribunal && tribunalCity) {
    graph.push({
      "@type": "Event",
      "@id": `${url}#audience`,
      name: `Audience de vente : ${propertyLine(sale)}`,
      url,
      startDate,
      eventStatus: hearingEventStatus(sale.status, newDay),
      eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
      ...(image ? { image: [image] } : {}),
      description,
      location: {
        "@type": "Place",
        name: tribunal,
        address: {
          "@type": "PostalAddress",
          addressLocality: tribunalCity,
          addressCountry: "FR",
        },
      },
    });
  }

  const department = departmentFromCode(sale.department);
  // Last, so the listing stays first and the hearing event second (consumers index the graph).
  graph.push(
    breadcrumbStructuredData(origin, [
      { name: "Ventes", path: "/sales" },
      ...(department ? [{ name: department.name, path: department.path }] : []),
      { name: saleShortHeading(sale), path: `/sales/${encodeURIComponent(sale.id)}` },
    ]),
  );

  return { "@context": "https://schema.org", "@graph": graph };
}

/**
 * Site-level JSON-LD: the organization that publishes the site (with its logo)
 * and the website with its search action. All URLs are absolute.
 */
export type BreadcrumbItem = { name: string; path: string };

/**
 * schema.org `BreadcrumbList` of a page, from the trail that leads to it. The home page is always
 * the first item; `trail` lists the following ones, the page itself last. Absolute URLs.
 */
export function breadcrumbStructuredData(
  origin: string,
  trail: readonly BreadcrumbItem[],
): Record<string, unknown> {
  const items: BreadcrumbItem[] = [{ name: "Accueil", path: "" }, ...trail];
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: `${origin}${item.path}`,
    })),
  };
}

/**
 * Absolute address of the site logo (publisher logo of the articles, organization logo): the
 * temple of the favicon and the app icons, the only pictogram of the brand.
 */
export function siteLogoUrl(origin: string): string {
  return `${origin}/icon-512.png`;
}

/**
 * Page « À propos » (`AboutPage`) : la même description que l'`Organization` de l'accueil, qu'elle
 * désigne par son `@id`. Rien de plus que ce que la page dit : pas d'adresse, de téléphone ni de
 * numéro d'immatriculation (ils sont dans les mentions légales).
 */
export function aboutPageStructuredData(origin: string): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "AboutPage",
    "@id": `${origin}/a-propos#page`,
    url: `${origin}/a-propos`,
    name: `À propos d’${COMPANY_NAME}`,
    description: COMPANY_DESCRIPTION,
    inLanguage: "fr-FR",
    isPartOf: { "@id": `${origin}/#site` },
    about: {
      "@type": "Organization",
      "@id": `${origin}/#organisation`,
      name: COMPANY_NAME,
      url: origin,
      description: COMPANY_DESCRIPTION,
    },
    mainEntity: { "@id": `${origin}/#organisation` },
  };
}

export function organizationStructuredData(origin: string): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${origin}/#organisation`,
        name: COMPANY_NAME,
        url: origin,
        description: COMPANY_DESCRIPTION,
        logo: {
          "@type": "ImageObject",
          url: siteLogoUrl(origin),
        },
      },
      {
        "@type": "WebSite",
        "@id": `${origin}/#site`,
        name: "Immojudis",
        url: origin,
        inLanguage: "fr-FR",
        publisher: { "@id": `${origin}/#organisation` },
        potentialAction: {
          "@type": "SearchAction",
          target: {
            "@type": "EntryPoint",
            urlTemplate: `${origin}/sales?q={search_term_string}`,
          },
          "query-input": "required name=search_term_string",
        },
      },
    ],
  };
}
