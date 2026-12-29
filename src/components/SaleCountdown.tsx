import { useEffect, useState } from "react";
import {
  resolveSaleCountdownTarget,
  saleDeadlineCalendarDays,
  saleDeadlineTone,
} from "@/lib/sale-countdown";
import type { AuctionSale } from "@/lib/types";

type TimeLeft = { days: number; hours: number; minutes: number };

/** Durée exacte jusqu'à l'échéance, en tranches de 24 heures ; `null` une fois passée. */
function diffParts(target: number, now: number): TimeLeft | null {
  const ms = target - now;
  if (ms <= 0) return null;
  const totalMinutes = Math.floor(ms / 60000);
  return {
    days: Math.floor(totalMinutes / (60 * 24)),
    hours: Math.floor((totalMinutes % (60 * 24)) / 60),
    minutes: totalMinutes % 60,
  };
}

/**
 * Délai d'une vente à heure connue : « J-x » en jours civils de Paris, comme la fiche et le planning
 * des favoris, puis les heures et minutes à moins de 24 heures. Le jour du passage à l'heure d'hiver
 * dure 25 heures : une vente du jour même y garde ses heures, jamais « J-0 ».
 */
function timedLabel({ days, hours, minutes }: TimeLeft, calendarDays: number): string {
  if (days > 0 && calendarDays > 0) return `J-${calendarDays}`;
  const totalHours = days * 24 + hours;
  return totalHours > 0 ? `${totalHours}h ${minutes}m` : `${minutes} min`;
}

/** Échéance sans heure connue : le jour, jamais des heures inventées. */
function dayOnlyLabel(calendarDays: number, closing: boolean): string {
  if (closing) return calendarDays > 0 ? `J-${calendarDays}` : "Aujourd'hui";
  return `${calendarDays === 0 ? "Aujourd'hui" : `${calendarDays} jour${calendarDays === 1 ? "" : "s"}`} · heure à confirmer`;
}

const TONE_CLASSES = {
  danger: "text-danger",
  warning: "text-warning",
  neutral: undefined,
} as const;

/** Le délai avant la vente, écrit dans une ligne. Couleurs : la règle de la fiche (`saleDeadlineTone`). */
export function SaleCountdown({
  sale,
  precisionUnknown = false,
  omitPast = false,
}: {
  sale: AuctionSale;
  precisionUnknown?: boolean;
  /**
   * Ne rien dire d'une vente passée : la date affichée à côté dit déjà « Vente passée »
   * (`listingDate`).
   */
  omitPast?: boolean;
}) {
  const resolved = resolveSaleCountdownTarget(sale, { precisionUnknown });
  const targetMs = resolved?.target?.getTime() ?? null;
  const valid = targetMs != null && Number.isFinite(targetMs);
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    if (!valid) return;
    setNow(Date.now());
    const i = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(i);
  }, [targetMs, valid]);

  if (!resolved || !valid) return unknownDeadlineLabel(sale.status);
  if (now == null) return null;

  const parts = diffParts(targetMs, now);
  const calendarDays = saleDeadlineCalendarDays(resolved, new Date(now));
  if (!parts || calendarDays == null) {
    if (resolved.deadlineKnown === false) return unknownDeadlineLabel();
    return omitPast ? null : "Vente passée";
  }

  return (
    <span className={TONE_CLASSES[saleDeadlineTone(calendarDays)]}>
      {resolved.dateOnly
        ? dayOnlyLabel(calendarDays, resolved.kind === "window")
        : timedLabel(parts, calendarDays)}
    </span>
  );
}

function unknownDeadlineLabel(status?: string | null): string {
  if (status === "postponed") return "Vente reportée";
  if (status === "cancelled" || status === "canceled") return "Vente annulée";
  return "Échéance à confirmer";
}
