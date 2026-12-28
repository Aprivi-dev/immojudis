import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Json, Tables } from "@/integrations/supabase/types";
import { PublicApiError } from "@/lib/api-errors";
import { errorCodeForLog } from "@/lib/error-detail-for-log";
import { formatDateTime } from "@/lib/format/dates";
import {
  erasureStartOf,
  erasureStartedSince,
  pendingErasureApprovalOf,
  withErasureApproval,
  type ErasureApproval,
} from "@/lib/privacy-erasure-mark";
import { ERASURE_EXECUTED_CODES, OPEN_PRIVACY_REQUEST_STATUSES } from "@/lib/privacy-request-types";
import { ErasureTableError, executeApprovedErasure } from "@/lib/privacy-requests";

/**
 * Effacements approuvés par le propriétaire sans passer par Conformité. L'approbation est une marque,
 * `metadata.erasure_approval`, écrite par `supabase/repairs/20270105100000_approve_account_erasure.sql` ;
 * `operational-health` exécute ensuite l'effacement, un par passage, avec le même code que le bouton.
 * Mode d'emploi : `docs/runbooks/demandes-de-droits.md`.
 */

/** Durée d'une approbation. Le fichier SQL applique la même (vérifié par un test). */
export const ERASURE_APPROVAL_VALIDITY_HOURS = 24;
export const ERASURE_APPROVAL_MAX_ATTEMPTS = 5;
/**
 * Une tentative plus récente est peut-être encore en cours, ou vient du même passage repris par
 * `runMonitoredJob`. Plus long qu'une fonction (300 s), plus court que l'écart entre deux passages (30 min).
 */
const ATTEMPT_SPACING_MS = 20 * 60_000;
const ATTEMPTS_EXHAUSTED = `${ERASURE_APPROVAL_MAX_ATTEMPTS} essais sans succès`;
const APPROVED_READ_LIMIT = 50;
const MAX_NOTES_LENGTH = 8000;
const MAX_REASON_LENGTH = 1500;

const APPROVED_COLUMNS = "id,status,resolution_code,operator_notes,metadata,updated_at";
type ApprovedRow = Pick<
  Tables<"data_subject_requests">,
  "id" | "status" | "resolution_code" | "operator_notes" | "metadata" | "updated_at"
>;

/** Résultat d'un passage, enregistré avec la tâche : jamais un identifiant ni un message d'erreur. */
export type ApprovedErasureSummary = {
  /**
   * `none` : rien à exécuter ; `retry` : panne, nouvel essai au passage suivant ; `unavailable` : la base n'a
   * pas répondu avant toute tentative.
   */
  outcome: "none" | "executed" | "refused" | "retry" | "failed" | "unavailable";
  /** Origine d'une panne : code d'erreur ou nom de table. */
  code?: string;
};

function attemptedRecently(approval: ErasureApproval, now: Date): boolean {
  return (
    approval.last_attempt_at !== undefined &&
    now.getTime() - Date.parse(approval.last_attempt_at) < ATTEMPT_SPACING_MS
  );
}

function isExpired(approval: ErasureApproval, metadata: Json, now: Date): boolean {
  const age = now.getTime() - Date.parse(approval.approved_at);
  return (
    age > ERASURE_APPROVAL_VALIDITY_HOURS * 3_600_000 && !erasureStartedSince(approval, metadata)
  );
}

function failureCode(error: unknown): string {
  return error instanceof ErasureTableError ? error.table : errorCodeForLog(error);
}

function isOpen(row: ApprovedRow): boolean {
  return (OPEN_PRIVACY_REQUEST_STATUSES as readonly string[]).includes(row.status);
}

async function readRow(requestId: string): Promise<ApprovedRow> {
  const { data, error } = await supabaseAdmin
    .from("data_subject_requests")
    .select(APPROVED_COLUMNS)
    .eq("id", requestId)
    .single();
  if (error) throw error;
  return data;
}

function log(event: string, code?: string): void {
  console.warn(JSON.stringify({ scope: "privacy-erasure-approval", event, code }));
}

/** Ajoute une ligne au journal opérateur ; s'il est plein, sa fin cède la place à la nouvelle ligne. */
function withOperatorNote(notes: string | null, line: string): string {
  if (!notes) return line;
  return `${notes.slice(0, MAX_NOTES_LENGTH - line.length - 1)}\n${line}`;
}

/** Écrit la marque (`null` : inchangée) si la demande n'a pas changé depuis sa lecture ; rend faux sinon. */
async function writeApproval(
  row: ApprovedRow,
  approval: ErasureApproval | null,
  operatorNote?: string,
): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("data_subject_requests")
    .update({
      ...(approval ? { metadata: withErasureApproval(row.metadata, approval) } : {}),
      ...(operatorNote
        ? { operator_notes: withOperatorNote(row.operator_notes, operatorNote) }
        : {}),
    })
    .eq("id", row.id)
    .eq("updated_at", row.updated_at)
    .select("id");
  if (error) throw error;
  return (data?.length ?? 0) > 0;
}

