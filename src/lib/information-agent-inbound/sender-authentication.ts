import "server-only";
import { asRecord } from "@/lib/guards";
import { ownMailDomainOf } from "@/lib/information-agent/contact-structure";

const RESEND_AUTHENTICATION_RESULTS = [
  "pass",
  "fail",
  "gray",
  "processing_failed",
  "unknown",
] as const;
type ResendAuthenticationResult = (typeof RESEND_AUTHENTICATION_RESULTS)[number];
type NormalizedInboundAuthenticationResult = ResendAuthenticationResult | "missing";

export type InboundSenderAuthentication = {
  status: "pass" | "fail" | "unverified";
  spf: NormalizedInboundAuthenticationResult;
  dkim: NormalizedInboundAuthenticationResult;
  dmarc: NormalizedInboundAuthenticationResult;
};

/**
 * Qui a écrit, d'après l'adresse : le contact sollicité (`recipient`), une adresse du même domaine propre à sa structure
 * (`same_structure`, lue et publiée comme lui) ou un tiers (`other`, lu sans jamais être publié sans relecture). Un
 * domaine partagé (messagerie grand public ou de profession, `notaires.fr`, `gouv.fr`) ne dit rien de la structure.
 */
export type InboundSender = "recipient" | "same_structure" | "other";

export function inboundSenderOf(
  senderEmail: string | null,
  recipientEmail: string | null,
): InboundSender {
  if (!senderEmail || !recipientEmail) return "other";
  if (senderEmail === recipientEmail) return "recipient";
  const domain = ownMailDomainOf(senderEmail);
  return domain !== null && domain === ownMailDomainOf(recipientEmail) ? "same_structure" : "other";
}

/** Marques de l'expéditeur sur le message ; lues par la publication automatique et l'affichage de la source. */
export function inboundSenderMetadata(sender: InboundSender) {
  return {
    sender_matches_recipient: sender === "recipient",
    ...(sender === "same_structure" ? { sender_same_structure: true } : {}),
  };
}

type InboundReviewReason =
  | "sender_mismatch"
  | "sender_authentication_failed"
  | "sender_authentication_unverified";

export function normalizeInboundSenderAuthentication(value: unknown): InboundSenderAuthentication {
  const authentication = asRecord(value);
  const spf = normalizeInboundAuthenticationResult(authentication.spf);
  const dkim = normalizeInboundAuthenticationResult(authentication.dkim);
  const dmarc = normalizeInboundAuthenticationResult(authentication.dmarc);

  // DMARC passes when at least one aligned mechanism (SPF or DKIM) passes.
  // Do not require both mechanisms: legitimate forwarded or relayed mail can
  // fail one while still carrying a valid aligned result through the other.
  const hasAlignedAuthentication = dmarc === "pass" && (spf === "pass" || dkim === "pass");
  // A failed DMARC check, or failures from both alignment mechanisms, is an
  // explicit authentication failure. A single SPF/DKIM failure is compatible
  // with a passing DMARC result through the other aligned mechanism.
  const hasAuthenticationFailure = dmarc === "fail" || (spf === "fail" && dkim === "fail");

  return {
    status: hasAlignedAuthentication ? "pass" : hasAuthenticationFailure ? "fail" : "unverified",
    spf,
    dkim,
    dmarc,
  };
}

function normalizeInboundAuthenticationResult(
  value: unknown,
): NormalizedInboundAuthenticationResult {
  if (value === undefined || value === null) return "missing";
  return isResendAuthenticationResult(value) ? value : "unknown";
}

function isResendAuthenticationResult(value: unknown): value is ResendAuthenticationResult {
  return (
    typeof value === "string" &&
    (RESEND_AUTHENTICATION_RESULTS as readonly string[]).includes(value)
  );
}

/** `outsiderUnread` : un tiers a épuisé les pièces du dossier, ou n'a pas d'adresse lisible. */
export function inboundReviewReason({
  sender,
  outsiderUnread,
  senderAuthentication,
}: {
  sender: InboundSender;
  outsiderUnread: boolean;
  senderAuthentication: InboundSenderAuthentication;
}): InboundReviewReason | null {
  if (sender === "other" && (outsiderUnread || senderAuthentication.status !== "pass")) {
    return "sender_mismatch";
  }
  if (senderAuthentication.status === "fail") return "sender_authentication_failed";
  if (senderAuthentication.status !== "pass") {
    return "sender_authentication_unverified";
  }
  return null;
}
