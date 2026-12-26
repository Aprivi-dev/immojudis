import { LEGAL_DOCUMENTS, privacyVersionAtLeast } from "@/lib/legal-documents";
import { isNotaryMailDomain } from "@/lib/information-agent/contact-structure";

/**
 * Remerciement automatique à l'avocat qui a répondu : interrupteur, et demandes dont le pied l'annonce. Module sans
 * réseau ni base. Ordre d'ouverture : politique de confidentialité en ligne, puis nouveau pied, puis envoi
 * (docs/runbooks/information-agent.md, « Remerciement automatique »).
 */

/**
 * Version minimale de la politique de confidentialité publiée : celle qui annonce le remerciement. AUCUNE ne l'annonce
 * encore. Valeur volontairement hors d'atteinte : une version publiée pour un autre motif ne doit jamais ouvrir l'envoi.
 * À remplacer par la version exacte, dans le même changement que le texte de la politique.
 */
export const THANK_YOU_MIN_PRIVACY_VERSION = "9999-12-31.1";

/** Version du pied qui annonce le remerciement, inscrite avec le message envoyé (`thank_you_footer_version`). */
export const THANK_YOU_FOOTER_VERSION = "thank_you_footer_v1";

/** Seule la valeur exacte `true` ouvre, et seulement avec une politique publiée qui annonce ce message. */
export function informationAgentThankYouOpen(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (
    env.INFORMATION_AGENT_THANK_YOU_ENABLED === "true" &&
    privacyVersionAtLeast(LEGAL_DOCUMENTS.privacy.version, THANK_YOU_MIN_PRIVACY_VERSION)
  );
}

/**
 * Version du pied d'une demande, ou `null` : pied habituel. Seul l'avocat poursuivant d'une vente ni notariale ni de
 * l'État reçoit l'annonce ; une vente dont le brouillon ne dit pas la nature (`undefined`) garde le pied habituel.
 */
export function thankYouFooterVersionFor(
  recipient: {
    recipientKind: string | null;
    role: string | null;
    saleAudience: unknown;
    email: string | null;
  },
  env: Readonly<Record<string, string | undefined>> = process.env,
): typeof THANK_YOU_FOOTER_VERSION | null {
  return informationAgentThankYouOpen(env) &&
    recipient.recipientKind === "source_lawyer" &&
    recipient.role === "lawyer" &&
    recipient.saleAudience === null &&
    recipient.email !== null &&
    !isNotaryMailDomain(recipient.email)
    ? THANK_YOU_FOOTER_VERSION
    : null;
}
