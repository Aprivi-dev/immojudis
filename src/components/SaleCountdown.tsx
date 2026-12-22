import Clock from "lucide-react/dist/esm/icons/clock.js";
import { useEffect, useState } from "react";
import {
  resolveSaleCountdownTarget,
  saleDeadlineCalendarDays,
  saleDeadlineTone,
} from "@/lib/sale-countdown";
import type { AuctionSale } from "@/lib/types";

function diffParts(target: number, now: number) {
  const ms = target - now;
  if (ms <= 0) return null;
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  return { days, hours, minutes, ms };
}

/**
 * Couleurs de la pastille : la règle de la fiche (`saleDeadlineTone`, jours civils de Paris), avec
 * les jetons de la charte (docs/design/fondations.md) et ceux de `Badge` pour le neutre.
 */
const TONE_CLASSES = {
  danger: { bg: "bg-danger-tint", text: "text-danger", ring: "ring-danger/25" },
  warning: { bg: "bg-warning-tint", text: "text-warning", ring: "ring-warning/25" },
  neutral: { bg: "bg-white", text: "text-brand-navy", ring: "ring-line" },
} as const;

function tone(days: number | null): { bg: string; text: string; ring: string } {
  if (days == null || days < 0) {
    return { bg: "bg-muted", text: "text-muted-foreground", ring: "ring-border" };
  }
  return TONE_CLASSES[saleDeadlineTone(days)];
}

export function SaleCountdown({
  sale,
  precisionUnknown = false,
  variant = "chip",
  omitPast = false,
}: {
  sale: AuctionSale;
  precisionUnknown?: boolean;
  variant?: "chip" | "block";
  /**
   * Pastille seule : ne rien dire d'une vente passée. Quand la date affichée à côté dit déjà
   * « Vente passée » (`listingDateLabel`), la répéter serait du bruit.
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

  if (!valid) {
    if (variant === "chip") {
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
          <Clock className="h-4 w-4" /> Échéance à confirmer
        </span>
      );
    }
    return (
      <div className="rounded-md border border-dashed border-border p-3 text-sm text-muted-foreground">
        Échéance à confirmer
      </div>
    );
  }

  if (now == null) {
    return variant === "chip" ? null : (
      <div className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
        Calcul du délai…
      </div>
    );
  }

  const parts = diffParts(targetMs, now);
  const calendarDays = resolved ? saleDeadlineCalendarDays(resolved, new Date(now)) : null;
  const dayRemaining = resolved?.kind === "day" && resolved.dateOnly ? calendarDays : null;

  if (resolved?.kind === "day" && dayRemaining != null) {
    if (dayRemaining < 0 || !parts) {
      return resolved.deadlineKnown === false ? (
        <Confirmation variant={variant} />
      ) : omitPast && variant === "chip" ? null : (
        <PastSale variant={variant} />
      );
    }

    const t = tone(dayRemaining);
    const label =
      dayRemaining === 0
        ? "Aujourd'hui · heure à confirmer"
        : `${dayRemaining} jour${dayRemaining === 1 ? "" : "s"} · heure à confirmer`;

    if (variant === "chip") {
      return (
        <span
          className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ${t.bg} ${t.text} ${t.ring}`}
        >
          <Clock className="h-4 w-4" /> {label}
        </span>
      );
    }

    return (
      <div className={`rounded-lg p-3 ring-1 ${t.bg} ${t.text} ${t.ring}`}>
        <div className="flex items-center gap-2 text-xs font-medium opacity-80">
          <Clock className="h-4 w-4" /> Date de vente
        </div>
        <div className="mt-1 text-sm font-semibold">{label}</div>
      </div>
    );
  }

  const t = tone(parts ? calendarDays : null);

  if (!parts) {
    return omitPast && variant === "chip" ? null : <PastSale variant={variant} />;
  }

  if (variant === "chip") {
    // Le jour du passage à l'heure d'hiver dure 25 heures : à plus de 24 h, une vente peut encore être
    // le jour même. Elle garde ses heures, jamais « J-0 ».
    const hours = parts.days * 24 + parts.hours;
    const compact =
      parts.days > 0 && calendarDays
        ? `J-${calendarDays}`
        : hours > 0
          ? `${hours}h ${parts.minutes}m`
          : `${parts.minutes} min`;
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ${t.bg} ${t.text} ${t.ring}`}
      >
        <Clock className="h-4 w-4" /> {compact}
      </span>
    );
  }

  return (
    <div className={`rounded-lg p-3 ring-1 ${t.bg} ${t.text} ${t.ring}`}>
      <div className="flex items-center gap-2 text-xs font-medium opacity-80">
        <Clock className="h-4 w-4" />
        {resolved?.kind === "window" ? "Temps avant la clôture" : "Temps avant la vente"}
      </div>
      <div className="mt-1 flex items-baseline gap-3 tabular-nums">
        <Stat n={parts.days} label="jours" />
        <Stat n={parts.hours} label="h" />
        <Stat n={parts.minutes} label="min" />
      </div>
    </div>
  );
}

function Confirmation({ variant }: { variant: "chip" | "block" }) {
  if (variant === "chip") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
        <Clock className="h-4 w-4" /> Échéance à confirmer
      </span>
    );
  }
  return (
    <div className="rounded-md border border-dashed border-border p-3 text-sm text-muted-foreground">
      Échéance à confirmer
    </div>
  );
}

function PastSale({ variant }: { variant: "chip" | "block" }) {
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
