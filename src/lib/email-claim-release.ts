import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

/** Journaux d'envoi où un essai est réservé avant de partir (`claim_*`), trois essais au plus. */
type EmailClaimTable =
  | "sale_reminder_dispatches"
  | "sale_result_dispatches"
  | "weekly_digest_dispatches"
  | "onboarding_email_notices"
  | "launch_offer_end_notices";

/**
 * Rend l'essai d'un envoi que le prestataire a refusé pour limite : l'email n'est pas parti, il ne compte pas parmi
 * les trois essais. Un premier essai est effacé, comme s'il n'avait jamais été réservé ; un essai suivant est repris
 * à l'essai précédent, en échec, donc à refaire. `key` désigne une seule ligne ; une ligne qui n'est plus en cours
 * d'envoi n'est pas touchée.
 */
export async function releaseEmailClaim(
  table: EmailClaimTable,
  key: Readonly<Record<string, string>>,
): Promise<void> {
  // Mêmes colonnes d'état dans les cinq tables ; `key` ne porte que des colonnes de texte de la table choisie.
  const journal = () => supabaseAdmin.from(table as "sale_reminder_dispatches");
  const inProgress = { ...key, status: "pending" };

  const { data, error } = await journal().select("attempts").match(inProgress).maybeSingle();
  if (error) throw error;
  if (!data) return;

  const claimed = { ...inProgress, attempts: data.attempts };
  const { error: releaseError } =
    data.attempts > 1
      ? await journal()
          .update({
            status: "failed",
            error: "send_failed",
            attempts: data.attempts - 1,
            updated_at: new Date().toISOString(),
          })
          .match(claimed)
      : await journal().delete().match(claimed);
  if (releaseError) throw releaseError;
}
