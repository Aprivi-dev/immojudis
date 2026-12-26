import "server-only";
import {
  isAutopilotRecipient,
  type AutopilotRecipient,
} from "@/lib/information-agent/autopilot-send-guard";
import { logThankYouFailure } from "@/lib/information-agent/thank-you-log";
import {
  THANK_YOU_FOOTER_VERSION,
  thankYouOpenToLawyer,
} from "@/lib/information-agent/thank-you-switch";

/**
 * Pied d'une demande : sa version quand il annonce le remerciement, `null` pour le pied habituel. Annoncé seulement à un
 * destinataire à qui la politique de confidentialité permet un message automatique, même si la demande est validée à la
 * main : la règle est celle du pilote. Fermé : rien n'est lu. Dans le doute, lecture impossible comprise, pied habituel.
 */
export async function loadThankYouFooterVersion(
  {
    role,
    saleAudience,
    saleId,
    ...recipient
  }: Omit<AutopilotRecipient, "saleId"> & {
    saleId: string | null;
    role: string | null;
    saleAudience: unknown;
  },
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<typeof THANK_YOU_FOOTER_VERSION | null> {
  if (!saleId || !thankYouOpenToLawyer({ ...recipient, role, saleAudience }, env)) return null;
  try {
    return (await isAutopilotRecipient({ ...recipient, saleId }, new Date()))
      ? THANK_YOU_FOOTER_VERSION
      : null;
  } catch (error) {
    logThankYouFailure("footer", error);
    return null;
  }
}
