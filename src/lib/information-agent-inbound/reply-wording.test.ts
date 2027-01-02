import { describe, expect, it } from "vitest";
import { mentionsDoNotPublish } from "@/lib/information-agent/auto-publication-text";
import { extractInformationAgentFacts as extractFacts } from "./fact-extraction";
import { SIGNAL_WORD_RE, tokenize } from "./own-message";
import { reviewReceivedReply } from "./reception-review";
import {
  detectInformationAgentContactOptOut,
  detectOptOutWithoutOwnMessage,
  detectPossibleInformationAgentContactOptOut,
  detectReferralToColleague,
  detectRefusalToAnswer,
  detectWrongRecipientSignal,
} from "./reply-intent";
import { detectSaleStatusChange } from "./sale-status-change";

/** Texte lu sans date de réception. */
const extractInformationAgentFacts = (text: string) => extractFacts(text, null);

const review = (bodyText: string) =>
  reviewReceivedReply({
    subject: "Re: vérification",
    bodyText,
    receivedText: bodyText,
    sender: "recipient",
    outsiderUnread: false,
    senderAuthentication: { status: "pass", dkim: "pass", dmarc: "pass" } as never,
  });

const OPPOSITIONS = [
  "Je ne souhaite plus être contacté.",
  "Nous ne souhaitons plus être contactés.",
  "Nous ne voulons plus être contactés.",
  "Nous ne désirons plus être sollicités.",
  "Nous ne voulons plus recevoir vos messages.",
  "Nous ne souhaitons plus être contactés par vos services.",
  "Nous ne souhaitons plus être contactés de votre part.",
  "Nous ne souhaitons plus être contactés, merci.",
  "Nous ne voulons plus recevoir de messages.",
  "Nous ne voulons plus rien recevoir.",
  "Nous ne souhaitons plus être contactés\n\nMe Fictel",
  // Au « je », la règle est plus large.
  "Je ne souhaite plus être contacté par téléphone.",
];
const POSSIBLE_OPPOSITIONS = [
  "Le cabinet ne souhaite plus être contacté.",
  "Le cabinet refuse d'être contacté.",
  "Me Fictel ne veut plus recevoir vos messages.",
  "Merci de me rayer de vos listes.",
  "Laissez-moi tranquille.",
  "Oubliez-moi.",
  "Je refuse l'analyse par IA de ma réponse.",
  "Nous ne souhaitons plus jamais être contactés.",
  "Nous ne souhaitons plus que vous nous contactiez.",
  "Nous ne voulons plus de vos messages.",
  "Plus de mail svp.",
  "Plus aucun message.",
  "Nous ne voulons plus être contactés par les candidats acquéreurs.",
  "Nous ne voulons plus être contactés\npar les candidats acquéreurs.",
  "Nous ne voulons plus être contactés par le débiteur.",
  "Nous ne voulons plus être contactés par vos candidats.",
  "Nous ne souhaitons plus être contactés par téléphone, uniquement par email.",
  "Nous ne souhaitons plus être contactés par vous par téléphone, uniquement par email.",
  "Nous ne voulons plus recevoir de messages des candidats.",
  "Les occupants nous disent : « nous ne souhaitons plus être dérangés ».",
  "Les occupants nous disent : « Nous ne souhaitons plus être dérangés. »",
];
const DATA_RIGHTS = [
  "Je demande l'effacement de mes données.",
  "Je souhaite exercer mon droit d'accès.",
  "D'où tenez-vous mon adresse ?",
  "Quelles données détenez-vous à mon sujet ?",
  "Je demande l'accès à mes données.",
  "Nous demandons la rectification de nos coordonnées.",
  "Nous exerçons notre droit d’accès à nos données.",
  "J'invoque mon droit à la portabilité.",
  "Je souhaite exercer mes droits.",
  "Comment avez-vous eu notre adresse ?",
  "Qui vous a communiqué mes coordonnées ?",
  "Quelles informations avez-vous sur moi ?",
  "Merci de m'indiquer l'origine de mon adresse.",
  "Merci de rectifier mes coordonnées.",
  "Veuillez me communiquer mes données.",
];
const DO_NOT_PUBLISH = [
  "Merci de ne pas le mettre sur votre site.",
  "Ne le mettez pas sur internet.",
  "Ne figure pas sur votre site, merci.",
  "Que cela reste entre nous.",
  "Attendez ma confirmation avant toute publication.",
];
const SALE_CHANGES = [
  "Le tribunal a reporté la vente au 18 mars 2027.",
  "Le juge a renvoyé l'affaire au 18 mars.",
  "Le tribunal a annulé la vente.",
  "La vente n'aura pas lieu.",
  "La vente n'aura finalement pas lieu.",
  "La vente ne se fera pas.",
];
const WRONG_RECIPIENTS = [
  "Je suis l'avocat du débiteur.",
  "Je représente la partie saisie.",
  "Je ne suis plus en charge de ce dossier.",
  "Je n'interviens plus dans ce dossier.",
];

