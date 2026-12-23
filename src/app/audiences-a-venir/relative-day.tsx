"use client";

import { useHasHydrated } from "@/hooks/use-has-hydrated";
import { localToday } from "@/lib/paris-time";
import { calendarDaysBetween } from "@/lib/calendar-day";

/**
 * Un jour d'audience : sa date en toutes lettres, suivie de « (aujourd’hui) » ou « (demain) » une
 * fois la page montée dans le navigateur. La page est produite à l'avance et servie jusqu'à une
 * heure : « aujourd'hui » calculé par le serveur serait faux pour une partie des lecteurs. Le HTML
 * du serveur ne porte donc que la date ; le repère relatif s'ajoute avec l'horloge du visiteur, au jour
 * du lieu des audiences (`timeZones`, Paris sans fuseau). Il manque quand elles ne s'accordent pas : à
 * 22 h à Paris, le même jour est « demain » à Lyon et « aujourd'hui » à La Réunion.
 */
export function RelativeDay({
  dayKey,
  label,
  timeZones,
}: {
  dayKey: string;
  label: string;
  timeZones: readonly (string | undefined)[];
}) {
  const mounted = useHasHydrated();
  const now = new Date();
  const offsets = new Set(
    mounted
      ? [...new Set(timeZones)].map((zone) => calendarDaysBetween(localToday(now, zone), dayKey))
      : [],
  );
  const offset = offsets.size === 1 ? [...offsets][0] : null;
  const suffix = offset === 0 ? " (aujourd’hui)" : offset === 1 ? " (demain)" : "";
  return (
    <time dateTime={dayKey}>
      {label}
      {suffix}
    </time>
  );
}
