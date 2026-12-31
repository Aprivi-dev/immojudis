import "server-only";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { parseStored } from "@/lib/api-error-detail";
import { ConfigurationError } from "@/lib/api-errors";
import {
  readUserEmail,
  resolveNoReplyEmailConfig,
  type EmailAlertDeliveryConfig,
} from "@/lib/email-alerts";
import { EMAIL_PASS_BUDGET_MS, runEmailPass } from "@/lib/email-campaign-pass";
import { saleCompletionEmailMode, type EmailFeatureMode } from "@/lib/email-feature-mode";
import { errorCode } from "@/lib/log-error-code";
import { saleDetailPath } from "@/lib/navigation";
import { parisDateKey, startOfParisDay } from "@/lib/paris-time";
import { openSendGate } from "@/lib/resend-limits";
import { buildSaleCompletionMessage, type CompletedSale } from "@/lib/sale-completion-emails";
import { dispatchOutcomeMarks } from "@/lib/sale-reminders-store";
import { sendTrackedEmail } from "@/lib/send-tracked-email";

/**
 * Ventes débloquées complétées : relevé quotidien des informations connues de chaque vente, puis un email par compte et
 * par jour au plus. La base porte la règle (migration 20270105002300) : ce qui est un complément, à qui l'annoncer, et la
 * réservation prise avant l'envoi. Ici, le passage et l'envoi.
 *
 * `SALE_COMPLETION_EMAIL_MODE` :
 * - `off` (défaut) : rien n'est lu, relevé ni envoyé ;
 * - `internal` : un exemple fictif, objet « [Test interne] », à chaque administrateur, une fois par jour ; aucune vente
 *   relevée, aucun compte réel lu ;
 * - `on` : relevé et envois. Le premier passage relève l'existant et n'annonce rien.
 */

/** L'exemple du mode `internal` : une vente fictive, dont le lien mène à l'annonce exemple du site. */
const SAMPLE_SALE: CompletedSale = {
  path: "/annonce-exemple",
  propertyType: "house",
  city: "Exempleville",
  tribunalName: "Tribunal judiciaire d’Exempleville",
  tribunalCity: "Exempleville",
  kinds: ["surface", "piece", "proces_verbal"],
};

const queueSchema = z.object({
  recipients: z.array(z.string()),
  needs_review: z.number().int().nonnegative(),
});
const claimSchema = z.array(
  z.object({
    id: z.string(),
    sale_id: z.string(),
    kind: z.string(),
    property_type: z.string().nullable(),
    city: z.string().nullable(),
    tribunal_name: z.string().nullable(),
    tribunal_city: z.string().nullable(),
  }),
);

export type SaleCompletionSummary = {
  mode: EmailFeatureMode;
  /** Ventes relevées. */
  observed: number;
  /** Comptes à qui un email est dû. */
  due: number;
  sent: number;
  failed: number;
  /** Plus rien à envoyer au moment de réserver (déjà parti, opposition, vente masquée entre-temps). */
  skipped: number;
  /** Emails en échec dont le jour ou les essais sont passés, depuis sept jours : jamais repris, donc signalés. */
  needsReview: number;
  /** Comptes reportés sans consommer d'essai : limite du prestataire, ou réserve atteinte. */
  deferredAccountCount: number;
  configured: boolean;
  interrupted: boolean;
};

type Claim = { ids: string[]; sales: CompletedSale[]; idempotencyKey: string };

function salesOfClaim(rows: z.infer<typeof claimSchema>): CompletedSale[] {
  const sales = new Map<string, CompletedSale & { kinds: string[] }>();
  for (const row of rows) {
    const sale = sales.get(row.sale_id) ?? {
      path: saleDetailPath(row.sale_id),
      propertyType: row.property_type,
      city: row.city,
      tribunalName: row.tribunal_name,
      tribunalCity: row.tribunal_city,
      kinds: [],
    };
    sale.kinds.push(row.kind);
    sales.set(row.sale_id, sale);
  }
  return [...sales.values()];
}

async function claimEmail(userId: string, now: Date): Promise<Claim | null> {
  const { data, error } = await supabaseAdmin.rpc("claim_sale_completion_email", {
    p_user_id: userId,
    p_now: now.toISOString(),
  });
  if (error) throw error;
  const rows = parseStored(claimSchema, data, "ventes complétées");
  if (!rows.length) return null;
  return {
    ids: rows.map((row) => row.id),
    sales: salesOfClaim(rows),
    // Le compte et le jour, pas les lignes : une reprise qui en compte moins ne peut pas devenir un second email.
    idempotencyKey: `immojudis-sale-completion-${userId}-${parisDateKey(now)}`,
  };
}

/** L'exemple d'un administrateur : aucune ligne au journal, une clé d'idempotence par jour. */
async function sampleEmail(userId: string, now: Date): Promise<Claim> {
  return {
    ids: [],
    sales: [SAMPLE_SALE],
    idempotencyKey: `immojudis-sale-completion-internal-${userId}-${parisDateKey(now)}`,
  };
}

