import type { ThankYouMessage } from "../src/lib/information-agent/thank-you-message";
import {
  emailLayout,
  emailLink,
  emailPanel,
  emailParagraph,
  escapeEmailHtml as e,
} from "../src/lib/email-layout";

export type ThankYouFooter = {
  controllerName: string;
  controllerAddress: string;
  contactEmail: string;
  privacyUrl: string;
  optOutUrl: string;
};

const OPT_OUT_LABEL = "Ne plus être contacté";

/**
 * Remerciement à l'avocat qui a répondu : le texte de `thank-you-message.ts`, puis un pied court qui renvoie à celui de
 * la demande et à la politique de confidentialité. Même cadre que la demande, sans lien vers le site.
 */
export function buildThankYouParts({
  message,
  footer,
}: {
  message: ThankYouMessage;
  footer: ThankYouFooter;
}): { html: string; text: string } {
  const { controllerName, controllerAddress, contactEmail } = footer;
  const why = {
    label: "Pourquoi ce message ?",
    text: `Vous avez répondu à notre demande du ${message.requestSentOn}. Ce message unique vous en remercie ; il ne contient ni question ni offre commerciale. Il est envoyé automatiquement à partir d’un modèle fixe, sans relecture par un membre de l’équipe. Responsable de traitement : ${controllerName}, ${controllerAddress}, ${contactEmail}.`,
  };
  const rights = {
    label: "Vos données et vos droits :",
    before: "l’information complète figure dans notre demande et dans la ",
    after: `Accès, rectification, effacement, limitation : répondez à ce message ou écrivez à ${contactEmail}. Une information est retirée de la fiche au plus tard un mois après votre demande.`,
  };
  const objection = {
    label: "Opposition :",
    text: "vous pouvez vous opposer à tout moment, sans motif, à ce que nous vous contactions.",
  };
  const caption = (label: string, html: string) =>
    emailParagraph(`<strong>${e(label)}</strong> ${html}`, {
      tone: "muted",
      size: "caption",
      marginBottom: 10,
    });
  const paragraphs = message.bodyText.split("\n\n");
  const html = emailLayout({
    title: message.subject,
    preheader: "Nous avons bien reçu votre réponse.",
    siteLinks: false,
    content: paragraphs
      .map((paragraph, index) =>
        emailParagraph(paragraph.split("\n").map(e).join("<br>"), {
          marginBottom: index === paragraphs.length - 1 ? 0 : 16,
        }),
      )
      .join(""),
    footer: {
      extraHtml: [
        emailPanel(
          caption(why.label, e(why.text)) +
            caption(
              rights.label,
              `${e(rights.before)}${emailLink(footer.privacyUrl, "politique de confidentialité")}. ${e(rights.after)}`,
            ),
        ),
        emailPanel(
          caption(
            objection.label,
            `${e(objection.text)}<br>${emailLink(footer.optOutUrl, e(OPT_OUT_LABEL))}`,
          ),
          "gold",
        ),
      ].join(""),
      links: [],
    },
  });
  const text = [
    message.bodyText,
    "—",
    `${why.label} ${why.text}`,
    // Le lien finit sa ligne : un point collé en ferait partie.
    `${rights.label} ${rights.before}politique de confidentialité : ${footer.privacyUrl}\n${rights.after}`,
    `${objection.label} ${objection.text}\n${OPT_OUT_LABEL} : ${footer.optOutUrl}`,
  ].join("\n\n");
  return { html, text };
}
