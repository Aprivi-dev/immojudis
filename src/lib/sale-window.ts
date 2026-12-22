import { isPastParisDay, parisDateKey } from "@/lib/paris-time";
import type { AuctionSale } from "./types";

/** Explicit source timestamps only; a court audience slot is not a bidding window. */
export function saleWindow(
  sale: Pick<AuctionSale, "sale_procedure">,
): { opens_at: string; closes_at: string } | null {
  return parseSaleWindow(sale.sale_procedure?.sale_window);
}

export function saleSession(
  sale: Pick<AuctionSale, "sale_procedure">,
): { opens_at: string; closes_at: string } | null {
  return parseSaleWindow(sale.sale_procedure?.sale_session);
}

export function parseSaleWindow(value: unknown): { opens_at: string; closes_at: string } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { opens_at, closes_at } = value as Record<string, unknown>;
  const zoned = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
  if (typeof opens_at !== "string" || typeof closes_at !== "string") return null;
  if (!zoned.test(opens_at) || !zoned.test(closes_at)) return null;
  const start = Date.parse(opens_at);
  const end = Date.parse(closes_at);
  return Number.isFinite(start) && Number.isFinite(end) && end > start
    ? { opens_at, closes_at }
    : null;
}

/**
 * Clôture d'une vente ouverte aux offres sur plusieurs jours (au moins deux jours civils de Paris) ;
 * `null` pour toutes les autres, qui suivent leur date de vente (`sale_date`).
 */
export function saleClosesAt(sale: Pick<AuctionSale, "sale_procedure">): string | null {
  const schedule = saleWindow(sale) ?? saleSession(sale);
  if (!schedule) return null;
  const { opens_at, closes_at } = schedule;
  return parisDateKey(new Date(opens_at)) === parisDateKey(new Date(closes_at)) ? null : closes_at;
}

/** La date qu'une vente affiche et qui la classe à venir ou passée. */
export type SaleDueDate = {
  date: string | null;
  /** La date est une clôture (`saleClosesAt`), pas le jour de la vente : l'écran le dit. */
  closing: boolean;
};

export function saleDueDate(sale: Pick<AuctionSale, "sale_date" | "sale_procedure">): SaleDueDate {
  const closesAt = saleClosesAt(sale);
  return { date: closesAt ?? sale.sale_date, closing: closesAt != null };
}

/** Une clôture est passée à son heure ; un jour de vente, au minuit de Paris qui le suit. */
export function isPastDueDate({ date, closing }: SaleDueDate, now: Date = new Date()): boolean {
  return closing && date ? Date.parse(date) <= now.getTime() : isPastParisDay(date, now);
}

/** Eligibility for the active-offer comparison, independent of similarity. */
export function isActiveComparableSale(sale: AuctionSale, now = new Date()): boolean {
  if (
    ["cancelled", "canceled", "postponed", "withdrawn", "past", "adjudicated", "sold"].includes(
      (sale.status ?? "").toLowerCase(),
    )
  )
    return false;
  const schedule = saleWindow(sale) ?? saleSession(sale);
  if (schedule) return Date.parse(schedule.closes_at) > now.getTime();
  if (!sale.sale_date) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(sale.sale_date)) {
    return Number.isFinite(Date.parse(sale.sale_date)) && sale.sale_date >= parisDateKey(now);
  }
  return Number.isFinite(Date.parse(sale.sale_date)) && Date.parse(sale.sale_date) > now.getTime();
}