/**
 * Refus pour limite : l'email n'est pas parti. Ses lignes sont effacées quel que soit le nombre d'essais, donc dues de
 * nouveau ; `releaseEmailClaim` rendrait une reprise à son jour passé, d'où rien ne repart.
 */
async function releaseNotices(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const { error } = await supabaseAdmin
    .from("sale_completion_notices")
    .delete()
    .in("id", ids)
    .eq("status", "pending");
  if (error) throw error;
}

async function administrators(): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from("user_profiles")
    .select("user_id")
    .eq("user_role", "admin");
  if (error) throw error;
  return (data ?? []).map((row) => row.user_id);
}

async function observeAndQueue(now: Date) {
  const p_now = now.toISOString();
  const observation = await supabaseAdmin.rpc("observe_sale_completions", { p_now });
  if (observation.error) throw observation.error;
  const queue = await supabaseAdmin.rpc("get_sale_completion_queue", { p_now });
  if (queue.error) throw queue.error;
  return {
    observed: observation.data ?? 0,
    ...parseStored(queueSchema, queue.data, "file des ventes complétées"),
  };
}

export async function runSaleCompletions({
  mode = saleCompletionEmailMode(),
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
} = {}): Promise<SaleCompletionSummary> {
  const summary: SaleCompletionSummary = {
    mode,
    observed: 0,
    due: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    needsReview: 0,
    deferredAccountCount: 0,
    configured: true,
    interrupted: false,
  };
  if (mode === "off") return summary;

  const deadline = Date.now() + budgetMs;
  let recipients: string[];
  if (mode === "internal") recipients = await administrators();
  else {
    const queue = await observeAndQueue(now);
    recipients = queue.recipients;
    summary.observed = queue.observed;
    summary.needsReview = queue.needs_review;
  }
  summary.due = recipients.length;
  if (!recipients.length) return summary;

  const { apiKey, from, appUrl } = config;
  if (!config.configured || !apiKey || !from || !appUrl) {
    summary.configured = false;
    return summary;
  }

  const claim = mode === "internal" ? sampleEmail : claimEmail;
  const journal = dispatchOutcomeMarks("sale_completion_notices");
  const gate = openSendGate({ reserve: true });

  async function processUser(userId: string) {
    const claimed = await claim(userId, now);
    if (!claimed) {
      summary.skipped += 1;
      return;
    }
    const { ids, sales, idempotencyKey } = claimed;
    const recipientEmail = await readUserEmail(userId);
    if (!recipientEmail) {
      await journal.markFailed(ids, { error: "email_unavailable" });
      summary.failed += 1;
      return;
    }
    let messageId: string | null;
    try {
      const receipt = await sendTrackedEmail({
        apiKey: apiKey!,
        message: buildSaleCompletionMessage({
          userId,
          sales,
          recipientEmail,
          from: from!,
          appUrl: appUrl!,
          internal: mode === "internal",
          // Le lien d'arrêt est daté du jour : une reprise envoie le même contenu sous la même clé.
          now: startOfParisDay(now),
        }),
        idempotencyKey,
        fetchImpl,
        category: "completion",
        templateKey: "sale_completion",
        mode: mode === "internal" ? "internal" : "on",
        userId,
      });
      gate.accepted(receipt);
      messageId = receipt.id;
    } catch (error) {
      const limit = gate.refused(error);
      if (limit) await releaseNotices(ids);
      else await journal.markFailed(ids, { error: "send_failed" });
      if (limit === "quota") {
        summary.deferredAccountCount += 1;
        return;
      }
      summary.failed += 1;
      console.warn(
        JSON.stringify({
          scope: "sale-completions",
          event: "send_failed",
          error: errorCode(error),
        }),
      );
      return;
    }
    summary.sent += 1;
    await journal.markSent(ids, { messageId, at: now });
  }

  const pass = await runEmailPass(recipients, processUser, {
    deadline,
    gate,
    name: "Sale completions",
  });
  summary.interrupted = pass.truncated;
  summary.deferredAccountCount += pass.deferredAccountCount;
  return summary;
}

/** Fait échouer le passage (donc la supervision) quand il n'est pas allé au bout. */
export function assertSaleCompletionsComplete(summary: SaleCompletionSummary): void {
  if (!summary.configured) {
    throw new ConfigurationError(
      `Ventes complétées : ${summary.due} email(s) dû(s) mais Resend n'est pas configuré (RESEND_API_KEY, ALERT_EMAIL_FROM, SITE_URL).`,
    );
  }
  if (summary.failed > 0) {
    throw new Error(`Sale completions: ${summary.failed} of ${summary.due} sends failed.`);
  }
  if (summary.interrupted) {
    throw new Error("Sale completions: pass stopped by its time budget, resumed next run.");
  }
}
