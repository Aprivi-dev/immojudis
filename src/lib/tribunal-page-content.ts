import {
  DEPARTMENT_NEARBY_SALES,
  departmentFromCode,
  departmentPriceLabel,
  nearbyDepartmentSales,
  nextDaySales,
  positivePrice,
  type DepartmentCatalogue,
  type DepartmentRef,
  type DepartmentSale,
  type DepartmentSaleInput,
} from "@/lib/department-pages";
import { departmentIn } from "@/lib/department-grammar";
import { neighboringDepartmentCodes } from "@/lib/department-neighbors";
import { formatDate } from "@/lib/format/dates";
import { formatNumber, formatPrice } from "@/lib/format/numbers";
import { atPlace } from "@/lib/place-grammar";
import { propertyFamily, type PropertyFamily } from "@/lib/property-type-family";
import type { PublicTribunalActivity } from "@/lib/public-tribunal-activity";
import type { PublicTribunalDirectoryEntry } from "@/lib/public-tribunal-directory";
import {
  ambiguousTribunalCodes,
  atTribunalOf,
  atTribunalPhrase,
  emptyTribunalActivity,
  hasReadableTribunalName,
  tribunalNameInSentence,
  tribunalPages,
  type TribunalPage,
} from "@/lib/tribunal-pages";

/**
 * Ce que la page d'un tribunal répond : sa phrase d'ouverture, les ventes proches qu'elle montre quand
 * le tribunal n'en a aucune, et la règle d'indexation qui dépend des deux. Calcul pur, côté serveur :
 * la page, sa balise `robots` et le plan du site passent tous par `isTribunalPageIndexable`.
 */

type TribunalNames = Pick<PublicTribunalActivity, "name" | "searchName">;

/** Type de bien au fil d'une phrase ; un type non qualifié reste « un bien immobilier ». */
const PROPERTY_PHRASES: Record<PropertyFamily, string> = {
  apartment: "un appartement",
  house: "une maison",
  building: "un immeuble",
  mixed: "un bien mixte",
  land: "un terrain",
  parking: "un garage ou un parking",
  commercial: "un local commercial",
  other: "un bien immobilier",
  unknown: "un bien immobilier",
};

/** Le catalogue n'est pas exhaustif : ces textes disent ce qui est relevé, jamais ce qui est annoncé. */
function noSaleFound(atTribunal: string): string {
  return `Nous n’avons relevé aucune vente immobilière à venir ${atTribunal} pour le moment.`;
}

/** « une maison à Lourdes, mise à prix 45 000 € » : seulement ce qui est connu du bien. */
function saleInSentence(sale: DepartmentSale & { department?: string | null }): string {
  const place = sale.city
    ? ` ${atPlace(sale.city)}${sale.department ? ` (${sale.department})` : ""}`
    : "";
  const price = positivePrice(sale.startingPriceEur)
    ? `, ${departmentPriceLabel(sale).toLowerCase()} ${formatPrice(sale.startingPriceEur)}`
    : "";
  return `${PROPERTY_PHRASES[propertyFamily(sale.propertyType)]}${place}${price}`;
}

/** Fin de phrase d'un jour de vente : le bien, ou « avec plusieurs ventes ce jour-là ». */
function dayInSentence(sales: readonly DepartmentSale[]): string {
  return sales.length > 1 ? ", avec plusieurs ventes ce jour-là" : ` : ${saleInSentence(sales[0])}`;
}

/**
 * Phrase d'ouverture d'un tribunal qui a des ventes : leur nombre, et la prochaine audience connue avec son
 * bien. `nextSales` : les ventes du prochain jour d'audience (`nextDaySales`), vide quand aucune date
 * valable n'est connue (vente reportée, liste illisible) ; la date n'est alors pas écrite.
 */
