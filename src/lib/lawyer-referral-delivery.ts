/**
 * Email d'une mise en relation à l'avocat référencé : la même règle pour le serveur, qui l'envoie, et
 * pour les écrans, qui disent s'il est parti. Module pur : le navigateur l'importe aussi.
 */

/** Statuts d'une demande encore ouverte, pour le serveur comme pour les écrans. */
export const OPEN_LAWYER_REFERRAL_STATUSES: readonly string[] = [
  "new",
  "manual_review",
  "sent_to_lawyer",
];

const DELIVERY_STATUSES = ["pending", "sent", "skipped", "failed"] as const;

/** `pending` : enregistré avec la demande, avant l'envoi ; l'issue n'est pas encore connue. */
export type LawyerEmailDeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/**
 * Trace du dernier envoi. `lawyer_id` : l'avocat visé, le seul pour lequel elle vaut ; ce nom est celui que
 * l'export des données d'un compte masque (`privacy-account-export.ts`).
 */
export type LawyerEmailTrace = { status: LawyerEmailDeliveryStatus; lawyer_id: string | null };

/** Trace enregistrée dans `metadata` ; `null` pour une demande qui n'en a pas. */
export function readLawyerEmailTrace(metadata: unknown): LawyerEmailTrace | null {
  const trace = (metadata as { lawyer_email_delivery?: Record<string, unknown> | null } | null)
    ?.lawyer_email_delivery;
  const status = DELIVERY_STATUSES.find((known) => known === trace?.status);
  if (!status) return null;
  return { status, lawyer_id: typeof trace?.lawyer_id === "string" ? trace.lawyer_id : null };
}

/**
 * Envoi à un avocat à qui la demande n'est plus assignée. `metadata.previous_lawyer_deliveries` les garde pour
 * que la demande reste au relevé mensuel de cet avocat, au mois de l'envoi. Rien du demandeur n'y entre.
 * `pending` : l'issue n'a pas été enregistrée ; `sent_at` est la date de l'essai et le relevé ne le compte pas.
 */
export type PreviousLawyerDelivery = {
  status: "sent" | "pending";
  lawyer_id: string;
  sent_at: string;
};

export function readPreviousLawyerDeliveries(metadata: unknown): PreviousLawyerDelivery[] {
  const list = (metadata as { previous_lawyer_deliveries?: PreviousLawyerDelivery[] } | null)
    ?.previous_lawyer_deliveries;
  return Array.isArray(list) ? list : [];
}

export type LawyerReferralDeliveryState = {
  status: string;
  lawyerId: string | null;
  sentAt: string | null;
  trace: LawyerEmailTrace | null;
};

/**
 * L'email est-il parti à l'avocat assigné ? Une demande transmise sans aucune trace est antérieure aux
 * traces : elle est tenue pour envoyée. Une trace sans avocat vaut pour l'avocat assigné. Le statut ne
 * compte pas : il peut avoir changé depuis l'envoi. Le relevé mensuel lit la trace de la même façon en SQL
 * (`admin_lawyer_monthly_statement`), à faire évoluer avec cette règle.
 */
export function lawyerEmailSent({
  lawyerId,
  sentAt,
  trace,
}: Omit<LawyerReferralDeliveryState, "status">): boolean {
  if (!sentAt) return false;
  if (!trace) return true;
  return trace.status === "sent" && (trace.lawyer_id === null || trace.lawyer_id === lawyerId);
}

/** L'email reste-t-il à envoyer pour cette demande ? */
export function lawyerEmailOutstanding(state: LawyerReferralDeliveryState): boolean {
  return state.status === "sent_to_lawyer" && !lawyerEmailSent(state);
}

/** Enregistrer la demande avec ce statut et cet avocat envoie-t-il l'email ? */
export function sendsLawyerReferralEmail(
  current: Omit<LawyerReferralDeliveryState, "status">,
  next: Pick<LawyerReferralDeliveryState, "status" | "lawyerId">,
): boolean {
  if (next.status === "sent_to_lawyer" && next.lawyerId !== current.lawyerId) return true;
  return lawyerEmailOutstanding({ ...current, ...next });
}
