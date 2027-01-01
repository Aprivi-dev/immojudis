import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { errorCode } from "@/lib/log-error-code";

/**
 * Confirmation par Resend d'un envoi dont on ignore le résultat (« à vérifier »). La demande porte une étiquette avec
 * l'identifiant de son dossier ; les évènements signés « parti » et « remis » la rendent avec l'identifiant et la date du
 * message (`information-agent-inbound/send-confirmation.ts`). Les conditions et l'écriture sont en base (migration
 * 20270105003400). Aucune donnée personnelle dans l'étiquette.
 */
const CASE_TAG = "information_agent_case";
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function informationAgentCaseTag(caseId: string): { name: string; value: string } {
  return { name: CASE_TAG, value: caseId };
}

/** Dossier que désignent les étiquettes d'un évènement de Resend ; `null` pour tout autre message du compte. */
export function taggedInformationAgentCase(
  tags: Readonly<Record<string, string>> | undefined,
): string | null {
  const caseId = tags?.[CASE_TAG];
  return caseId && UUID.test(caseId) ? caseId : null;
}

/** Resend a-t-il déjà confirmé cet envoi ? Dans le doute, non : la demande reste « à vérifier ». */
export async function settleInformationAgentUnverifiedSend(caseId: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("settle_information_agent_unverified_send", {
    p_case_id: caseId,
  });
  if (error) {
    console.error(
      JSON.stringify({
        scope: "information_agent.send",
        code: "send_confirmation_unreadable",
        error: errorCode(error),
      }),
    );
  }
  return data === true;
}
