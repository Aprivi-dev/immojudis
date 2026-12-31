import "server-only";
import type { ResendEmailMessage } from "@/lib/email-alerts";
import { emailLayout, emailNoReplyText, emailParagraph, emailSaleCard } from "@/lib/email-layout";
import { createUnsubscribeToken } from "@/lib/email-unsubscribe-token";
import { escapeHtml } from "@/lib/guards";
import { completionText } from "@/lib/sale-completion";
import { publicLocation, publicTitle } from "@/lib/sale-reminders";

/**
 * Email « vente débloquée complétée » : une information qui manquait est arrivée. Message de service tant qu'il :
 * - ne contient ni prix, ni offre, ni invitation à débloquer une autre vente ;
 * - nomme le type d'information, jamais sa valeur, et la vente par son type de bien, sa commune et son tribunal, jamais
 *   par son adresse ;
 * - porte un lien d'arrêt en un clic, qui n'arrête que lui (aussi en en-tête `List-Unsubscribe`, RFC 8058).
 */

export type CompletedSale = {
  /** Chemin de la fiche sur le site. */
  path: string;
  propertyType: string | null;
  city: string | null;
  tribunalName: string | null;
  tribunalCity: string | null;
  kinds: readonly string[];
};

const DISCLAIMER = "Ces informations peuvent évoluer. Vérifiez-les dans les pièces de la vente.";
const UNSUBSCRIBE_LABEL = "Ne plus recevoir ces messages";
const SALE_LINK_LABEL = "Voir la fiche";

export function buildSaleCompletionMessage({
  userId,
  sales,
  recipientEmail,
  from,
  appUrl,
  internal = false,
  now = new Date(),
  env,
}: {
  userId: string;
  sales: readonly CompletedSale[];
  recipientEmail: string;
  from: string;
  appUrl: string;
  /** Exemple envoyé aux administrateurs (`SALE_COMPLETION_EMAIL_MODE=internal`) : l'objet le dit. */
  internal?: boolean;
  now?: Date;
  env?: Pick<NodeJS.ProcessEnv, string>;
}): ResendEmailMessage & { unsubscribeUrl: string } {
  const [first] = sales;
  if (!first) throw new Error("Sale completion email: no sale to announce.");
  const unsubscribeUrl = `${appUrl}/api/notification-preferences/unsubscribe?token=${encodeURIComponent(
    createUnsubscribeToken({ userId, scope: { kind: "sale-completions" }, now, env }),
  )}`;
  const cards = sales.map((sale) => ({
    title: publicTitle({ property_type: sale.propertyType, city: sale.city }),
    location: publicLocation({
      tribunal_name: sale.tribunalName,
      tribunal_city: sale.tribunalCity,
    }),
    added: completionText(sale.kinds),
    url: `${appUrl}${sale.path}`,
  }));
  const single = cards.length === 1;
  const subject = `${internal ? "[Test interne] " : ""}${
    single ? `Fiche complétée : ${cards[0].title}` : `${cards.length} fiches complétées`
  }`;
  const intro = single
    ? "La fiche d’une vente que vous avez débloquée a été complétée."
    : `Les fiches de ${cards.length} ventes que vous avez débloquées ont été complétées.`;
  const reason = `Vous recevez ce message parce que vous avez débloqué ${
    single ? "cette vente" : "ces ventes"
  } sur Immojudis. Un message par jour au plus.`;

  return {
    from,
    to: recipientEmail,
    // Message automatique : aucune adresse de réponse.
    replyTo: null,
    subject,
    text: [
      "Bonjour,",
      "",
      intro,
      "",
      ...cards.flatMap((card) => [
        `- ${card.title}${card.location ? ` - ${card.location}` : ""}`,
        `  Ajouté : ${card.added}`,
        `  ${SALE_LINK_LABEL} : ${card.url}`,
        "",
      ]),
      DISCLAIMER,
      "",
      reason,
      `${UNSUBSCRIBE_LABEL} : ${unsubscribeUrl}`,
      "",
      emailNoReplyText(),
    ].join("\n"),
    html: emailLayout({
      title: subject,
      preheader: single
        ? `Ajouté : ${cards[0].added}.`
        : cards.map((card) => card.title).join(", "),
      content: [
        emailParagraph("Bonjour,", { marginBottom: 8 }),
        emailParagraph(escapeHtml(intro), { marginBottom: 20 }),
        ...cards.map((card) =>
          emailSaleCard({
            title: card.title,
            location: card.location,
            facts: [{ label: "Ajouté", value: card.added }],
            action: { href: card.url, text: SALE_LINK_LABEL },
          }),
        ),
        emailParagraph(escapeHtml(DISCLAIMER), { tone: "muted", size: "caption", marginBottom: 0 }),
      ].join(""),
      footer: {
        noReply: true,
        reason,
        links: [{ text: UNSUBSCRIBE_LABEL, href: unsubscribeUrl }],
      },
    }),
    unsubscribeUrl,
    oneClickUnsubscribe: true,
  };
}
