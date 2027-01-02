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
  // Origine : source, biais, « procuré ».
  "Comment vous êtes-vous procuré mon adresse ?",
  "Par quel biais avez-vous eu mes coordonnées ?",
  "Quelle est la source de votre fichier ?",
  "Auprès de qui avez-vous obtenu notre adresse ?",
  "Je voudrais connaître la provenance de ces coordonnées.",
  // Accès.
  "Je veux savoir ce que vous avez sur moi.",
  "Dites-moi ce que vous conservez à notre sujet.",
  "Envoyez-moi les renseignements que vous gardez sur mon cabinet.",
  // Articles 15 à 21.
  "En application de l'article 17, supprimez toute information me concernant.",
  "Sur le fondement de l'article 15, merci de me répondre sous un mois.",
  "J'invoque les articles 16 et 18.",
  // Limitation.
  "Je demande la limitation du traitement.",
  "Merci de suspendre le traitement en cours.",
  "Nous voulons que ce traitement soit limité.",
  // Passif.
  "Je souhaite que mon adresse soit effacée.",
  "Nos coordonnées doivent être supprimées.",
  "Mon adresse a été obtenue sans m'en informer.",
  // « Procéder à ».
  "Veuillez procéder à l'effacement des informations relatives à mon cabinet.",
  "Merci de procéder à la suppression de toutes les données enregistrées.",
  "Procédez à la rectification de notre adresse.",
];
/** Mêmes droits, dits autrement : par famille, avec des formulations écrites après les motifs. */
const DATA_RIGHTS_REWORDED = [
  "En vertu de l'article 15 du règlement (UE) 2016/679, je vous prie de me répondre sous un mois.",
  "Je me prévaux de l'article 17 du règlement européen.",
  "Je veux que mes données soient détruites.",
  "Merci de limiter l'utilisation de mes données.",
  "Vu l'article 18 du RGPD, merci de tout suspendre.",
  "Au titre de l'art. 21 du règlement 2016/679, je vous adresse la présente demande.",
  "Je me fonde sur l'article 15 pour obtenir une copie de ce que vous détenez.",
  "Où avez-vous déniché notre adresse ?",
  "Merci de préciser la provenance de vos données.",
  "Nos coordonnées devraient être retirées de votre base.",
  "Mes données ont été récupérées à mon insu.",
  "Nous vous demandons de procéder à la destruction de nos données.",
  "Merci de bien vouloir procéder à l'effacement des éléments qui nous concernent.",
  "Restreignez l'exploitation de nos coordonnées.",
  "Je demande que l'usage de mes données soit suspendu.",
  "Qu'avez-vous comme informations sur notre cabinet ?",
  "Transmettez-moi tout ce que vous possédez concernant mon étude.",
  "En application de la loi Informatique et Libertés, merci de suspendre ce traitement.",
  "Je prends acte de votre message et souhaite que mes données soient effacées.",
  "Je m'appuie sur l'article 20 pour récupérer ce que vous gardez.",
  "Par la présente, j'exerce les droits prévus aux articles 15 à 21.",
  "Comment se fait-il que vous ayez mon mail ?",
  "Dites-nous l'origine de votre liste.",
  "Notre adresse ne doit plus être conservée.",
  "Mon nom a été recueilli sans information préalable.",
  "Il convient de procéder à la rectification de mon nom.",
  "Je vous saurais gré de procéder à la destruction des renseignements nous concernant.",
  "Gelez votre traitement le temps de me répondre.",
  "Nous exigeons que l'exploitation de notre adresse soit restreinte.",
  "Que savez-vous de moi ?",
  "Je voudrais une copie des informations relatives à ma société.",
  "J'entends me prévaloir de l'article 16 et vous prie de faire le nécessaire.",
  "Par quel canal avez-vous récupéré mon numéro ?",
  "J'aimerais consulter les données que vous détenez à notre sujet.",
  // Mes données et un mot de fin, ou nos fichiers, dans n'importe quel ordre.
  "Mes coordonnées n'ont pas à figurer dans votre base.",
  "Merci de mettre fin à l'exploitation de mes données.",
  "Sortez mon adresse de vos listes.",
  "Nos coordonnées sont à sortir de votre système.",
  "Faites procéder à la suppression de ma fiche de contact.",
  "Ma fiche n'a rien à faire dans votre outil.",
  "Je vous invite à ne plus vous servir de mon adresse.",
  "Pourquoi mon nom apparaît-il dans votre liste ?",
  "Je n'ai jamais accepté que vos services enregistrent mon numéro.",
  "Le cabinet vous prie de mettre un terme à l'utilisation de notre courriel.",
  "Mon email doit disparaître de vos fichiers.",
  "Il n'est pas acceptable que notre adresse soit conservée.",
  "La destruction immédiate de notre fiche est attendue.",
  "De quel droit détenez-vous mon numéro ?",
  "Confirmez-moi que mes données ne sont plus dans votre registre.",
  "Notre adresse n'a pas vocation à rester dans votre registre.",
  "Mes coordonnées sont dans votre fichier, merci de les effacer.",
  "Je désapprouve l'utilisation de mon nom sans m'avoir consulté.",
  "Veuillez faire cesser toute exploitation de nos données.",
  "Pourquoi conservez-vous mon courriel ?",
  "Ma fiche est à détruire.",
  "Notre numéro apparaît sur votre service alors que nous n'avons rien demandé.",
  "Nous entendons que notre fiche soit retirée sans délai.",
  "Votre outil utilise mon email sans autorisation.",
];
/** Réponses ordinaires qui emploient les mots de ces droits pour parler de la vente. */
const SALE_WORDING = [
  "Conformément aux articles 15 et 16 du cahier des conditions de vente, la visite est libre.",
  "En application de l'article 19 alinéa 2 de la loi du 10 juillet 1965, le syndic est informé.",
  "Le bail relève de l'article 15, alinéa 1, de la loi de 1989.",
  "Conformément à l'article 20, le notaire notifie la vente au syndic.",
  "La source de ces données est le procès-verbal descriptif.",
  "L'origine de ces données est le diagnostic de 2024.",
  "Notre contact à la mairie a obtenu le certificat d'urbanisme.",
  "Notre adresse a été corrigée au cahier des conditions de vente.",
  "Le commissaire de justice doit procéder à la rectification des données du procès-verbal descriptif.",
  "Le traitement de la charpente doit être limité à la partie nord.",
  "Pour toute information concernant notre étude, voir notre site.",
  "Les renseignements sur mon étude figurent au cahier des conditions de vente.",
  "En vertu de l'article 18 du règlement de copropriété, les frais sont dus par l'acquéreur.",
  "L'article 16 prévoit une consignation de 10 % du prix.",
  "La provenance de ces informations est la mairie.",
  "La source de votre erreur est l'ancien diagnostic.",
  "Notre numéro a été changé en septembre.",
  "Nos données ont été mises à jour sur l'annonce.",
  "Nous allons procéder à la correction de la surface.",
  "Le traitement contre les termites a été limité au rez-de-chaussée.",
  "Merci de limiter le traitement de la façade aux parties communes.",
  "Vous trouverez des informations sur notre cabinet en ligne.",
  "Pour tout renseignement, vous pouvez compter sur nous.",
  "Au titre de l'article 17, l'adjudicataire paie les frais.",
  "Nous rappelons que l'article 15 du code impose une consignation.",
  "L'origine des fissures est inconnue.",
  "La source de ces chiffres est notre géomètre.",
  "Notre mail a été transmis au greffe.",
  "Notre adresse est celle du cahier.",
  "Nous devons procéder à la rectification de l'annonce.",
  "L'étude va procéder à la limitation des visites.",
  "Notre étude suspend le traitement des offres jusqu'au 3 mars.",
  "L'utilisation de la cour est limitée aux copropriétaires.",
  "Les éléments sur notre société sont au registre du commerce.",
  "Voici nos informations concernant la structure du bâtiment.",
  "En vertu de l'article 20 du cahier, nous devons attendre dix jours.",
  "La provenance des matériaux n'est pas connue.",
  "Nos coordonnées ont été ajoutées en bas de page.",
  "Le greffier doit procéder à la correction des données cadastrales.",
  "Le traitement de la toiture doit être suspendu jusqu'au printemps.",
  "Nos honoraires et renseignements sur notre société sont en ligne.",
  // Mes données citées à côté d'un mot de fin ou d'usage, ou avec une autorisation.
  "Vous pouvez utiliser mon adresse pour les visites.",
  "Mes coordonnées figurent au cahier des conditions de vente.",
  "Vous pouvez conserver mon numéro.",
  "Nos coordonnées figurent sur votre site, appelez-nous.",
  "Envoyez votre demande à mon adresse.",
  "Le dossier est à retirer à l'étude, mon numéro figure ci-dessous.",
  "Le lot 2 a été retiré de la vente, mes coordonnées restent valables pour le lot 1.",
  "Mon adresse n'a pas changé, vous pouvez y envoyer le courrier.",
  "Notre site est en maintenance, utilisez mon adresse directe.",
  "N'hésitez pas à conserver mes coordonnées pour la prochaine vente.",
  "Votre service peut m'appeler, mon numéro est en signature.",
  "Vous n'avez pas utilisé la bonne adresse, notre adresse est au 12 rue des Tilleuls.",
  "Mon nom est mal orthographié sur votre site.",
  "Les clés sont à retirer contre reçu, à notre adresse.",
  "Le greffe a supprimé l'audience du 4, notre numéro de rôle reste le même.",
  "Je vous confirme que mon email est le bon.",
  "L'exploitation agricole est louée, mes coordonnées suivent pour la visite.",
  "Le bien n'est pas occupé, mon numéro pour la visite est le 01 00 00 00 00.",
  "Pour éviter toute erreur, utilisez notre adresse email habituelle.",
  "La cloison a été supprimée en 2019, selon nos données.",
  "Votre liste de questions est bien arrivée à notre adresse.",
  "Nos données ne mentionnent pas la surface du garage.",
  "Je ne détiens pas le diagnostic, notre adresse reste ouverte pour consultation.",
  "Merci d'indiquer notre numéro de dossier sur votre site.",
  "Le locataire a cessé de payer, appelez mon numéro pour le détail.",
  "Notre étude a retiré sa demande de report, mon adresse reste celle de l'étude.",
  "Vous pouvez supprimer l'ancien numéro et garder mon numéro direct.",
  "Mon adresse email n'accepte pas les fichiers lourds.",
  "Selon nos données le bien n'a pas de cave.",
  "Le chauffage a été arrêté et notre numéro d'astreinte est affiché sur la porte.",
  "Les visites cessent le 12, contactez mon email après cette date.",
  "Notre adresse n'est plus rue Basse mais place du Marché.",
  "Pour retirer le dossier, présentez-vous à notre adresse.",
  "Je n'ai plus accès à mon email depuis hier.",
  "Nos coordonnées sont sur la plaquette, sans changement.",
  "Le numéro de lot est le 14, mon nom est en bas de page.",
  "Vous n'aurez besoin que de mon nom pour entrer.",
  "Le vendeur conserve la cave et mes coordonnées sont inchangées.",
  "La mairie ne détient pas le permis, d'après nos données.",
  "Les meubles seront retirés avant la vente par notre contact.",
  "Je laisse mes coordonnées au gardien pour la visite.",
  "Le portail ne fonctionne plus, appelez mon numéro à l'arrivée.",
  "Notre nom figure sur la boîte aux lettres.",
  "Le bien est vide, merci d'utiliser mon adresse email pour la suite.",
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
    ...DATA_RIGHTS_REWORDED,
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
    "En application de l'article 15 du cahier des conditions de vente, la visite est libre.",
    "Je demande un droit d'accès pour l'huissier.",
    "La source de chauffage est au gaz.",
    "L'adresse du bien a été corrigée au cahier.",
    "Comment visiter ? Voyez avec le commissaire de justice.",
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
it.each(SALE_WORDING)("parle de la vente, pas de ses données : « %s »", (text) => {
  expect(detectInformationAgentContactOptOut(text)).toBe(false);
  expect(detectPossibleInformationAgentContactOptOut(text)).toBe(false);
});

it("une phrase recoupée par la messagerie reste une seule phrase", () => {
  expect(
    detectPossibleInformationAgentContactOptOut(
      "En vertu de l'article\n15 du règlement européen, je vous prie\nde me répondre.",
    ),
  ).toBe(true);
  expect(
    detectPossibleInformationAgentContactOptOut(
      "Conformément à l'article 15, nous rappelons que\nle cahier fixe la visite.",
    ),
  ).toBe(false);
});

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
