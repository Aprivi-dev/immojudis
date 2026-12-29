import { calendarDaysBetween } from "@/lib/calendar-day";
import { localDateKey, localToday } from "@/lib/paris-time";
import type { SendGate } from "@/lib/resend-limits";
import type { SaleCalendarRow } from "@/lib/sale-calendar";

/** Un favori ou une vente débloquée, avec sa date d'audience stockée. */
export type FollowedSale = {
  id: string;
  saleDate: string | null;
  /** Fuseau du lieu (`saleTimeZone`) ; absent à l'heure de Paris. */
  timeZone?: string;
  /** Lieu de la vente (`sale_venue_type`) : qui la confirme (`withSaleContact`). */
  venueType?: string | null;
  /** Clôture d'une vente ouverte aux offres plusieurs jours (`saleClosesAt`). */
  closesAt?: string | null;
};

/**
 * Limites et boucle communes des passages d'envoi d'emails planifiés (rappels d'audience, alertes
 * de résultat, récapitulatif hebdomadaire, fin d'essai) : les routes de ces tâches ont 60 s.
 */

/** Marge sous les 60 s de la route : le passage s'arrête de lui-même, la suite au suivant. */
export const EMAIL_PASS_BUDGET_MS = 50_000;

/** Comptes traités en même temps dans un passage. */
export const EMAIL_PASS_USER_CONCURRENCY = 4;

/** Garde-fou : au-delà, le passage s'arrête là (les comptes suivants attendent le suivant). */
export const EMAIL_PASS_MAX_CONSENTING_USERS = 10_000;

/**
 * Traite les comptes dans l'ordre, `EMAIL_PASS_USER_CONCURRENCY` à la fois. Passé `deadline`
 * (horodatage en ms), aucun nouveau lot ne part : `truncated`, les comptes restants attendent le
 * passage suivant. Un compte en échec fait échouer le passage après son lot : une erreur de lecture
 * (base injoignable) n'est pas une absence d'envoi, le passage doit être vu et rejoué, et le journal
 * de chaque envoi empêche tout doublon. `gate` fermée (limite du prestataire, réserve) : aucun nouveau lot, et
 * `deferredAccountCount` compte les comptes non examinés.
 */
export async function runEmailPass(
  recipients: readonly string[],
  processUser: (userId: string) => Promise<void>,
  { deadline, gate, name }: { deadline: number; gate: SendGate; name: string },
): Promise<{ truncated: boolean; deferredAccountCount: number }> {
  for (let index = 0; index < recipients.length; index += EMAIL_PASS_USER_CONCURRENCY) {
    if (gate.closed) {
      return { truncated: false, deferredAccountCount: recipients.length - index };
    }
    if (Date.now() > deadline) return { truncated: true, deferredAccountCount: 0 };
    const batch = recipients.slice(index, index + EMAIL_PASS_USER_CONCURRENCY);
    const settled = await Promise.allSettled(batch.map((userId) => processUser(userId)));
    const failure = settled.find((result) => result.status === "rejected");
    if (failure && failure.status === "rejected") {
      throw failure.reason instanceof Error
        ? failure.reason
        : new Error(`${name}: user processing failed.`);
    }
  }
  return { truncated: false, deferredAccountCount: 0 };
}

/**
 * La date publique d'une vente suivie, lue une seule fois par passage. Son fuseau vient de la lecture des
 * ventes suivies : aucune lecture de plus, donc aucune panne de plus qui bloquerait un email.
 */
export function followedCalendar(
  store: { calendarEvent(saleId: string): Promise<SaleCalendarRow | null> },
  followed: readonly FollowedSale[],
): (saleId: string) => Promise<SaleCalendarRow | null> {
  const zones = new Map(followed.map(({ id, timeZone }) => [id, timeZone]));
  const read = async (saleId: string) => {
    const row = await store.calendarEvent(saleId);
    const sale_timezone = zones.get(saleId);
    return row && sale_timezone ? { ...row, sale_procedure: { sale_timezone } } : row;
  };
  const cache = new Map<string, ReturnType<typeof read>>();
  return (saleId) => {
    const cached = cache.get(saleId) ?? read(saleId);
    cache.set(saleId, cached);
    return cached;
  };
}

/**
 * Ventes suivies dont la date stockée tombe entre aujourd'hui et `maxDays` jours (jours du lieu de la vente),
 * les plus proches d'abord, `limit` au plus ; `truncated` quand il y en avait davantage. Une date
 * absente ou illisible écarte la vente.
 */
export function followedSalesInWindow<T extends FollowedSale>(
  sales: readonly T[],
  now: Date,
  { maxDays, limit }: { maxDays: number; limit: number },
): { sales: T[]; truncated: boolean } {
  const inWindow: Array<{ sale: T; days: number }> = [];
  for (const sale of sales) {
    const stored = sale.saleDate ? new Date(sale.saleDate) : null;
    if (!stored || !Number.isFinite(stored.getTime())) continue;
    const days = calendarDaysBetween(
      localToday(now, sale.timeZone),
      localDateKey(stored, sale.timeZone),
    );
    if (days == null || days < 0 || days > maxDays) continue;
    inWindow.push({ sale, days });
  }
  inWindow.sort((a, b) => a.days - b.days || a.sale.id.localeCompare(b.sale.id));
  return {
    sales: inWindow.slice(0, limit).map(({ sale }) => sale),
    truncated: inWindow.length > limit,
  };
}
