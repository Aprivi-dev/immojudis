import type { FavoriteSale } from "@/lib/favorites";
import { calendarDaysBetween } from "@/lib/calendar-day";
import { summaryDueDate } from "@/lib/format";
import { OPEN_SALE_STATUSES } from "@/lib/listing-evidence";
import { saleIsTribunalVenue } from "@/lib/sale-procedure";
import type { UnlockedSaleSummary } from "@/lib/sale-unlocks";
import { isPastDueDate, saleDueDate, type SaleDueDate } from "@/lib/sale-window";
import { saleDisplayTime } from "@/lib/seo";
import type { AuctionSale } from "@/lib/types";
import { localDateKey, localToday } from "@/lib/paris-time";

/**
 * « Mon planning » (`/favoris`) : les ventes suivies ou débloquées, rangées par prochaine échéance :
 * l'audience, ou la clôture d'une vente ouverte aux offres sur plusieurs jours (`saleDueDate`).
 *
 * Seules les dates sourcées y figurent : une vente reportée sans nouvelle date connue, en conflit de
 * sources, dont la date a été écartée par la relecture ou qui n'en a pas est mise à part, sans date ni
 * « à confirmer » inventé.
 * Le fichier `.ics` est refait côté serveur avec la règle de l'export d'une seule audience
 * (`get_public_sale_calendar_event`) : ce tri n'en est que la liste de départ.
 */

/** Ventes envoyées à l'export : le plafond du fichier, aussi celui de la mesure quotidienne d'un compte. */
export const PLANNING_CALENDAR_MAX_SALES = 50;

/** Une vente du compte : un favori, ou une vente débloquée qui n'en est pas un (`favorite` absent). */
export type PlannedSale = {
  saleId: string;
  sale: Pick<
    AuctionSale,
    "property_type" | "city" | "department" | "app_surface_m2" | "starting_price_eur"
  > & { status: string | null; verificationStatus: string | null };
  due: SaleDueDate;
  /** Audience au tribunal, non reportée : la seule que le site exporte vers un agenda. */
  exportable: boolean;
  favorite: FavoriteSale | null;
};

export type PlanningEntry = PlannedSale & {
  /** Jour de l'échéance (Europe/Paris), `AAAA-MM-JJ`. */
  dayKey: string;
  /** Jours restants : 0 le jour même. */
  daysUntil: number;
  /** Heure de l'échéance, `10 h 00`, quand l'annonce la donne ; jamais devinée. */
  time: string | null;
};

export type Planning = {
  /** Audiences à venir, de la plus proche à la plus lointaine. */
  dated: PlanningEntry[];
  /** Audiences à venir des favoris marqués « Archivé », dans le même ordre ; jamais exportées. */
  archived: PlanningEntry[];
  /** Ventes sans date à retenir (sans date, reportée sans nouvelle date, contredite, écartée). */
  undated: PlannedSale[];
};

/** Statuts dont la date compte ; celle d'une vente reportée n'arrive ici que si c'est la nouvelle. */
const DATED_STATUSES: ReadonlySet<string> = new Set(OPEN_SALE_STATUSES);

/**
 * Les ventes du compte, chacune une seule fois : les favoris, puis les ventes débloquées qui n'en sont
 * pas. Le résumé d'une vente débloquée ne porte pas la surface : le titre court s'en passe.
 */
export function plannedSales({
  favorites,
  unavailableSaleIds,
  unlocked,
}: {
  favorites: readonly FavoriteSale[];
  /** Favoris que le catalogue ne publie plus : toujours des favoris, listés à part sur la page. */
  unavailableSaleIds: readonly string[];
  unlocked: readonly UnlockedSaleSummary[];
}): PlannedSale[] {
  const favoriteIds = new Set([...favorites.map(({ saleId }) => saleId), ...unavailableSaleIds]);
  return [
    ...favorites.map((favorite) => ({
      saleId: favorite.saleId,
      sale: {
        ...favorite.sale,
        verificationStatus: favorite.sale.sale_verification_status ?? null,
      },
      due: saleDueDate(favorite.sale),
      exportable: saleIsTribunalVenue(favorite.sale) && favorite.sale.status !== "postponed",
      favorite,
    })),
    ...unlocked
      .filter(({ id }) => !favoriteIds.has(id))
      .map((summary) => ({
        saleId: summary.id,
        sale: {
          property_type: summary.propertyType,
          city: summary.city,
          department: summary.department,
          app_surface_m2: null,
          starting_price_eur: summary.startingPriceEur,
          status: summary.status,
          verificationStatus: summary.verificationStatus,
        },
        due: summaryDueDate(summary),
        exportable: summary.venueType === "tribunal" && summary.status !== "postponed",
        favorite: null,
      })),
  ];
}

export function buildPlanning({
  sales,
  now,
  dateBlocked = () => false,
}: {
  sales: readonly PlannedSale[];
  now: Date;
  /** Vrai quand la relecture de la fiche écarte la date de cette vente. */
  dateBlocked?: (saleId: string) => boolean;
}): Planning {
  const upcoming: PlanningEntry[] = [];
  const undated: PlannedSale[] = [];

  for (const planned of sales) {
    const { sale, due } = planned;
    const date = due.date ? new Date(due.date) : null;
    const reliable =
      date != null &&
      Number.isFinite(date.getTime()) &&
      DATED_STATUSES.has(sale.status ?? "unknown") &&
      sale.verificationStatus !== "conflict" &&
      !dateBlocked(planned.saleId);
    if (!reliable) {
      undated.push(planned);
      continue;
    }
    const dayKey = localDateKey(due.date as string, due.timeZone);
    const daysUntil = calendarDaysBetween(localToday(now, due.timeZone), dayKey);
    // Une vente passée n'est pas « sans date » : les ventes passées ont leur propre section.
    if (daysUntil == null || isPastDueDate(due, now)) continue;
    upcoming.push({ ...planned, dayKey, daysUntil, time: saleDisplayTime(due.date, due.timeZone) });
  }

  upcoming.sort(
    (a, b) =>
      Date.parse(a.due.date ?? "") - Date.parse(b.due.date ?? "") ||
      a.saleId.localeCompare(b.saleId),
  );
  const isArchived = ({ favorite }: PlanningEntry) => favorite?.personalStatus === "archived";
  return {
    dated: upcoming.filter((entry) => !isArchived(entry)),
    archived: upcoming.filter(isArchived),
    undated,
  };
}

/** « J-3 », ou « Aujourd'hui » le jour même. */
export function planningDaysLabel(daysUntil: number): string {
  return daysUntil <= 0 ? "Aujourd’hui" : `J-${daysUntil}`;
}

/**
 * Ventes à envoyer à l'export `.ics` : les audiences au tribunal des favoris (les seules que le
 * serveur exporte) les plus proches, au plus `PLANNING_CALENDAR_MAX_SALES`. Jamais une clôture : le
 * serveur refuse une vente ouverte sur plusieurs jours.
 */
export function planningCalendarSaleIds(dated: readonly PlanningEntry[]): {
  saleIds: string[];
  truncated: boolean;
} {
  const exportable = dated.filter(
    (entry) => entry.exportable && entry.favorite && !entry.due.closing,
  );
  return {
    saleIds: exportable.slice(0, PLANNING_CALENDAR_MAX_SALES).map((entry) => entry.saleId),
    truncated: exportable.length > PLANNING_CALENDAR_MAX_SALES,
  };
}
