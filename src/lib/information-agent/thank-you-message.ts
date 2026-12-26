import { formatInformationAgentOriginDate } from "@/lib/information-agent-compliance";
import { withoutProfessionSuffix } from "@/lib/information-agent/recipient-name";

/**
 * Texte du remerciement automatique : modèle fixe, sans question ni offre, qui ne reprend rien de la réponse reçue.
 * Module pur, lu par l'envoi et par la lecture des réponses (`own-message.ts`), qui doit reconnaître ce texte cité :
 * les deux le construisent donc à partir des mêmes données du dossier.
 */
export type ThankYouMessage = {
  subject: string;
  bodyText: string;
  /** Date de la demande (JJ/MM/AAAA), citée par le pied. */
  requestSentOn: string;
};

type ThankYouSource = {
  requestSubject: string | null | undefined;
  requestSentAt: string | null | undefined;
  recipientName: string | null | undefined;
  /** `sale_snapshot` de la mission : titre et ville tels que la demande les a donnés. */
  saleSnapshot: unknown;
};

const text = (value: unknown): string =>
  typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";

/** Un seul avocat, nommé avec sa civilité (« Maître Jeanne Exemple », « Me Exemple ») : uniquement des noms propres. */
const LAWYER_NAME_RE =
  /^(?:[Mm]a[iî]tre|MA[IÎ]TRE|[Mm]e|ME)\.?\s+(\p{Lu}[\p{L}'’.-]*(?:\s+\p{Lu}[\p{L}'’.-]*){0,3})$/u;
/** Mot de structure ou de liaison : ce qui suit la civilité n'est pas (ou pas seulement) un nom. */
const NOT_A_NAME_RE =
  /(?:^|\s)(?:et|ou|de|du|des|la|le|les|pour|charg[ée]e?s?|scp|selarl|selasu?|selurl|sarl|sas|aarpi|cabinet|[ée]tude|soci[ée]t[ée]|associ[ée]e?s?|avocate?s?|barreau|ma[iî]tre|me)(?=\s|$)/iu;

function salutation(recipientName: string | null | undefined): string {
  const name = LAWYER_NAME_RE.exec(withoutProfessionSuffix(recipientName ?? "") ?? "")?.[1];
  return name && !NOT_A_NAME_RE.test(name) ? `Bonjour Maître ${name},` : "Bonjour,";
}

/** `null` : une donnée du dossier manque, aucun remerciement n'est possible. */
export function buildThankYouMessage(source: ThankYouSource): ThankYouMessage | null {
  const snapshot = (source.saleSnapshot ?? {}) as { title?: unknown; city?: unknown };
  const [title, city, requestSubject] = [snapshot.title, snapshot.city, source.requestSubject].map(
    text,
  );
  const requestSentOn = formatInformationAgentOriginDate(source.requestSentAt);
  if (!title || !city || !requestSubject || !requestSentOn) return null;
  const sale = title.toLowerCase().includes(city.toLowerCase()) ? title : `${title}, ${city}`;
  return {
    subject: `Re: ${requestSubject}`,
    bodyText: [
      salutation(source.recipientName),
      `Nous avons bien reçu votre réponse au sujet de cette vente : ${sale}.`,
      "Merci d’avoir pris le temps de nous répondre. Vos précisions nous aident à tenir la fiche à jour ; certaines peuvent y être affichées, ou y figurer déjà.",
      "Pour faire corriger ou retirer une information, répondez simplement à ce message. Sinon, aucune réponse n’est attendue.",
      "Bien cordialement,\nL’équipe Immojudis",
    ].join("\n\n"),
    requestSentOn,
  };
}
