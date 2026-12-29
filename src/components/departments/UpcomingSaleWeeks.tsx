import { PointStrip } from "@/components/PointStrip";
import { SaleDetailLink } from "@/components/SaleDetailLink";
import { Badge } from "@/components/ui/primitives";
import {
  departmentFromCode,
  departmentPriceLabel,
  departmentSaleTimeText,
  departmentVenueLabel,
  groupDepartmentSalesByWeek,
  identicalSaleRanks,
  isSaleToday,
  positivePrice,
  saleDateBlock,
  type DepartmentSale,
} from "@/lib/department-pages";
import { formatStartingPrice, propertyTypeLabel, unbrokenTime } from "@/lib/format";
import { pointLegend, pointValueFor, type PointGrid } from "@/lib/point-grid";
import { saleDisplayTime, seoSurface } from "@/lib/seo";

/** Le prix d'une ligne : 50 colonnes de 5 points au plus. */
const PRICE_GRID: PointGrid = { rows: 5, size: 4, gap: 2 };
const PRICE_POINTS = 250;

/**
 * Une vente à venir d'une liste publique. `department` n'est porté que par une liste qui couvre
 * plusieurs départements (pages par type de vente ou de bien, ventes limitrophes d'une page de
 * département), pas par les ventes du département de la page (c'est le sien). Son affichage dépend de `showDepartment`, pas de sa présence.
 */
export type ListedSale = DepartmentSale & { department?: string | null };

/**
 * Une ligne de « Les prochaines ventes » : date, commune, détails, type de vente, prix en points et en euros. Le
 * lien garde la page d'origine de la fiche (« Retour aux ventes du département »), ajoutée dans le
 * navigateur seulement et seulement pour une origine reconnue (`safeSalesReturnTo`) : le HTML reste
 * `/sales/<id>`.
 */
function SaleRow({
  sale,
  identical,
  now,
  returnTo,
  showDepartment,
  pointValue,
}: {
  sale: ListedSale;
  identical: { rank: number; of: number } | undefined;
  now: Date;
  /** Ce que vaut un point du prix : la même valeur pour toute la liste. */
  pointValue: number;
  returnTo: string;
  showDepartment: boolean;
}) {
  const postponed = sale.status === "postponed";
  const block = postponed ? null : saleDateBlock(sale.saleDate, sale.timeZone);
  const today = !postponed && isSaleToday(sale.saleDate, sale.timeZone, now);
  const venue = departmentVenueLabel(sale.venueType);
  const price = positivePrice(sale.startingPriceEur) ? sale.startingPriceEur : null;
  const departmentCode =
    showDepartment && sale.department ? departmentFromCode(sale.department)?.code : null;
  const place = sale.city || "Commune à confirmer";
  const details = [
    propertyTypeLabel(sale.propertyType),
    seoSurface(sale.surfaceM2),
    departmentSaleTimeText(sale, unbrokenTime(saleDisplayTime(sale.saleDate, sale.timeZone)), now),
    sale.status === "unknown" ? "Statut à confirmer" : null,
    identical ? `annonce ${identical.rank} sur ${identical.of} de même description` : null,
  ].filter(Boolean);
  return (
    <li className="border-t border-rule">
      <SaleDetailLink
        saleId={sale.id.toLowerCase()}
        returnTo={returnTo}
        className="-mx-3 grid grid-cols-[3.75rem_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-4 transition-colors hover:bg-surface sm:grid-cols-[5rem_minmax(0,1fr)_auto] sm:gap-x-6 lg:grid-cols-[6rem_minmax(0,1.2fr)_minmax(0,0.7fr)_18.5rem_12.5rem]"
      >
        <span className="flex flex-wrap items-baseline gap-x-1.5 leading-none">
          {block ? (
            <>
              <span className="figure text-[2.5rem]">{block.day}</span>
              <span className="text-sm text-ink-soft">{block.month}</span>
            </>
          ) : (
            <span aria-hidden className="figure text-[2.5rem] text-ink-soft">
              –
            </span>
          )}
        </span>
        <span className="min-w-0">
          <span className="title-row block">
            {departmentCode ? `${place} (${departmentCode})` : place}
          </span>
          <span className="mt-1 block text-note text-ink-soft">{details.join(" · ")}</span>
          {today ? (
            <Badge tone="danger" className="mt-2">
              Aujourd’hui
            </Badge>
          ) : null}
          {venue ? <span className="mt-0.5 block text-note lg:hidden">{venue}</span> : null}
        </span>
        <span className="hidden text-note lg:block">{venue}</span>
        <span className="hidden overflow-hidden lg:block">
          {price ? (
            <PointStrip segments={[{ points: price / pointValue }]} grid={PRICE_GRID} />
          ) : null}
        </span>
        <span className="text-right">
          <span className="block text-caption text-ink-soft">{departmentPriceLabel(sale)}</span>
          {price ? (
            <span className="block text-lg font-semibold whitespace-nowrap tabular-nums">
              {formatStartingPrice(price)}
            </span>
          ) : (
            <span className="block text-sm font-semibold text-ink-soft">Non communiqué</span>
          )}
        </span>
      </SaleDetailLink>
    </li>
  );
}

/**
 * « Les prochaines ventes », groupées par semaine (`groupDepartmentSalesByWeek`) : pages de
 * département et pages par type de vente ou de bien. Les ventes arrivent déjà triées par date.
 */
export function UpcomingSaleWeeks({
  sales,
  now,
  returnTo,
  showDepartment = false,
}: {
  sales: readonly ListedSale[];
  now: Date;
  /** Adresse de la page qui liste les ventes (origine du lien « Retour » de la fiche). */
  returnTo: string;
  /**
   * Écrit le numéro du département à côté de la commune : pour une liste qui couvre plusieurs
   * départements (pages par type de vente ou de bien, ventes limitrophes), pas pour les ventes
   * du département de la page.
   */
  showDepartment?: boolean;
}) {
  const identicalSales = identicalSaleRanks(sales);
  const prices = sales.map((sale) => sale.startingPriceEur).filter(positivePrice);
  const pointValue = pointValueFor(Math.max(0, ...prices), PRICE_POINTS);
  return (
    <>
      {prices.length > 0 ? (
        <p className="mt-3 hidden text-caption text-ink-soft lg:block">{pointLegend(pointValue)}</p>
      ) : null}
      {groupDepartmentSalesByWeek(sales, now).map((week) => (
        <div key={week.key} className="mt-9">
          <h3 className="mb-3 font-sans text-base font-semibold tracking-normal">{week.label}</h3>
          <ul className="border-b border-rule">
            {week.sales.map((sale) => (
              <SaleRow
                key={sale.id}
                sale={sale}
                identical={identicalSales.get(sale.id)}
                now={now}
                returnTo={returnTo}
                showDepartment={showDepartment}
                pointValue={pointValue}
              />
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}
