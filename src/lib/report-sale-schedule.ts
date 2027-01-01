import { POSTPONED_SALE_LABEL } from "./postponed-sale";
import { saleMoment } from "./sale-listing";
import { readTimeZone } from "./sale-timezone";
import { parseSaleWindow, saleEndDate } from "./sale-window";

/** Shared by PDF and public report; older snapshots retain their single date. */
export function reportSaleSchedule(
  sale: Record<string, unknown>,
): Array<{ label: string; value: string }> {
  const timeZone = readTimeZone(sale.saleTimeZone);
  const window = parseSaleWindow(sale.saleWindow);
  const schedule = window ?? parseSaleWindow(sale.saleSession);
  return schedule
    ? [
        {
          label: window ? "Ouverture" : "Début de séance",
          value: saleMoment(schedule.opens_at, timeZone),
        },
        {
          label: window ? "Clôture" : "Fin de séance annoncée",
          value: saleMoment(saleEndDate(schedule.closes_at, timeZone), timeZone),
        },
      ]
    : [
        {
          label: "Date de vente",
          value:
            sale.postponedToUnknownDate === true
              ? POSTPONED_SALE_LABEL
              : saleMoment(typeof sale.saleDate === "string" ? sale.saleDate : null, timeZone),
        },
      ];
}