/**
 * Pose l'issue d'une approbation non exécutée ; la clôture pose l'autre elle-même. Ne lève jamais : une issue
 * non écrite laisse la marque en attente, et le passage suivant refait les mêmes contrôles. Une demande que
 * Conformité a reprise entre-temps ne reçoit la note que si un effacement avait commencé.
 */
async function settle(
  requestId: string,
  status: "refused" | "failed",
  detail: string,
): Promise<void> {
  try {
    const row = await readRow(requestId);
    // Exécutée entre-temps par le bouton : son journal porte déjà le compte-rendu.
    if ((ERASURE_EXECUTED_CODES as readonly string[]).includes(row.resolution_code ?? "")) return;
    const approval = pendingErasureApprovalOf(row.metadata);
    const started = erasureStartOf(row.metadata).startedAt !== null;
    if (!started && !(approval && isOpen(row))) return;
    const reason = [
      detail,
      started
        ? "Un effacement avait commencé : des données ont pu être supprimées, à terminer dans Conformité."
        : "Rien n'a été supprimé.",
    ]
      .join(" ")
      .slice(0, MAX_REASON_LENGTH);
    const title =
      status === "refused" ? "Effacement approuvé refusé" : "Effacement approuvé abandonné";
    const note = `${title} le ${formatDateTime(new Date().toISOString())} : ${reason}`;
    if (!(await writeApproval(row, approval && { ...approval, status, reason }, note))) {
      log("outcome_not_recorded", status);
    }
  } catch (error) {
    log("outcome_not_recorded", failureCode(error));
  }
}

async function refuse(requestId: string, reason: string): Promise<ApprovedErasureSummary> {
  await settle(requestId, "refused", reason);
  return { outcome: "refused" };
}

async function abandon(
  requestId: string,
  cause: string,
  code?: string,
): Promise<ApprovedErasureSummary> {
  await settle(requestId, "failed", `${cause}${code ? ` (dernière erreur : ${code})` : ""}.`);
  return { outcome: "failed", code };
}

/** Le passage suivant reprendra-t-il cette demande ? Oui dans le doute : il refait tous les contrôles. */
async function willBeRetried(requestId: string): Promise<boolean> {
  try {
    const row = await readRow(requestId);
    return isOpen(row) && pendingErasureApprovalOf(row.metadata) !== null;
  } catch {
    return true;
  }
}

async function runApproval(
  row: ApprovedRow,
  approval: ErasureApproval,
  now: Date,
): Promise<ApprovedErasureSummary> {
  if (isExpired(approval, row.metadata, now)) {
    return refuse(row.id, `Approbation expirée (${ERASURE_APPROVAL_VALIDITY_HOURS} heures).`);
  }
  // Dernier essai interrompu avant d'écrire son issue.
  if (approval.attempts >= ERASURE_APPROVAL_MAX_ATTEMPTS) {
    return abandon(row.id, ATTEMPTS_EXHAUSTED);
  }

  // Compté avant d'agir : une exécution interrompue compte aussi, et un second passage simultané s'arrête ici.
  const attempts = approval.attempts + 1;
  const claimed = await writeApproval(row, {
    ...approval,
    attempts,
    last_attempt_at: now.toISOString(),
  });
  if (!claimed) return { outcome: "none" };

  try {
    await executeApprovedErasure(row.id);
  } catch (error) {
    // Un contrôle a refusé : son message est écrit pour l'opérateur, et réessayer n'y changerait rien.
    if (error instanceof PublicApiError) return refuse(row.id, error.message);
    const code = failureCode(error);
    if (attempts >= ERASURE_APPROVAL_MAX_ATTEMPTS) return abandon(row.id, ATTEMPTS_EXHAUSTED, code);
    return (await willBeRetried(row.id))
      ? { outcome: "retry", code }
      : abandon(row.id, "Approbation retirée pendant l'effacement, puis une panne", code);
  }
  return { outcome: "executed" };
}

/**
 * Exécute au plus un effacement approuvé. Ne lève jamais : la tâche de santé garde ses autres résultats, et
 * l'alerte d'échéance continue de signaler une demande restée ouverte. À appeler après
 * `followUpPrivacyRequests`, qui écrit aussi dans `metadata`.
 */
export async function runApprovedErasure(now: Date): Promise<ApprovedErasureSummary> {
  let summary: ApprovedErasureSummary;
  try {
    const { data, error } = await supabaseAdmin
      .from("data_subject_requests")
      .select(APPROVED_COLUMNS)
      .in("status", OPEN_PRIVACY_REQUEST_STATUSES)
      .eq("metadata->erasure_approval->>status", "approved")
      .order("submitted_at", { ascending: true })
      .order("id", { ascending: true })
      .limit(APPROVED_READ_LIMIT);
    if (error) throw error;
    summary = { outcome: "none" };
    for (const row of data ?? []) {
      const approval = pendingErasureApprovalOf(row.metadata);
      if (!approval || attemptedRecently(approval, now)) continue;
      summary = await runApproval(row, approval, now);
      break;
    }
  } catch (error) {
    summary = { outcome: "unavailable", code: failureCode(error) };
  }
  if (summary.outcome !== "none") log(summary.outcome, summary.code);
  return summary;
}
