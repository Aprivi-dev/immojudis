"use server";

import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { Resend } from "resend";
import { RateLimitError } from "@/lib/api-errors";
import { deliverContact, type ContactEmail, type ContactState } from "@/lib/contact-message";
import { serverEnv } from "@/lib/env";
import { publicLegalPublisher } from "@/lib/legal-documents";
import { enforceGlobalRateLimit, enforceIpRateLimit } from "@/lib/rate-limit";
import { CONTACT_RATE_LIMITS } from "@/lib/rate-limit-policies";

/**
 * Limiteur partagé du dépôt (tenu en base, donc valable d'une instance Vercel à l'autre) : par adresse,
 * puis pour tout le site. Une base indisponible lève : le message n'est pas envoyé et l'échec est
 * journalisé (voir `deliverContact`).
 */
function sharedLimiter(list: Headers) {
  return {
    async consume(): Promise<boolean> {
      try {
        // Seuls les en-têtes comptent pour l'adresse du visiteur.
        const request = new Request("https://immojudis.local/contact", { headers: list });
        await enforceIpRateLimit({ request, bucketKey: "contact", ...CONTACT_RATE_LIMITS.perIp });
        await enforceGlobalRateLimit({ bucketKey: "contact", ...CONTACT_RATE_LIMITS.global });
        return true;
      } catch (error) {
        if (error instanceof RateLimitError) return false;
        throw error;
      }
    },
  };
}

/** Attentes avant de redemander l'issue d'un envoi identique encore en cours chez Resend. */
const CONCURRENT_SEND_RETRY_DELAYS_MS = [500, 1_500];

/**
 * Envoie l'email une seule fois par contenu. La clé est l'empreinte de tout l'email : deux envois
 * identiques portent la même clé, et un contenu différent ne la reprend jamais (Resend le refuserait).
 * Resend garde une clé 24 heures : au-delà, le même message repart. Deux envois simultanés : le second
 * est refusé tant que le premier n'est pas fini ; redemander avec la même clé rend l'issue du premier.
 */
async function sendContactEmailOnce(resend: Resend, email: ContactEmail) {
  const digest = createHash("sha256").update(JSON.stringify(email)).digest("hex").slice(0, 24);
  for (let attempt = 0; ; attempt += 1) {
    const { error } = await resend.emails.send(
      {
        from: email.from,
        to: [email.to],
        replyTo: email.replyTo,
        subject: email.subject,
        text: email.text,
        tags: email.tags,
      },
      { idempotencyKey: `immojudis-contact-${digest}` },
    );
    if (
      error?.name !== "concurrent_idempotent_requests" ||
      attempt >= CONCURRENT_SEND_RETRY_DELAYS_MS.length
    ) {
      return { error };
    }
    await new Promise((resolve) => setTimeout(resolve, CONCURRENT_SEND_RETRY_DELAYS_MS[attempt]));
  }
}

/**
 * Envoie le message du formulaire de contact à l'équipe via Resend.
 * Destinataire : CONTACT_EMAIL_TO, à défaut l'adresse de contact légale publiée.
 * Expéditeur : CONTACT_EMAIL_FROM seulement, sans repli sur l'expéditeur des alertes : sans lui le
 * formulaire répond qu'il n'est pas disponible et rien n'est envoyé.
 */
export async function sendContactMessage(
  _previous: ContactState,
  formData: FormData,
): Promise<ContactState> {
  const { resendApiKey: apiKey, contactTo, contactFrom: from } = serverEnv().email;
  const to = contactTo || publicLegalPublisher().contactEmail;
  const resend = apiKey ? new Resend(apiKey) : null;

  return deliverContact(
    {
      name: formData.get("name"),
      email: formData.get("email"),
      subject: formData.get("subject"),
      message: formData.get("message"),
      website: formData.get("website"),
    },
    "contact",
    {
      limiter: sharedLimiter(await headers()),
      to,
      from,
      send: resend ? (email) => sendContactEmailOnce(resend, email) : undefined,
    },
  );
}