export function tribunalAnswer(
  tribunal: TribunalNames & Pick<PublicTribunalActivity, "upcomingCount">,
  nextSales: readonly DepartmentSale[],
): string {
  const total = tribunal.upcomingCount;
  const found = `Nous avons relevé ${formatNumber(total)} ${
    total > 1 ? "ventes immobilières" : "vente immobilière"
  } à venir ${atTribunalPhrase(tribunal)}.`;
  const [next] = nextSales;
  if (!next) return found;
  const date = formatDate(next.saleDate, null, next.timeZone);
  return `${found} La prochaine audience de vente connue est annoncée le ${date}${dayInSentence(nextSales)}.`;
}

/**
 * Phrase d'ouverture d'un tribunal sans vente : d'abord ce que la page montre (les ventes proches et leur
 * première date), puis l'absence de vente au tribunal.
 */
export function emptyTribunalAnswer(
  tribunal: TribunalNames,
  department: DepartmentRef | null,
  nearby: TribunalNearbySales,
  now: Date = new Date(),
): string {
  const none = noSaleFound(atTribunalOf(tribunal));
  const nextSales = nextDaySales([...nearby.own, ...nearby.neighbors], now);
  const [next] = nextSales;
  if (!department || !next) return none;
  const total = nearbySalesCount(nearby);
  const area = nearbySalesArea(department, nearby);
  const shown =
    total > 1
      ? `Voici ${total} ventes immobilières à venir relevées ${area}`
      : `Voici la prochaine vente immobilière relevée ${area}`;
  const date = formatDate(next.saleDate, null, next.timeZone);
  const when =
    total > 1
      ? "La première date annoncée est le"
      : `Sa ${next.closing ? "clôture" : "date"} est le`;
  return `${shown}. ${when} ${date}${dayInSentence(nextSales)}. ${none}`;
}

/** Ventes montrées sur la page d'un tribunal qui n'en a aucune : celles du département d'abord. */
export type TribunalNearbySales = {
  own: DepartmentSaleInput[];
  neighbors: DepartmentSaleInput[];
};

export function tribunalNearbySales(
  catalogue: DepartmentCatalogue,
  department: DepartmentRef | null,
  now: Date = new Date(),
): TribunalNearbySales {
  if (!department) return { own: [], neighbors: [] };
  const own = nearbyDepartmentSales(catalogue, [department.code], now);
  const neighbors = nearbyDepartmentSales(
    catalogue,
    neighboringDepartmentCodes(department.code),
    now,
  ).slice(0, DEPARTMENT_NEARBY_SALES - own.length);
  return { own, neighbors };
}

export function nearbySalesCount({ own, neighbors }: TribunalNearbySales): number {
  return own.length + neighbors.length;
}

/** « dans le Tarn et les départements voisins » : là où sont les ventes proches montrées, rien de plus. */
export function nearbySalesArea(
  department: DepartmentRef,
  { own, neighbors }: TribunalNearbySales,
): string {
  if (!own.length) return "dans les départements voisins";
  const where = departmentIn(department);
  if (!neighbors.length) return where;
  return `${where} et ${where.startsWith("dans ") ? "" : "dans "}les départements voisins`;
}

/** En dessous, une page sans vente au tribunal n'a pas assez à montrer pour un moteur de recherche. */
const MIN_NEARBY_SALES = 3;

/**
 * Règle d'indexation d'une page de tribunal, la même pour sa balise `robots` et le plan du site : un nom
 * lisible, et au moins une vente au tribunal ou trois ventes proches affichées. Une page qui n'a plus de
 * vente reste ainsi dans l'index tant qu'elle répond à la recherche. Sinon elle reste consultable, en
 * `noindex, follow`.
 */
export function isTribunalPageIndexable(
  tribunal: Pick<PublicTribunalActivity, "code" | "name" | "searchName" | "upcomingCount">,
  nearbyCount: number,
): boolean {
  return (
    hasReadableTribunalName(tribunal) &&
    (tribunal.upcomingCount > 0 || nearbyCount >= MIN_NEARBY_SALES)
  );
}

