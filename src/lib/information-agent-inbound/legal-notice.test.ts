import { describe, expect, it } from "vitest";
import { mentionsDoNotPublish } from "@/lib/information-agent/auto-publication-text";
import { withoutLegalNotice } from "./legal-notice";
import { reviewReceivedReply } from "./reception-review";
import {
  detectInformationAgentContactOptOut,
  detectPossibleInformationAgentContactOptOut,
  detectWrongRecipientSignal,
} from "./reply-intent";

const ANSWER = "Bonjour,\n\nLa surface habitable est de 84 m².\n\nCordialement,\nMaître Fictel";

const review = (bodyText: string) =>
  reviewReceivedReply({
    subject: "Re: vérification",
    bodyText,
    receivedText: bodyText,
    sender: "recipient",
    outsiderUnread: false,
    senderAuthentication: { status: "pass", dkim: "pass", dmarc: "pass" } as never,
  });

describe("mention légale en pied de message", () => {
  it.each([
    "Ce message et toutes les pièces jointes sont confidentiels et établis à l'intention exclusive de leurs destinataires. Toute utilisation ou diffusion non autorisée est interdite. Si vous avez reçu ce message par erreur, merci de le détruire et d'en avertir l'expéditeur.",
    "Ce courriel est confidentiel.",
    "Ce message est couvert par le secret professionnel.",
    "Conformément au RGPD, vous disposez d'un droit d'accès, de rectification, d'opposition et du droit à l'effacement de vos données. Vous pouvez introduire une réclamation auprès de la CNIL.",
    "Vos données personnelles sont traitées par le cabinet pour la gestion des dossiers.",
    "Notre cabinet traite vos données personnelles pour la gestion des dossiers. Vous pouvez exercer vos droits auprès de contact@cabinet.test.",
    "Ce message et ses pièces jointes sont confidentiels et établis à l'intention\nexclusive de leurs destinataires. Toute publication, utilisation ou diffusion,\nmême partielle, non autorisée est interdite.",
    "This e-mail is confidential and intended solely for the addressee. If you have received this message in error, please delete it.",
  ])("ne vaut pas opposition, mais rien n'est publié sans relecture : %s", (notice) => {
    const reply = `${ANSWER}\n\n${notice}`;
    expect(detectInformationAgentContactOptOut(reply)).toBe(false);
    expect(detectPossibleInformationAgentContactOptOut(reply)).toBe(false);
    expect(review(reply)).toEqual({ unreadReason: null, readingReason: "publication_wording" });
  });

  it.each([
    "Si vous avez reçu ce message par erreur, merci de nous en avertir.",
    "Conformément au RGPD, vous disposez d'un droit d'accès et d'opposition.",
    "Vous disposez d'un droit d'accès à vos données, de rectification et d'effacement.",
  ])("sans effet d'opposition : %s", (notice) => {
    expect(review(`${ANSWER}\n\n${notice}`).unreadReason).toBeNull();
  });

  it.each([
    ["Si vous avez reçu mes coordonnées par erreur, merci de ne plus me contacter.", "opposition"],
    ["Ce message vous est destiné : merci de ne plus me contacter à cette adresse.", "opposition"],
    ["Merci de supprimer les données personnelles du cabinet.", "possible"],
    [
      "Notre cabinet traite vos données personnelles, merci de supprimer les nôtres : données personnelles du cabinet.",
      "possible",
    ],
    [
      "Le cabinet s'oppose à ce que les données personnelles le concernant soient conservées.",
      "possible",
    ],
    ["Toute publication de ce courriel sans mon accord est interdite.", "possible"],
    ["Ce message est confidentiel, merci de ne pas le diffuser.", "possible"],
    ["Si vous n'êtes pas le destinataire de ce message, merci de ne pas le diffuser.", "possible"],
    ["Cessez tout traitement : les données personnelles du cabinet sont protégées.", "possible"],
    ["Opposition à ce que les données personnelles du cabinet soient conservées.", "possible"],
  ])("une demande dans une phrase de pied reste une demande : %s", (request, kind) => {
    const reply = `${ANSWER}\n\n${request}`;
    expect(detectInformationAgentContactOptOut(reply)).toBe(kind === "opposition");
    expect(review(reply).unreadReason).toBe("possible_opposition");
  });

  it("« mauvais destinataire » sous la signature compte", () => {
    const reply = `${ANSWER}\n\nCe message a été envoyé au mauvais destinataire.`;
    expect(detectWrongRecipientSignal(reply)).toBe("strong");
    expect(review(reply).unreadReason).toBe("wrong_recipient");
    // La même expression dans une hypothèse n'arrête pas le pilote.
    expect(
      detectWrongRecipientSignal(`${ANSWER}\n\nEn cas d'erreur de destinataire, prévenez-nous.`),
    ).toBe("possible");
  });

  it.each([
    "Je vous prie de bien vouloir trouver ci-après nos éléments.",
    "Veuillez recevoir nos éléments de réponse.",
  ])("« %s » n'est pas une formule de politesse", (opening) => {
    const reply = `${opening}\nSurface : 84 m².\n\nCe message est confidentiel.`;
    expect(withoutLegalNotice(reply)).toBe(reply);
  });

  it.each([
    "Merci de ne pas publier ces éléments.",
    "Ce message est confidentiel, merci de ne rien publier sur votre site.",
    "Je m'oppose à toute diffusion.",
    "Nous n'autorisons pas la reprise de ce message, confidentiel, sur votre fiche.",
    "NB : ces chiffres sont confidentiels.",
    "Information strictement confidentielle.",
    "Toute publication de ces informations est interdite.",
    "Toute diffusion sans mon accord est interdite.",
    "Ce document est confidentiel et ne doit pas être diffusé.",
    "Ce message est confidentiel\nmerci de ne pas publier",
    "[Dans notre message]\nCe message est confidentiel.",
  ])("un refus explicite compte aussi après la signature : %s", (refusal) => {
    const reply = `${ANSWER}\n\n${refusal}`;
    expect(mentionsDoNotPublish(reply)).toBe(true);
    const { unreadReason, readingReason } = review(reply);
    expect(unreadReason ?? readingReason).not.toBeNull();
  });

  it("une opposition écrite sous la signature compte toujours", () => {
    for (const stop of [
      "Merci de ne plus me contacter.",
      "Au titre du RGPD, j'exerce mon droit d'opposition.",
      "J'invoque mon droit à l'effacement.",
      "STOP",
    ]) {
      expect(detectInformationAgentContactOptOut(`${ANSWER}\n\n${stop}`), stop).toBe(true);
    }
  });

  it("avant la formule de politesse, rien n'est retiré", () => {
    const reply = "Ce message est confidentiel.\nLa surface est de 84 m².\n\nCordialement";
    expect(withoutLegalNotice(reply)).toBe(reply);
  });
});
