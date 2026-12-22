import { buildInformationRequestParts } from "../../../emails/information-request";
import {
  informationAgentAddressOrigin,
  type InformationAgentLegalFooter,
} from "@/lib/information-agent-compliance";
import { INFORMATION_AGENT_QUESTIONS } from "@/lib/information-agent-questions";

/** Demande fictive, rendue par le vrai gabarit, et ses citations par les messageries (tests seulement). */
const { occupancy, surface, composition, visit } = INFORMATION_AGENT_QUESTIONS;
export const SENT = [
  "Bonjour Maître Fictel,",
  "Immojudis est un site privé d’information sur les ventes immobilières aux enchères, destiné aux candidats acquéreurs. Il ne vend aucun bien et n’agit pas au nom d’un tribunal. Nous souhaitons vérifier avec vous quelques points de la fiche que nous publions sur cette vente :",
  "Vente concernée : Maison, 8 rue du Témoin, 99100 Valmont-sur-Exemple\nAudience annoncée : 14 janvier 2027\nMise à prix annoncée : 60 000 €",
  "Ces points manquent à notre fiche ou s’y contredisent. Une réponse, même partielle, suffit. Certaines informations de votre réponse peuvent être reprises automatiquement sur la fiche ; vous pouvez en demander le retrait à tout moment.",
  [occupancy, surface, composition, visit].map(({ question }) => `- ${question}`).join("\n"),
  "Répondre est facultatif. Le plus simple : un retour à cet email. Aucun compte n’est nécessaire.",
  "Merci par avance.",
  "Bien cordialement,\nL’équipe Immojudis",
].join("\n\n");

export const FOOTER: InformationAgentLegalFooter = {
  controllerName: "Exemple Éditions SAS",
  controllerAddress: "1 rue de l’Exemple, 99000 Exempleville",
  contactEmail: "contact@editeur.example",
  saleReference: "Maison — 99100 Valmont-sur-Exemple — Tribunal judiciaire de Valmont",
  addressOrigin: informationAgentAddressOrigin({
    sourceName: "Licitor",
    sourceUrl: "https://annonces.example/a/1.html",
    observedAt: "2026-10-14",
  }).text,
  replyDisplay: "source_lawyer",
  automaticSend: true,
  aiProvider: { id: "exemple", name: "Lecteur Exemple", country: "Irlande ; données en Europe" },
  privacyUrl: "https://immojudis.example/privacy",
  optOutUrl: "https://immojudis.example/api/opposition?e=x&t=0123456789abcdef",
};

export const { text: DELIVERED, html: DELIVERED_HTML } = buildInformationRequestParts({
  subject: "Vérification de l’annonce",
  bodyText: SENT,
  replyTo: "enquete+0000@reponses.example",
  caseReference: "IJ-0001",
  appUrl: "https://immojudis.example",
  contributionUrl: "https://immojudis.example/contribuer/mission#jeton",
  legalFooter: FOOTER,
});

/** Recoupe à 72 colonnes et préfixe de chevrons, comme une messagerie en texte brut. */
export function quoted(text: string, prefix = "> ", width = 72): string {
  return text
    .split("\n")
    .flatMap((line) => {
      const output: string[] = [];
      let current = "";
      for (const word of line.split(" ")) {
        if (current && `${current} ${word}`.length > width) {
          output.push(current);
          current = word;
        } else {
          current = current ? `${current} ${word}` : word;
        }
      }
      return [...output, current];
    })
    .map((line) => `${prefix}${line}`.trimEnd())
    .join("\n");
}

export const GMAIL_HEADER =
  "Le mar. 6 nov. 2026 à 10:31, Immojudis <enquete+0000@reponses.example> a écrit :";
export const OUTLOOK_HEADER = [
  "De : Immojudis <enquete+0000@reponses.example>",
  "Envoyé : mardi 6 novembre 2026 10:31",
  "À : contact@cabinet.example",
  "Objet : Maison à Valmont, audience du 14/01/2027 : vérification de l'annonce",
].join("\n");
