import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { ConfigurationError } from "@/lib/api-errors";
import { errorDetailForLog } from "@/lib/error-detail-for-log";
import {
  readUserEmail,
  resolveNoReplyEmailConfig,
  type EmailAlertDeliveryConfig,
} from "@/lib/email-alerts";
import { releaseEmailClaim } from "@/lib/email-claim-release";
import { openSendGate } from "@/lib/resend-limits";
import { sendTrackedEmail } from "@/lib/send-tracked-email";
import { trialEndEmailMode, type EmailFeatureMode } from "@/lib/email-feature-mode";
import { parisDateKey } from "@/lib/paris-time";
import { buildTrialEndMessage } from "@/lib/trial-end-email";
import { EMAIL_PASS_BUDGET_MS } from "@/lib/email-campaign-pass";

/**
 * Envoi de l'email unique de fin d'essai (J+5), appelé chaque jour par `/api/cron/trial-end-email`.
 *
 * Interrupteur `TRIAL_END_EMAIL_MODE` (voir `email-feature-mode.ts`) :
 * - `off` (défaut, et toute valeur inconnue) : le passage réussit sans rien lire ni envoyer ;
 * - `internal` : un message d'exemple, objet « [Test interne] », à chaque administrateur, une fois par
 *   jour au plus. Aucun compte réel n'est lu ni écrit : c'est pour vérifier le rendu et la remise ;
 * - `on` : aux comptes de la file `get_trial_end_notice_queue` (essai qui se termine dans les deux
 *   jours, pas encore prévenus, non désinscrits).
 *
 * Un compte n'est prévenu qu'une fois par fin d'essai : la réservation `claim_trial_end_notice`
 * (journal `launch_offer_end_notices`, clé compte + jour de fin + type `trial_end`) est prise AVANT
 * l'envoi, comme celle du récapitulatif hebdomadaire. Le type garde ce journal distinct du préavis
 * global de fin de l'offre (lignes `launch_offer_end`) : les deux messages d'un même jour ne se bloquent
 * pas. Un échec reste dans le journal (`failed`, code fermé) et la file le reprend dans les 23 heures du
 * premier essai, trois essais au plus : le cron repasse à 14:30 le même jour quand son passage de 12:30
 * a échoué (rattrapage, voir la route). Passé ce délai la ligne n'est plus rejouée (la clé d'idempotence
 * de Resend ne protège d'un doublon que 24 heures) : elle est comptée dans `needsReview`, qui remonte
 * dans le compte rendu du passage. La clé d'idempotence évite le doublon si une réponse s'est perdue.
 *
 * La désinscription (lien du message) est COMMUNE avec le préavis global : elle ajoute le compte à
 * `launch_offer_end_notice_optouts`, que les deux files excluent. Un compte désinscrit de l'un ne reçoit
 * pas l'autre, voulu (une seule liste, un seul geste).
 *
 * Le passage échoue (donc la supervision le voit) quand des envois ont échoué, que le délai l'a
 * interrompu, ou qu'un envoi est dû alors que Resend n'est pas configuré.
 */

const PAGE_LIMIT = 200;

export type TrialEndNoticeSummary = {
  mode: EmailFeatureMode;
  /** Comptes à qui un message est dû (file, ou administrateurs en mode `internal`). */
  due: number;
  sent: number;
  failed: number;
  /** Déjà réservés ou envoyés par un passage précédent, ou désinscrits entre-temps. */
  skipped: number;
  /** Essais épuisés ou trop anciens : un message a pu partir sans qu'on le sache (journal Resend). */
  needsReview: number;
  /** Comptes reportés sans consommer d'essai : le prestataire n'accepte plus d'envois, ou réserve atteinte. */
  deferredAccountCount: number;
  configured: boolean;
  interrupted: boolean;
};

type Recipient = { userId: string; endsAt: string; endsOn: string };

function emptySummary(mode: EmailFeatureMode): TrialEndNoticeSummary {
  return {
    mode,
    due: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    needsReview: 0,
    deferredAccountCount: 0,
    configured: true,
    interrupted: false,
  };
}

function isRecipient(
  value: unknown,
): value is { user_id: string; ends_at: string; ends_on: string } {
  const row = value as Record<string, unknown> | null;
  return (
    typeof row === "object" &&
    row !== null &&
    typeof row.user_id === "string" &&
    typeof row.ends_at === "string" &&
    typeof row.ends_on === "string"
  );
}

/** Les comptes à prévenir : la file de la base (`on`), ou les administrateurs avec une fin d'essai fictive. */
async function loadRecipients(
  mode: "internal" | "on",
  now: Date,
): Promise<{ recipients: Recipient[]; needsReview: number }> {
  if (mode === "internal") {
    const { data, error } = await supabaseAdmin
      .from("user_profiles")
      .select("user_id")
      .eq("user_role", "admin");
    if (error) throw error;
    // Fin d'essai fictive dans deux jours ; la clé du journal est le jour du test, donc un seul
    // message d'exemple par administrateur et par jour.
    const endsAt = new Date(now.getTime() + 2 * 86_400_000).toISOString();
    const today = parisDateKey(now);
    return {
      recipients: (data ?? []).map((row) => ({ userId: row.user_id, endsAt, endsOn: today })),
      needsReview: 0,
    };
  }
  const { data, error } = await supabaseAdmin.rpc("get_trial_end_notice_queue", {
    p_limit: PAGE_LIMIT,
    p_now: now.toISOString(),
  });
  if (error) throw error;
  const queue = (data ?? {}) as { recipients?: unknown; needs_review?: unknown };
  const rows = Array.isArray(queue.recipients) ? queue.recipients.filter(isRecipient) : [];
  return {
    recipients: rows.map((row) => ({
      userId: row.user_id,
      endsAt: row.ends_at,
      endsOn: row.ends_on,
    })),
    needsReview: typeof queue.needs_review === "number" ? queue.needs_review : 0,
  };
}

