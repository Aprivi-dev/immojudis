/**
 * Refus et limites du prestataire d'envoi (Resend) : seule règle qui dit si un email refusé peut repartir, et quand
 * un passage d'envois doit s'arrêter. Module pur : ni base ni réseau.
 */

/**
 * - `quota` : limite du jour (remise à zéro à minuit UTC) ou du mois. Réessayer dans la journée ne sert à rien.
 * - `rate` : envois trop rapprochés. Quelques secondes suffisent.
 */
export type ResendLimit = "quota" | "rate";

const QUOTA_ERROR_NAMES: ReadonlySet<string> = new Set([
  "daily_quota_exceeded",
  "monthly_quota_exceeded",
]);

/**
 * Réponse d'erreur de Resend, à distinguer d'un délai dépassé ; elle ne prouve pas toujours que l'email n'est pas
 * parti (`isCertainResendRefusal`). `status` est le statut HTTP de Resend, `errorName` le nom de l'erreur dans sa
 * réponse, `limit` la limite atteinte s'il s'agit d'une limite. Le message (motif donné par Resend, sinon le
 * statut) est un détail pour l'administrateur.
 */
export class ResendRejectedError extends Error {
  readonly status: number;
  readonly errorName: string | null;
  readonly limit: ResendLimit | null;

  constructor(status: number, detail?: string, errorName?: string) {
    super(detail ?? `Resend a refusé l'envoi (${status}).`);
    this.name = "ResendRejectedError";
    this.status = status;
    this.errorName = errorName ?? null;
    if (status !== 429) this.limit = null;
    else this.limit = QUOTA_ERROR_NAMES.has(errorName ?? "") ? "quota" : "rate";
  }
}

/** 409 : la clé d'idempotence a déjà servi. 5xx : Resend a pu accepter l'email avant sa panne. */
export function isCertainResendRefusal(error: unknown): boolean {
  return error instanceof ResendRejectedError && error.status < 500 && error.status !== 409;
}

/** Clé ou domaine d'envoi refusés : la cause est chez nous, le même email partira une fois la configuration réparée. */
export function isResendConfigurationRefusal(error: unknown): boolean {
  return error instanceof ResendRejectedError && (error.status === 401 || error.status === 403);
}

/** La limite de Resend que dit cette erreur, ou `null` : l'email n'est pas parti et peut repartir plus tard. */
export function resendLimit(error: unknown): ResendLimit | null {
  return error instanceof ResendRejectedError ? error.limit : null;
}

/**
 * Envois du jour au-delà desquels les emails qui peuvent attendre (alertes, résultats, bilan de la semaine,
 * accueil) s'arrêtent, pour laisser partir les emails indispensables : connexion, paiement, rappels d'audience,
 * demandes de droits. L'offre gratuite de Resend accepte 100 emails par jour. Resend ne donne le compte du jour
 * qu'après un envoi, et sur cette offre seulement : sans lui, aucun effet, et un passage peut dépasser la réserve
 * des quelques envois déjà lancés.
 */
export const DAILY_SENDS_BEFORE_RESERVE = 85;

/** Ce que Resend dit d'un email accepté. `dailySendCount` : emails déjà envoyés dans la journée, si connu. */
export type ResendReceipt = { id: string | null; dailySendCount?: number | null };

/**
 * Arrêt d'un passage d'envois : `closed` devient vrai quand Resend refuse pour limite de quota ou, avec `reserve`,
 * quand la réserve des emails indispensables est atteinte. Plus rien ne part ensuite dans ce passage.
 */
export function openSendGate({ reserve }: { reserve: boolean }) {
  let closed = false;
  return {
    get closed() {
      return closed;
    },
    accepted({ dailySendCount }: ResendReceipt): void {
      if (reserve && (dailySendCount ?? 0) >= DAILY_SENDS_BEFORE_RESERVE) closed = true;
    },
    /** Rend la limite atteinte, ou `null` pour toute autre erreur. */
    refused(error: unknown): ResendLimit | null {
      const limit = resendLimit(error);
      if (limit === "quota") closed = true;
      return limit;
    },
  };
}
export type SendGate = ReturnType<typeof openSendGate>;