describe("ce qu'une phrase du professionnel déclenche", () => {
  it.each([
    "Non merci.",
    "Bonjour,\nNon, merci.",
    "Inutile d'insister.",
    "Nous ne communiquons aucune information par courriel.",
  ])("refus de répondre : « %s »", (text) => {
    expect(detectRefusalToAnswer(text)).toBe(true);
  });

  it.each([
    "Je n'occupe pas pour cette vente, voyez avec Me Martin.",
    "Merci de vous adresser à Me Martin, avocat poursuivant.",
  ])("renvoi vers un confrère, pas un mauvais destinataire : « %s »", (text) => {
    expect(detectReferralToColleague(text)).toBe(true);
    expect(detectWrongRecipientSignal(text)).toBeNull();
  });

  it.each([
    "Le bien est-il loué ? Non, merci de noter qu'il est libre.",
    "Je n'occupe pas le bien.",
    "Pour visiter, contactez Me Martin.",
    "La surface est de 84 m².\n\nMaître Jean Dupont\nAvocat",
  ])("ni refus, ni renvoi : « %s »", (text) => {
    expect(detectRefusalToAnswer(text)).toBe(false);
    expect(detectReferralToColleague(text)).toBe(false);
  });

  it.each(OPPOSITIONS)("opposition : « %s »", (text) => {
    expect(detectInformationAgentContactOptOut(text)).toBe(true);
    expect(detectOptOutWithoutOwnMessage(text)).toBe(true);
  });

  it.each([
    ...POSSIBLE_OPPOSITIONS,
    ...DATA_RIGHTS,
    "Le débiteur ne souhaite plus être contacté par les visiteurs.",
  ])("opposition possible, jamais enregistrée, réponse non lue : « %s »", (text) => {
    expect(detectInformationAgentContactOptOut(text)).toBe(false);
    expect(detectPossibleInformationAgentContactOptOut(text)).toBe(true);
    expect(review(text).unreadReason).toBe("possible_opposition");
  });

  it.each(DO_NOT_PUBLISH)("lue, jamais publiée sans relecture : « %s »", (text) => {
    expect(mentionsDoNotPublish(text)).toBe(true);
    expect(review(text)).toEqual({ unreadReason: null, readingReason: "publication_wording" });
  });

  it.each(SALE_CHANGES)("vente changée : « %s »", (text) => {
    expect(review(text)).toEqual({ unreadReason: null, readingReason: "sale_status_change" });
  });

  it.each(WRONG_RECIPIENTS)("mauvais destinataire possible, sans arrêt : « %s »", (text) => {
    expect(detectWrongRecipientSignal(text)).toBe("possible");
    expect(review(text).unreadReason).toBe("possible_wrong_recipient");
  });

  it.each([
    "Nous ne souhaitons plus vendre ce lot.",
    "Nous ne souhaitons plus recevoir de visites sur place.",
    "Nous ne souhaitons plus recevoir de chèques de consignation, uniquement des virements.",
    "Il n'y a plus de contact électrique dans la maison.",
    "Le créancier s'oppose à toute visite.",
    "Le débiteur s'oppose aux visites.",
    "Le tribunal n'a pas reporté la vente.",
    "La visite n'aura pas lieu le samedi.",
    "Je suis l'avocat du créancier poursuivant.",
    "L'annonce de votre site indique 84 m².",
    "Je suis en charge de ce dossier.",
    "Le lot bénéficie d'un droit d'accès à la cour.",
    "Le voisin exerce son droit d'accès par le passage commun.",
    "Nous exerçons notre droit d'accès à la cour par une servitude.",
    "Servitude : droit d'accès et de passage sur la parcelle voisine.",
    "L'accès à mon adresse se fait par la cour.",
    "L'accès à notre étude est au premier étage.",
    "La copie du cahier est à notre adresse.",
    "Les informations que vous avez sur le bien sont exactes.",
    "Le créancier entend exercer ses droits.",
    "Conformément à la loi, vous disposez d'un droit d'accès et de rectification.",
  ])("sans effet : « %s »", (text) => {
    expect(review(text)).toEqual({ unreadReason: null, readingReason: null });
  });
});

