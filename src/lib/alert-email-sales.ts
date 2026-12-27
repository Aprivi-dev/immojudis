import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  MARKET_GAP_ALERT_REASON,
  PRICE_PER_M2_ALERT_REASON,
  RENT_YIELD_ALERT_REASON,
  alertReasonLabel,
} from "@/lib/alert-reasons";
import { chunks } from "@/lib/chunks";
import { asRecord, numberValue, stringArrayValue } from "@/lib/guards";
import { OPEN_SALE_STATUSES } from "@/lib/listing-evidence";
import {
  PUBLICATION_QUARANTINE_SELECT,
  isPublicationQuarantinedGuardRow,
} from "@/lib/sale-publication-guard";
import { isPastDueDate, saleDueDate } from "@/lib/sale-window";
import type { AuctionSale, SaleVenueType } from "@/lib/types";

/** Une vente annonçable, telle que la base la connaît au moment de l'envoi. */
export type CurrentAlertSale = {
  saleDate: string | null;
  startingPriceEur: number | null;
  venueType: SaleVenueType | null;
  /** Calendriers et fuseau du lieu (`saleDueDate`). */
  procedure: { sale_window: unknown; sale_session: unknown; sale_timezone: unknown };
};

/**
 * Ce que l'envoi peut faire d'une vente :
 * - `current` : l'annoncer, avec ses valeurs du jour ;
 * - `unavailable` : ne pas l'annoncer aujourd'hui (reportée sans nouvelle date, masquée, annulée, retirée,
 *   adjugée, passée ou supprimée) ; elle peut toujours revenir avec une autre date ;
 * - `unread` : rien n'en est su, sa lecture a échoué.
 */
export type AlertSaleState =
  | { kind: "current"; sale: CurrentAlertSale }
  | { kind: "unavailable" | "unread" };

const CURRENT_SALE_COLUMNS =
  `id,${PUBLICATION_QUARANTINE_SELECT},sale_date,sale_date_role:raw_payload->>sale_date_role,starting_price_eur,adjudication_price_eur,sale_venue_type,sale_window:sale_procedure->sale_window,sale_session:sale_procedure->sale_session,sale_timezone:sale_procedure->sale_timezone` as const;

/** Raisons d'une correspondance calculées sur la mise à prix : fausses dès qu'elle change. */
const PRICE_REASONS: readonly string[] = [
  MARKET_GAP_ALERT_REASON,
  PRICE_PER_M2_ALERT_REASON,
  RENT_YIELD_ALERT_REASON,
];

/** Un paquet de ventes, relu une seconde fois si la première lecture échoue ; `null` si les deux échouent. */
async function readSaleRows(ids: string[]) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { data, error } = await supabaseAdmin
      .from("auction_sales")
      .select(CURRENT_SALE_COLUMNS)
      .in("id", ids);
    if (!error) return data ?? [];
  }
  return null;
}

/**
 * Rôle que la collecte et l'agent d'information donnent à la date d'une vente reportée quand elle est celle de
 * la nouvelle audience (`timestamps.py`, `sale_payload_at_accepted_date`) : le statut, lui, reste « reportée ».
 */
const NEW_HEARING_ROLE = "new_hearing";

type SaleRow = NonNullable<Awaited<ReturnType<typeof readSaleRows>>>[number];

function saleState(row: SaleRow, now: Date): AlertSaleState {
  const { status, sale_window, sale_session, sale_timezone } = row;
  const unavailable: AlertSaleState = { kind: "unavailable" };
  if (isPublicationQuarantinedGuardRow(row) || row.adjudication_price_eur != null) {
    return unavailable;
  }
  if (!status || !OPEN_SALE_STATUSES.includes(status)) return unavailable;
  // Reportée sans nouvelle date : celle qu'on lui connaît n'est plus la bonne.
  if (status === "postponed" && !(row.sale_date && row.sale_date_role === NEW_HEARING_ROLE)) {
    return unavailable;
  }
  const sale: CurrentAlertSale = {
    saleDate: row.sale_date,
    startingPriceEur: row.starting_price_eur,
    venueType: row.sale_venue_type as SaleVenueType | null,
    procedure: { sale_window, sale_session, sale_timezone },
  };
  const due = saleDueDate({
    sale_date: sale.saleDate,
    sale_venue_type: sale.venueType,
    sale_procedure: sale.procedure,
  });
  return isPastDueDate(due, now) ? unavailable : { kind: "current", sale };
}

/**
 * Relit en une fois, par paquets, les ventes des emails d'alerte à envoyer, et rend l'état de chacune.
 * Un paquet illisible ne bloque que ses ventes (`unread`).
 */
export async function readAlertSaleStates(
  saleIds: readonly string[],
  now: Date,
): Promise<ReadonlyMap<string, AlertSaleState>> {
  const states = new Map<string, AlertSaleState>();
  for (const ids of chunks([...new Set(saleIds)])) {
    const rows = await readSaleRows(ids);
    // Une vente absente d'une lecture réussie a été supprimée.
    for (const id of ids) states.set(id, { kind: rows ? "unavailable" : "unread" });
    for (const row of rows ?? []) states.set(row.id, saleState(row, now));
  }
  return states;
}

/**
 * Parmi ces ventes, celles dont l'envoi retirerait l'email de la file : l'évaluation des alertes n'en prépare
 * pas, sinon la file se remplirait des mêmes à chaque collecte. Seules celles que leur statut, leur prix
 * d'adjudication ou leur date rend douteuses sont relues ; une vente illisible est laissée à l'envoi, qui la
 * relit. `known` garde les états déjà lus, que les alertes d'un même compte partagent.
 */
export async function readUnavailableSaleIds(
  sales: readonly AuctionSale[],
  now: Date,
  known: Map<string, AlertSaleState>,
): Promise<ReadonlySet<string>> {
  const doubtful = sales.filter(
    (sale) =>
      sale.status === "postponed" ||
      sale.adjudication_price_eur != null ||
      isPastDueDate(saleDueDate(sale), now),
  );
  const missing = doubtful.map(({ id }) => id).filter((id) => !known.has(id));
  for (const [id, state] of await readAlertSaleStates(missing, now)) known.set(id, state);
  return new Set(
    doubtful.map(({ id }) => id).filter((id) => known.get(id)?.kind === "unavailable"),
  );
}

/**
 * L'instantané d'une notification avec la date, le lieu et la mise à prix du jour. Si la mise à prix a
 * changé, l'écart avec le marché et les raisons calculées sur l'ancienne en sortent.
 */
export function withCurrentSale(
  notificationSnapshot: unknown,
  current: CurrentAlertSale,
): Record<string, unknown> {
  const snapshot = asRecord(notificationSnapshot);
  const sale = asRecord(snapshot.sale);
  const match = asRecord(snapshot.match);
  const samePrice = numberValue(sale.startingPriceEur) === current.startingPriceEur;
  return {
    ...snapshot,
    sale: {
      ...sale,
      saleDate: current.saleDate,
      startingPriceEur: current.startingPriceEur,
      saleVenueType: current.venueType,
      saleProcedure: current.procedure,
    },
    match: samePrice
      ? match
      : {
          ...match,
          marketDiscountPct: null,
          reasons: stringArrayValue(match.reasons).filter(
            (reason) => !PRICE_REASONS.includes(alertReasonLabel(reason)),
          ),
        },
  };
}
