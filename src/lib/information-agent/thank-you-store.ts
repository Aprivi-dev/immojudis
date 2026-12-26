import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { chunks } from "@/lib/chunks";
import type { ThankYouRefusal, ThankYouState } from "@/lib/information-agent/thank-you-state";

/**
 * Table `information_agent_thank_yous` : au plus un remerciement par dossier, garanti par sa clé primaire et par son
 * déclencheur (migration 20270104210000), pas par ce module.
 */

const DUPLICATE_KEY = "23505";
/** Table absente (migration pas encore appliquée) : aucun remerciement n'a pu être envoyé. */
const MISSING_TABLE = new Set(["42P01", "PGRST205"]);

export type ThankYouRow = ThankYouState & {
  caseId: string;
  subject: string | null;
  bodyText: string | null;
};

export async function loadThankYous(caseIds: readonly string[]): Promise<ThankYouRow[]> {
  const rows: ThankYouRow[] = [];
  for (const ids of chunks([...new Set(caseIds)])) {
    const { data, error } = await supabaseAdmin
      .from("information_agent_thank_yous")
      .select("case_id,status,reason,subject,body_text,sent_at")
      .in("case_id", ids);
    if (error && MISSING_TABLE.has(error.code)) return [];
    if (error) throw error;
    rows.push(
      ...(data ?? []).map((row) => ({
        caseId: row.case_id,
        status: row.status as ThankYouState["status"],
        reason: row.reason,
        subject: row.subject,
        bodyText: row.body_text,
        sentAt: row.sent_at,
      })),
    );
  }
  return rows;
}

/** Crée la ligne du dossier, ou modifie celle qui est encore « non envoyée ». Faux si un autre passage l'a prise. */
async function writeWhileSkipped(
  caseId: string,
  exists: boolean,
  values: { status: "skipped" | "sending"; reason: string | null } & Partial<
    Record<"subject" | "body_text", string>
  >,
): Promise<boolean> {
  const table = supabaseAdmin.from("information_agent_thank_yous");
  if (!exists) {
    const { error } = await table.insert({ case_id: caseId, ...values });
    if (error?.code === DUPLICATE_KEY) return false;
    if (error) throw error;
    return true;
  }
  const { data, error } = await table
    .update(values)
    .eq("case_id", caseId)
    .eq("status", "skipped")
    .select("case_id");
  if (error) throw error;
  return data?.length === 1;
}

export async function recordThankYouRefusal(
  caseId: string,
  exists: boolean,
  reason: ThankYouRefusal,
): Promise<void> {
  await writeWhileSkipped(caseId, exists, { status: "skipped", reason });
}

/** Réserve l'unique envoi du dossier, avant l'appel au fournisseur. Faux : ne pas envoyer. */
export async function claimThankYou(
  caseId: string,
  exists: boolean,
  message: { subject: string; bodyText: string },
): Promise<boolean> {
  return writeWhileSkipped(caseId, exists, {
    status: "sending",
    reason: null,
    subject: message.subject,
    body_text: message.bodyText,
  });
}

export async function settleThankYou(
  caseId: string,
  outcome:
    | { status: "sent"; provider_message_id: string | null; sent_at: string }
    | { status: "failed"; reason: ThankYouRefusal },
): Promise<void> {
  const { error } = await supabaseAdmin
    .from("information_agent_thank_yous")
    .update(outcome)
    .eq("case_id", caseId)
    .eq("status", "sending");
  if (error) throw error;
}