/** Les pages de tous les tribunaux connus : ceux qui ont des ventes, puis ceux du référentiel qui n'en ont pas. */
export function knownTribunalPages(
  items: readonly PublicTribunalActivity[],
  directory: readonly PublicTribunalDirectoryEntry[],
): TribunalPage[] {
  const active = new Set(items.map(({ code }) => code));
  const empty = directory.filter(({ code }) => !active.has(code)).map(emptyTribunalActivity);
  return tribunalPages([...items, ...empty], ambiguousTribunalCodes([...items, ...directory]));
}

/**
 * Les pages de tribunal indexables, dans l'ordre de `knownTribunalPages`. Les ventes proches sortent du catalogue déjà lu : aucune lecture par tribunal.
 */
export function indexableTribunalPages(
  items: readonly PublicTribunalActivity[],
  directory: readonly PublicTribunalDirectoryEntry[],
  catalogue: DepartmentCatalogue | null,
  now: Date = new Date(),
): TribunalPage[] {
  return knownTribunalPages(items, directory).filter(({ activity }) => {
    const nearby =
      catalogue && activity.upcomingCount === 0
        ? nearbySalesCount(
            tribunalNearbySales(catalogue, departmentFromCode(activity.department), now),
          )
        : 0;
    return isTribunalPageIndexable(activity, nearby);
  });
}

const DESCRIPTION_MAX_LENGTH = 158;

/**
 * Description de la page d'un tribunal sans vente : les ventes proches qu'elle montre et leur prochaine
 * date. Le lieu est retiré quand tout ne tient pas en 158 caractères.
 */
export function emptyTribunalPageDescription(
  tribunal: TribunalNames,
  department: DepartmentRef | null,
  nearby: TribunalNearbySales,
  now: Date = new Date(),
): string {
  const [next] = nextDaySales([...nearby.own, ...nearby.neighbors], now);
  if (!department || !next) return noSaleFound(atTribunalPhrase(tribunal));
  const total = nearbySalesCount(nearby);
  const head = `${
    total > 1
      ? `${total} ventes immobilières aux enchères à venir relevées`
      : "La prochaine vente immobilière aux enchères relevée"
  } près du ${tribunalNameInSentence(tribunal)}`;
  const date = `Prochaine date : ${formatDate(next.saleDate, null, next.timeZone)}.`;
  const full = `${head}, ${nearbySalesArea(department, nearby)}. ${date}`;
  return full.length <= DESCRIPTION_MAX_LENGTH ? full : `${head}. ${date}`;
}

/** En dessous, les tribunaux des départements limitrophes complètent ceux du département. */
const FEW_DEPARTMENT_TRIBUNALS = 3;
const NEARBY_TRIBUNALS = 6;

/** Les autres tribunaux à ventes du département, complétés par ceux des départements limitrophes. */
export function nearbyTribunals(
  pages: readonly TribunalPage[],
  tribunalCode: string,
  department: DepartmentRef | null,
): { pages: TribunalPage[]; beyondDepartment: boolean } {
  if (!department) return { pages: [], beyondDepartment: false };
  const others = pages.filter(({ activity }) => activity.code !== tribunalCode);
  const inDepartments = (codes: readonly string[]) =>
    others.filter(({ activity }) =>
      codes.includes(departmentFromCode(activity.department)?.code ?? ""),
    );
  const own = inDepartments([department.code]);
  // Le tribunal de la page compte parmi ceux du département.
  if (own.length + 1 >= FEW_DEPARTMENT_TRIBUNALS) return { pages: own, beyondDepartment: false };
  const neighbors = inDepartments(neighboringDepartmentCodes(department.code)).slice(
    0,
    NEARBY_TRIBUNALS - own.length,
  );
  return { pages: [...own, ...neighbors], beyondDepartment: neighbors.length > 0 };
}