describe("nombre de pièces", () => {
  const rooms = (text: string) =>
    extractInformationAgentFacts(text)
      .filter((fact) => fact.factKey === "rooms_count")
      .map((fact) => fact.proposedValue.value);

  it.each([
    "2 lots de 3 pièces",
    "Le bien compte 2 lots de 3 pièces.",
    "5 pièces, réunies en 3",
    "Deux appartements de 3 pièces chacun.",
    "3 pièces au rez-de-chaussée, 2 pièces à l'étage",
  ])("rien : « %s »", (text) => {
    expect(rooms(text)).toEqual([]);
  });

  it.each([
    ["La maison compte 5 pièces.", 5],
    ["Lots de copropriété 12 et 13 : appartement de 3 pièces.", 3],
    ["L'appartement a 4 pièces dont 2 chambres.", 4],
  ])("lu : « %s »", (text, expected) => {
    expect(rooms(text)).toEqual([expected]);
  });
});

/**
 * Le retrait de notre message ne retire jamais un bout de phrase qui porte un signal (`SIGNAL_WORD_RE`). Toute phrase
 * que les détecteurs reconnaissent doit donc en porter un.
 */
describe("concordance entre les mots protégés et les détecteurs", () => {
  it.each([
    ...OPPOSITIONS,
    ...POSSIBLE_OPPOSITIONS,
    ...DATA_RIGHTS,
    ...DO_NOT_PUBLISH,
    ...SALE_CHANGES,
    ...WRONG_RECIPIENTS,
    "STOP",
    "Merci de me retirer de vos listes.",
    "Désinscrivez-moi.",
    "Je me désabonne.",
    "Unsubscribe",
    "Please remove me from your list.",
    "Cessez vos envois.",
    "C'est du spam.",
    "C'est du harcèlement.",
    "Votre message est importun.",
    "C'est du démarchage.",
    "Vos méthodes sont abusives.",
    "Je vous mets en demeure.",
    "Je saisis la CNIL.",
    "J'invoque le RGPD.",
    "Je porte plainte.",
    "Je m'oppose au traitement de mes données.",
    "C'est confidentiel.",
    "Restez discret.",
    "C'est un secret.",
    "Sous embargo.",
    "Erreur de destinataire.",
    "Mauvaise adresse.",
    "Voyez mon confrère.",
    "Un autre cabinet suit cette vente.",
    "L'audience est renvoyée.",
    "Vente ajournée.",
    "La vente est différée.",
    "La vente est abandonnée.",
    "La vente est déprogrammée.",
    "La procédure est éteinte.",
    "Le dossier est clos.",
    "Le dossier est classé.",
    "Le débiteur a payé.",
    "Le débiteur a réglé.",
    "Vente amiable.",
    "Bien déjà adjugé : il a été adjugé hier.",
    "Un sursis est accordé.",
    "Audience remise au 3 avril.",
    "Audience avancée au 3 avril.",
    "Renvoi sine die.",
    "Il y a eu surenchère.",
    "On a trouvé un acquéreur.",
    "La vente a déjà eu lieu.",
  ])("« %s »", (text) => {
    expect(
      detectInformationAgentContactOptOut(text) ||
        detectPossibleInformationAgentContactOptOut(text) ||
        mentionsDoNotPublish(text) ||
        detectSaleStatusChange(text) ||
        detectWrongRecipientSignal(text) !== null,
    ).toBe(true);
    expect(tokenize(text).some(({ word }) => SIGNAL_WORD_RE.test(word))).toBe(true);
  });
});