/** La ligne du journal d'un compte pour cette fin d'essai. */
function noticeKey({ userId, endsOn }: Recipient) {
  return { user_id: userId, ends_on: endsOn, kind: "trial_end" };
}

async function markNotice(
  recipient: Recipient,
  patch:
    | { status: "sent"; message_id: string | null; sent_at: string }
    | { status: "failed"; error: "email_unavailable" | "send_failed" },
  now: Date,
): Promise<void> {
  const { error } = await supabaseAdmin
    .from("launch_offer_end_notices")
    .update({ ...patch, updated_at: now.toISOString() })
    .match(noticeKey(recipient));
  if (error) {
    // Le message est parti (ou a échoué) : on ne le rejoue pas pour autant, la réservation reste.
    console.warn(
      JSON.stringify({
        scope: "trial-end-notices",
        event: "journal_update_failed",
        status: patch.status,
        error: errorDetailForLog(error),
      }),
    );
  }
}

export async function runTrialEndNotices({
  mode = trialEndEmailMode(),
  now = new Date(),
  fetchImpl = fetch,
  config = resolveNoReplyEmailConfig(),
  budgetMs = EMAIL_PASS_BUDGET_MS,
}: {
  mode?: EmailFeatureMode;
  now?: Date;
  fetchImpl?: typeof fetch;
  config?: EmailAlertDeliveryConfig;
  budgetMs?: number;
} = {}): Promise<TrialEndNoticeSummary> {
  const summary = emptySummary(mode);
  if (mode === "off") return summary;

  const { recipients, needsReview } = await loadRecipients(mode, now);
  summary.due = recipients.length;
  summary.needsReview = needsReview;
  if (recipients.length === 0) return summary;

  if (!config.configured || !config.apiKey || !config.from || !config.appUrl) {
    summary.configured = false;
    return summary;
  }

  // Email indispensable (fin des droits) : il part tant que le prestataire l'accepte, réserve comprise.
  const gate = openSendGate({ reserve: false });
  const startedAt = Date.now();
  for (const [index, recipient] of recipients.entries()) {
    if (gate.closed) {
      summary.deferredAccountCount += recipients.length - index;
      break;
    }
    if (Date.now() - startedAt > budgetMs) {
      summary.interrupted = true;
      break;
    }
    try {
      const { data: claimed, error: claimError } = await supabaseAdmin.rpc(
        "claim_trial_end_notice",
        { p_user_id: recipient.userId, p_ends_on: recipient.endsOn, p_now: now.toISOString() },
      );
      if (claimError) throw claimError;
      if (claimed !== true) {
        summary.skipped += 1;
        continue;
      }
      const email = await readUserEmail(recipient.userId);
      if (!email) {
        await markNotice(recipient, { status: "failed", error: "email_unavailable" }, now);
        summary.failed += 1;
        continue;
      }
      const message = await buildTrialEndMessage({
        userId: recipient.userId,
        endsAt: recipient.endsAt,
        recipientEmail: email,
        from: config.from,
        appUrl: config.appUrl,
        internal: mode === "internal",
        now,
      });
      try {
        const result = await sendTrackedEmail({
          apiKey: config.apiKey,
          message,
          // Préfixe `trial-end-` : le préavis global de fin de l'offre garde sa propre clé, sans quoi
          // Resend prendrait l'un des deux messages d'un même jour pour un doublon de l'autre.
          idempotencyKey: `trial-end-immojudis-launch-offer-end-${recipient.userId}-${recipient.endsOn}`,
          fetchImpl,
          category: "launch_offer_end",
          templateKey: "trial_end",
          mode: mode === "internal" ? "internal" : "on",
          userId: recipient.userId,
        });
        gate.accepted(result);
        await markNotice(
          recipient,
          { status: "sent", message_id: result.id, sent_at: now.toISOString() },
          now,
        );
        summary.sent += 1;
      } catch (sendError) {
        const limit = gate.refused(sendError);
        // Refus pour limite : l'email n'est pas parti, il ne consomme pas d'essai.
        if (limit) await releaseEmailClaim("launch_offer_end_notices", noticeKey(recipient));
        else await markNotice(recipient, { status: "failed", error: "send_failed" }, now);
        if (limit === "quota") {
          summary.deferredAccountCount += 1;
          continue;
        }
        summary.failed += 1;
        console.warn(
          JSON.stringify({
            scope: "trial-end-notices",
            event: "send_failed",
            error: errorDetailForLog(sendError),
          }),
        );
      }
    } catch (error) {
      // Réservation ou lecture impossible : le compte reste dû, le passage suivant le reprend.
      summary.failed += 1;
      console.warn(
        JSON.stringify({
          scope: "trial-end-notices",
          event: "claim_failed",
          error: errorDetailForLog(error),
        }),
      );
    }
  }
  return summary;
}

/** Fait échouer le passage (donc la supervision) quand il n'est pas allé au bout. */
export function assertTrialEndNoticesComplete(summary: TrialEndNoticeSummary): void {
  if (!summary.configured) {
    throw new ConfigurationError(
      `Fin d'essai : ${summary.due} message(s) dû(s) mais Resend n'est pas configuré (RESEND_API_KEY, ALERT_EMAIL_FROM, SITE_URL).`,
    );
  }
  if (summary.failed > 0) {
    throw new Error(`Trial end notices: ${summary.failed} of ${summary.due} sends failed.`);
  }
  if (summary.interrupted) {
    throw new Error("Trial end notices: pass stopped by its time budget, resumed next run.");
  }
}
