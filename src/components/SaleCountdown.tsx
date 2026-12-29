import Clock from "lucide-react/dist/esm/icons/clock.js";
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
 * Pastille d'une vente à heure connue : « J-x » en jours civils de Paris, comme la fiche et le planning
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

/**
 * Couleurs de la pastille : la règle de la fiche (`saleDeadlineTone`, jours civils de Paris), avec
 * les jetons de la charte (docs/design/fondations.md) et ceux de `Badge` pour le neutre.
 */
const TONE_CLASSES = {
  danger: "bg-danger-tint text-danger ring-danger/25",
  warning: "bg-warning-tint text-warning ring-warning/25",
  neutral: "bg-white text-brand-navy ring-line",
} as const;

const TEXT_TONES = { danger: "text-danger", warning: "text-warning", neutral: undefined } as const;

/** `text` : le délai seul, écrit dans une ligne (liste de /sales) ; `chip` : une pastille ; `block` : un encadré. */
type CountdownVariant = "text" | "chip" | "block";

export function SaleCountdown({
  sale,
  precisionUnknown = false,
  variant = "chip",
  omitPast = false,
}: {
  sale: AuctionSale;
  precisionUnknown?: boolean;
  variant?: CountdownVariant;
  /**
   * Pastille ou texte seuls : ne rien dire d'une vente passée. Quand la date affichée à côté dit déjà
   * « Vente passée » (`listingDate`), la répéter serait du bruit.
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

  if (!resolved || !valid) {
    return <Confirmation variant={variant} status={sale.status} />;
  }

  if (now == null) {
    return variant !== "block" ? null : (
      <div className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
        Calcul du délai…
      </div>
    );
  }

  const parts = diffParts(targetMs, now);
  const calendarDays = saleDeadlineCalendarDays(resolved, new Date(now));
  if (!parts || calendarDays == null) {
    if (resolved.deadlineKnown === false) return <Confirmation variant={variant} />;
    return omitPast && variant !== "block" ? null : <PastSale variant={variant} />;
  }

  const closing = resolved.kind === "window";
  const dayLabel = resolved.dateOnly && dayOnlyLabel(calendarDays, closing);
  const tone = saleDeadlineTone(calendarDays);
  const shortLabel = dayLabel || timedLabel(parts, calendarDays);

  if (variant === "text") return <span className={TEXT_TONES[tone]}>{shortLabel}</span>;
  if (variant === "chip") {
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ${TONE_CLASSES[tone]}`}
      >
        <Clock className="h-4 w-4" /> {shortLabel}
      </span>
    );
  }

  return (
    <div className={`rounded-lg p-3 ring-1 ${TONE_CLASSES[tone]}`}>
      <div className="flex items-center gap-2 text-xs font-medium opacity-80">
        <Clock className="h-4 w-4" />
        {closing ? "Temps avant la clôture" : dayLabel ? "Date de vente" : "Temps avant la vente"}
      </div>
      {dayLabel ? (
        <div className="mt-1 text-sm font-semibold">{dayLabel}</div>
      ) : (
        <div className="mt-1 flex items-baseline gap-3 tabular-nums">
          <Stat n={parts.days} label="jours" />
          <Stat n={parts.hours} label="h" />
          <Stat n={parts.minutes} label="min" />
        </div>
      )}
    </div>
  );
}

function Confirmation({ variant, status }: { variant: CountdownVariant; status?: string | null }) {
  const label =
    status === "postponed"
      ? "Vente reportée"
      : status === "cancelled" || status === "canceled"
        ? "Vente annulée"
        : "Échéance à confirmer";
  if (variant === "text") return label;
  if (variant === "chip") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
        <Clock className="h-4 w-4" /> {label}
      </span>
    );
  }
  return (
    <div className="rounded-md border border-dashed border-border p-3 text-sm text-muted-foreground">
      {label}
    </div>
  );
}

function PastSale({ variant }: { variant: CountdownVariant }) {
  if (variant === "text") return "Vente passée";
  if (variant === "chip") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
        <Clock className="h-4 w-4" /> Vente passée
      </span>
    );
  }
  return (
    <div className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">Vente passée</div>
  );
}

function Stat({ n, label }: { n: number; label: string }) {
  return (
    <div className="flex items-baseline gap-1">
      <span className="text-xl font-semibold leading-none">{n}</span>
      <span className="text-xs opacity-70">{label}</span>
    </div>
  );
}
