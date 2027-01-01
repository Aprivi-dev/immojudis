import { describe, expect, it } from "vitest";
import { INFORMATION_AGENT_AI_PROVIDER } from "../src/lib/information-agent-ai-provider";
import {
  informationAgentAddressOrigin,
  type InformationAgentLegalFooter,
} from "../src/lib/information-agent-compliance";
import {
  DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE,
  renderInformationAgentEmailContent,
  type InformationAgentEmailVariable,
} from "../src/lib/information-agent-email-template";
import {
  COURT_REGISTRY_EMAIL_TEMPLATE,
  COURT_REGISTRY_QUESTION,
} from "../src/lib/information-agent/court-registry-template";
import {
  INFORMATION_REQUEST_PREHEADER,
  renderInformationRequestEmail,
} from "./information-request";

const bodyText = [
  "Bonjour Maître Jean Dupont,",
  "",
  "Je vous contacte pour Immojudis, site privé d’information sur les ventes immobilières judiciaires. Nous vérifions la fiche de cette vente :",
  "",
  "Référence de l’annonce : Maison — 33000 Bordeaux",
  "Audience annoncée : 12 septembre 2026",
  "",
  "Pourriez-vous nous confirmer les points suivants ou nous transmettre les pièces disponibles ?",
  "- Le cahier des conditions de vente est-il disponible ?",
  "- Disposez-vous de photographies récentes ?",
].join("\n");

const legalFooter: InformationAgentLegalFooter = {
  controllerName: "Immojudis SAS",
  controllerAddress: "1 rue de la Paix, 33000 Bordeaux",
  contactEmail: "dpo@immojudis.test",
  saleReference: "Maison — 33000 Bordeaux",
  addressOrigin:
    "Votre adresse professionnelle figure dans l’annonce publique de cette vente sur Licitor (https://www.licitor.com/annonce/10/99/72/109972.html), consultée le 14/10/2026.",
  addressOriginUrl: "https://www.licitor.com/annonce/10/99/72/109972.html",
  aiProvider: { id: "anthropic", name: "Anthropic", country: "États-Unis" },
  privacyUrl: "https://immojudis.com/privacy",
  optOutUrl: "https://immojudis.com/api/information-agent/opt-out?e=YUBiLmZy&t=" + "a".repeat(64),
};

describe("renderInformationRequestEmail", () => {
  it("rend un message professionnel avec suivi, réponse directe et transparence", async () => {
    const message = await renderInformationRequestEmail({
      subject: "Maison à Bordeaux — précisions sur la vente",
      bodyText,
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
      appUrl: "https://immojudis.com",
      contributionUrl: "https://immojudis.com/contribuer/mission#secret-token",
    });

    expect(message.html).toContain('alt="Immojudis"');
    // Le nom de marque s'écrit « Immojudis », jamais en capitales.
    expect(message.html).not.toContain("IMMOJUDIS");
    expect(message.html).toContain("IJ-8F31A290");
    expect(message.html).toContain("mailto:enquete+1234@reponses.immojudis.com");
    expect(message.html).toContain("Immojudis n’agit pas au nom d’un tribunal");
    expect(message.html).toContain(
      "Inutile de nous transmettre des pièces : nous indiquer où les consulter suffit.",
    );
    expect(message.html).toContain("https://immojudis.com/contribuer/mission#secret-token");
    expect(message.text).toContain("- Le cahier des conditions de vente est-il disponible ?");
    expect(message.text).not.toContain("01Pouvez");
    expect(
      message.text.match(/https:\/\/immojudis\.com\/contribuer\/mission#secret-token/g),
    ).toHaveLength(1);
    expect(message.text).toContain("Une IA aide à lire et classer les réponses");
    expect(message.html).not.toContain("DEMANDE DOCUMENTAIRE SÉCURISÉE");
    expect(message.html).not.toContain("?subject=Re");
  });

  it("reste purement informatif : aucune invitation à créer un compte, aucune prospection", async () => {
    const message = await renderInformationRequestEmail({
      subject: "Maison à Bordeaux — précisions sur la vente",
      bodyText,
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
      appUrl: "https://staging.immojudis.com",
      legalFooter,
    });

    for (const output of [message.html, message.text]) {
      expect(output).not.toContain("Créer un compte professionnel");
      expect(output).not.toContain("Vous publiez d’autres ventes");
      expect(output).not.toContain("service professionnel");
      expect(output).not.toContain("mode=professional");
      expect(output).not.toContain("Vous avez d’autres ventes à partager");
      expect(output).toContain("Ce message ne contient aucune offre commerciale.");
      expect(output).toContain("intérêt légitime à publier des informations exactes");
      expect(output).not.toContain("Service indépendant d’aide à l’analyse");
    }
    // Aucun lien vers le site hors opposition, politique et dépôt : ni logo cliquable, ni domaine au pied.
    expect(message.html).not.toContain('href="https://staging.immojudis.com"');
    expect(message.html).not.toContain('href="https://immojudis.com"');
    expect(message.html).not.toMatch(/>immojudis\.com</);
    expect(message.html).not.toContain("utm_");
  });

  it("s'ouvre comme un courrier : formule d'appel, présentation, origine de l'adresse, puis la vente", async () => {
    const message = await renderInformationRequestEmail({
      subject: "Maison à Bordeaux",
      bodyText,
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
      legalFooter,
    });
    const origin = message.text.indexOf(
      "figure dans l’annonce publique de cette vente sur Licitor",
    );
    expect(origin).toBeGreaterThan(-1);
    // Pas de bandeau de dossier : le texte brut commence par « Bonjour », la référence est au pied.
    expect(message.text.startsWith("Bonjour Maître Jean Dupont,")).toBe(true);
    expect(origin).toBeGreaterThan(message.text.indexOf("Je vous contacte pour Immojudis"));
    expect(origin).toBeLessThan(message.text.indexOf("Référence de l’annonce : Maison"));
    expect(message.text).toContain(
      "(https://www.licitor.com/annonce/10/99/72/109972.html), consultée le 14/10/2026",
    );
    expect(message.html).not.toContain("Quelques points à vérifier sur une vente");
    expect(message.html).not.toContain("Vérification d’une annonce");
    expect(message.html).not.toContain("Pourquoi vous ?");
    expect(message.html).not.toContain("<h1");
    expect(message.text.indexOf("Référence de suivi")).toBeGreaterThan(
      message.text.indexOf("Disposez-vous de photographies récentes ?"),
    );
  });

  it("supprime l'ancienne invitation même si elle figure encore dans un brouillon", async () => {
    const message = await renderInformationRequestEmail({
      subject: "Maison à Bordeaux",
      bodyText: `${bodyText}\n\nPOUR LES PROFESSIONNELS\nVous avez d’autres ventes à partager ?\nVous publiez d’autres ventes ? Un compte professionnel Immojudis vous permet de nous les transmettre directement.\nCréer un compte professionnel : https://immojudis.com/login?mode=professional\n\nBien cordialement,\nL’équipe Immojudis`,
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
    });

    expect(message.text).not.toContain("Créer un compte professionnel");
    expect(message.text).not.toContain("Vous publiez d’autres ventes");
    expect(message.text).not.toContain("POUR LES PROFESSIONNELS");
    expect(message.text).toContain("Bien cordialement");
  });

  it("nomme dans le pied le prestataire d'IA qui lit les réponses", async () => {
    const message = await renderInformationRequestEmail({
      subject: "Maison à Bordeaux : précisions sur la vente",
      bodyText,
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
      appUrl: "https://immojudis.com",
      legalFooter: {
        ...legalFooter,
        aiProvider: INFORMATION_AGENT_AI_PROVIDER,
      },
    });

    for (const output of [message.html, message.text]) {
      expect(output).toContain(
        "Anthropic (Anthropic Ireland, Limited, Irlande ; données stockées aux États-Unis), outil d’IA qui aide à lire et classer les réponses.",
      );
    }
  });

  it("ajoute le pied RGPD de l'article 14 avec opposition en un clic", async () => {
    const message = await renderInformationRequestEmail({
      subject: "Maison à Bordeaux — précisions sur la vente",
      bodyText,
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
      appUrl: "https://immojudis.com",
      legalFooter,
    });

    for (const output of [message.html, message.text]) {
      expect(output).toContain("Immojudis SAS");
      expect(output).toContain("1 rue de la Paix, 33000 Bordeaux");
      expect(output).toContain("figure dans l’annonce publique de cette vente sur Licitor");
      expect(output).toContain("https://immojudis.com/privacy");
      expect(output).toContain("https://immojudis.com/api/information-agent/opt-out?e=YUBiLmZy&");
      // Pied complet : finalité, données, destinataires dont l'IA, durées, droits, CNIL.
      expect(output).toContain("Pourquoi ce message");
      expect(output).toContain("la vente Maison — 33000 Bordeaux");
      expect(output).toContain("votre nom, votre fonction, votre adresse professionnelle");
      expect(output).toContain("Anthropic (États-Unis)");
      expect(output).toContain("12 mois si vous ne répondez pas");
      expect(output).toContain("24 mois après le dernier échange");
      expect(output).toContain("accès, rectification, effacement et limitation");
      expect(output).toContain("Vous pouvez vous opposer à tout moment, sans motif");
      expect(output).toContain("https://www.cnil.fr/fr/plaintes");
      expect(output).not.toContain("retrouvée automatiquement");
    }
    // Le lien d'opposition ne promet plus « un clic » : la page affiche d'abord une confirmation.
    expect(message.html).toContain(">Ne plus être contacté<");
    expect(message.html).not.toContain("(un clic)");
    expect(message.text).not.toContain("(un clic)");
    expect(message.text).toContain("Ne plus être contacté : https://immojudis.com/api/");
    expect(message.html).toContain("Politique de confidentialité et vos droits");
    expect(message.html).toContain("Réclamation auprès de la CNIL");
  });

  it("répète le lien « Ne plus être contacté » sous la signature, sans toucher aux autres textes", async () => {
    const signedBody = `${bodyText}\n\nCordialement,\nL'équipe Immojudis`;
    const input = {
      subject: "Maison à Bordeaux — précisions sur la vente",
      bodyText: signedBody,
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
      appUrl: "https://immojudis.com",
    };
    const withFooter = await renderInformationRequestEmail({ ...input, legalFooter });
    // HTML : le lien figure sous la signature ET dans le pied (deux occurrences, même adresse).
    expect(withFooter.html.match(/>Ne plus être contacté</g)).toHaveLength(2);
    expect(withFooter.html.indexOf("Cordialement")).toBeLessThan(
      withFooter.html.indexOf(">Ne plus être contacté<"),
    );
    // Texte : une ligne après la signature, avant le séparateur du pied.
    const signature = withFooter.text.indexOf("L'équipe Immojudis");
    const line = withFooter.text.indexOf(`Ne plus être contacté : ${legalFooter.optOutUrl}`);
    expect(line).toBeGreaterThan(signature);
    expect(line).toBeLessThan(withFooter.text.indexOf("Référence de suivi"));
    // Sans pied juridique (aperçu incomplet), aucune ligne d'opposition n'est inventée.
    const bare = await renderInformationRequestEmail(input);
    expect(bare.text).not.toContain("Ne plus être contacté");
    expect(bare.html).not.toContain("Ne plus être contacté");
  });

  it("annonce la recherche automatique seulement quand l'agent a retrouvé l'adresse", async () => {
    const message = await renderInformationRequestEmail({
      subject: "Maison à Bordeaux",
      bodyText,
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
      legalFooter: { ...legalFooter, automatedSearch: true },
    });
    for (const output of [message.html, message.text]) {
      expect(output).toContain(
        "Cette adresse a été retrouvée automatiquement par un outil d’Immojudis à partir d’une page publique (voir l’origine ci-dessus). L’outil ne conserve aucune copie de la page : seuls l’adresse, le lien de la page, la date de relevé et le critère de rapprochement utilisé sont enregistrés. Ce message a été relu et validé par un membre de l’équipe avant son envoi.",
      );
    }
  });

  it("met toujours en forme l'ancienne étiquette « Référence de l’annonce » d'un modèle publié", async () => {
    const message = await renderInformationRequestEmail({
      subject: "Maison à Bordeaux",
      bodyText:
        "Référence de l’annonce : Maison — 33000 Bordeaux\nAudience annoncée : 12 septembre 2026",
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
    });
    expect(message.html).toMatch(/Référence de l’annonce : <strong[^>]*>Maison — 33000 Bordeaux</);
  });

  it.each(["Vente concernée", "Cession concernée"])("« %s » : même encadré", async (label) => {
    const { html } = await renderInformationRequestEmail({
      subject: "Maison à Bordeaux",
      bodyText: `Bonjour,\n\n${label} : Maison — 33000 Bordeaux\n\n- Le bien est-il libre ?`,
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
    });
    expect(html).toContain(`${label} : <strong`);
    expect(html).toMatch(/<strong[^>]*>Maison — 33000 Bordeaux</);
  });

  it("met en forme la vente, annonce les points à vérifier et propose le dépôt avant la signature", async () => {
    const message = await renderInformationRequestEmail({
      subject: "Maison à Bordeaux, audience du 12/09/2026 : vérification de l’annonce",
      bodyText: [
        "Bonjour Maître Jean Dupont,",
        "",
        "Vente concernée : Maison — 33000 Bordeaux",
        "Audience annoncée, à confirmer : 12 septembre 2026",
        "Mise à prix annoncée : 85 000 €",
        "",
        "- Le cahier des conditions de vente est-il disponible ?",
        "- Disposez-vous de photographies récentes ?",
        "",
        "Répondre est facultatif.",
        "",
        "Bien cordialement,",
        "L’équipe Immojudis",
      ].join("\n"),
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
      contributionUrl: "https://immojudis.com/contribuer/mission#secret-token",
    });

    // Bloc « vente » : une ligne « libellé : valeur » en gras pour la valeur, pas un paragraphe.
    expect(message.html).toMatch(/Vente concernée : <strong[^>]*>Maison — 33000 Bordeaux</);
    expect(message.html).toMatch(
      /Audience annoncée, à confirmer : <strong[^>]*>12 septembre 2026</,
    );
    // Une seule « référence » désigne le dossier : « Référence de suivi », au pied du courrier.
    expect(message.text.match(/Référence de suivi : IJ-8F31A290/g)).toHaveLength(1);
    expect(message.text.indexOf("Référence de suivi")).toBeGreaterThan(
      message.text.indexOf("Bien cordialement"),
    );
    // Aperçu de la messagerie : ce qu'on attend, et que c'est facultatif (pas l'objet répété).
    expect(INFORMATION_REQUEST_PREHEADER).toBe(
      "Quelques points sur une annonce ; répondre est facultatif.",
    );
    expect(message.html).toContain(INFORMATION_REQUEST_PREHEADER);
    const deposit = message.text.indexOf(
      "Vous pouvez aussi répondre dans l’espace privé de ce dossier",
    );
    expect(deposit).toBeGreaterThan(message.text.indexOf("Répondre est facultatif."));
    expect(deposit).toBeLessThan(message.text.indexOf("Bien cordialement"));
    expect(message.text).toContain(
      "Vous pouvez aussi répondre dans l’espace privé de ce dossier, sur immojudis.com : https://immojudis.com/contribuer/mission#secret-token\nCe lien est propre à ce dossier. Ce qui y est déposé est relu par notre équipe avant toute publication.",
    );
  });

  it("propose le dépôt en une ligne de texte : ni encadré doré, ni bouton, ni invitation aux pièces", async () => {
    const message = await renderInformationRequestEmail({
      subject: "Maison à Bordeaux",
      bodyText: "Bonjour,\n\n- Le bien est-il libre ?\n\nRépondre est facultatif.",
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
      contributionUrl: "https://immojudis.com/contribuer/mission#secret-token",
    });
    const flatHtml = message.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(flatHtml).toContain(
      "Vous pouvez aussi répondre dans l’espace privé de ce dossier , sur immojudis.com. Ce lien est propre à ce dossier. Ce qui y est déposé est relu par notre équipe avant toute publication.",
    );
    // Un lien de texte, pas un bouton (classe `ej-btn-a`) dans un encadré.
    expect(message.html).toMatch(
      /<a href="https:\/\/immojudis\.com\/contribuer\/mission#secret-token"[^>]*>l’espace privé de ce dossier<\/a>/,
    );
    expect(message.html).not.toContain('class="ej-btn-a"');
    for (const output of [message.html, message.text]) {
      expect(output).not.toContain("Déposer des pièces");
      expect(output).not.toContain("Des pièces trop lourdes");
      expect(output).not.toContain("sans vérification par notre équipe");
    }
  });

  it("garde le courrier lisible à 375 px : mots longs coupés, bouton en pleine largeur", async () => {
    const message = await renderInformationRequestEmail({
      subject: "Maison à Bordeaux",
      bodyText,
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
      contributionUrl: "https://immojudis.com/contribuer/mission#secret-token",
      legalFooter,
    });
    // Le pied (liens d'annonce, adresses) peut contenir des mots plus larges que l'écran.
    expect(message.html.match(/overflow-wrap:anywhere/g)!.length).toBeGreaterThanOrEqual(2);
    expect(message.html).toContain("max-width: 480px");
    expect(message.html).toMatch(/\.ej-btn \{ width: 100% !important; \}/);
  });

  it("échappe le contenu éditable fourni par l’utilisateur", async () => {
    const message = await renderInformationRequestEmail({
      subject: "Demande <test>",
      bodyText: "Bonjour,\n\n<script>alert('xss')</script>",
      replyTo: "enquete+safe@reponses.immojudis.com",
      caseReference: "IJ-SAFE0001",
    });

    expect(message.html).not.toContain("<script>alert");
    expect(message.html).toContain("&lt;script&gt;");
    expect(message.html).toContain("<title>Demande &lt;test&gt;</title>");
  });
});

/**
 * Les textes juridiques du gabarit précédent (mise en forme de juin-octobre 2026) : chacun doit
 * toujours figurer, mot pour mot, dans le nouveau courrier. Seuls leur place et leur mise en page ont
 * changé. Les phrases sont écrites ici en toutes lettres : si un texte de `information-agent-compliance`
 * ou des modèles est modifié, ce test le dit, il ne le suit pas.
 */
describe("textes juridiques du courrier de l'agent d'information : inchangés mot pour mot", () => {
  const flat = (value: string) =>
    value
      .replace(/<br\s*\/?>/g, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ");

  const values = {
    recipient_name: "Maître Jean Dupont",
    salutation: "Bonjour Maître Jean Dupont,",
    sale_title: "Appartement T3 à Bordeaux",
    sale_subject_title: "Appartement T3 à Bordeaux",
    sale_reference: "Appartement T3 à Bordeaux — 33000 Bordeaux",
    location: "33000 Bordeaux",
    tribunal: "Tribunal judiciaire de Bordeaux",
    hearing_date: "14 septembre 2026",
    hearing_line: "Audience annoncée : 14 septembre 2026",
    subject_date: "audience du 14/09/2026",
    starting_price: "85 000 €",
    question_topics: "cahier des conditions de vente",
    price_line: "Mise à prix annoncée : 85 000 €",
    questions: "- Le cahier des conditions de vente est-il disponible ?",
  } satisfies Record<InformationAgentEmailVariable, string>;

  const lawyerLegalSentences = [
    "Pourquoi ce message ?",
    "Immojudis vous écrit à titre professionnel pour vérifier des informations sur la vente Maison — 33000 Bordeaux.",
    "Ce message ne contient aucune offre commerciale.",
    "Base : intérêt légitime à publier des informations exactes sur les ventes aux enchères (art. 6.1.f RGPD). Nous vous écrivons au plus une fois par période de 30 jours, toutes ventes confondues, et sans relance.",
    "Responsable de traitement : Immojudis SAS, 1 rue de la Paix, 33000 Bordeaux — dpo@immojudis.test.",
    "Vos données :",
    "votre nom, votre fonction, votre adresse professionnelle et nos échanges. Origine : Votre adresse professionnelle figure dans l’annonce publique de cette vente sur Licitor (https://www.licitor.com/annonce/10/99/72/109972.html), consultée le 14/10/2026.",
    "Recherche de l’adresse :",
    "Cette adresse a été retrouvée automatiquement par un outil d’Immojudis à partir d’une page publique (voir l’origine ci-dessus). L’outil ne conserve aucune copie de la page : seuls l’adresse, le lien de la page, la date de relevé et le critère de rapprochement utilisé sont enregistrés. Ce message a été relu et validé par un membre de l’équipe avant son envoi.",
    "Destinataires :",
    "l’équipe Immojudis et ses prestataires : Vercel et Supabase (hébergement), Resend (envoi et réception des courriels), GitHub (exécution des traitements automatisés) et Anthropic (États-Unis), outil d’IA qui aide à lire et classer les réponses. Ces prestataires peuvent traiter des données hors de l’Union européenne, notamment aux États-Unis. Pour savoir quelle garantie s’applique à chacun, ou en obtenir une copie, écrivez à dpo@immojudis.test ; aucun compte n’est nécessaire.",
    "Conservation :",
    "12 mois si vous ne répondez pas ; 24 mois après le dernier échange si vous répondez.",
    "Vos droits :",
    "accès, rectification, effacement et limitation du traitement. Pour les exercer sans créer de compte, écrivez à dpo@immojudis.test ou répondez à ce message. Vous pouvez aussi saisir la CNIL d’une réclamation (cnil.fr/plaintes).",
    // J10 (texte de juridique-rgpd du 14/11/2026) : la variante de l'avocat poursuivant.
    "Affichage sur la fiche :",
    "Les informations que vous nous transmettez peuvent être affichées sur la fiche publique de cette vente, sans votre nom ; certaines y portent la mention « Source : avocat poursuivant, message du [date]. À confirmer dans le cahier des conditions de vente, comme toute donnée de la fiche. » La fiche reprenant le nom de l’avocat poursuivant donné par l’annonce, cette mention vous rend identifiable. Pour les faire retirer, au plus tard un mois après votre demande : répondez à cet email ou utilisez le lien « Ne plus être contacté ».",
    // Correction validée par le propriétaire le 29/11/2026 : la publication automatique annoncée aussi dans le pied
    // d'un message manuel à l'avocat poursuivant, liste fermée complète.
    "Certaines informations de votre réponse par email, pièces jointes comprises (surface, surface du terrain, nombre de pièces, mise à prix, occupation : libre, occupé ou loué), ainsi que les dates de visite écrites dans le message, peuvent être reprises sur la fiche sans relecture préalable, après une analyse par un outil d’IA. Vous pouvez en demander le retrait à tout moment. Vos pièces ne sont jamais diffusées.",
    "Opposition :",
    "Vous pouvez vous opposer à tout moment, sans motif, à ce que nous vous contactions : utilisez le lien « Ne plus être contacté » ci-dessous ou répondez à ce message. Nous ne vous solliciterons plus, sur aucun de nos canaux. Les données qui ne servent qu’à vous contacter sont supprimées ; les échanges déjà intervenus sont conservés jusqu’à la fin de leur durée normale (12 ou 24 mois), puis supprimés. Seule l’information strictement nécessaire pour ne plus vous solliciter (adresse, identité professionnelle, date de l’opposition) est conservée au-delà, à cette seule fin.",
    "Politique de confidentialité et vos droits",
    "Réclamation auprès de la CNIL",
    // Décision du propriétaire du 29/11/2026 : pièces jointes comprises ; la ligne suivante reste telle quelle.
    "Immojudis n’agit pas au nom d’un tribunal. Une IA aide à lire et classer les réponses et leurs pièces jointes. Certaines informations d’une réponse par email de l’avocat poursuivant, pièces jointes comprises, peuvent être reprises sur la fiche sans relecture préalable par notre équipe ; les autres sont relues avant toute mise à jour.",
    "Inutile de nous transmettre des pièces : nous indiquer où les consulter suffit.",
  ];

  const lawyerTemplateSentences = [
    "Immojudis est un site privé d’information sur les ventes immobilières aux enchères, destiné aux candidats acquéreurs. Il ne vend aucun bien et n’agit pas au nom d’un tribunal.",
    "Nous souhaitons vérifier avec vous quelques points de la fiche que nous publions sur cette vente :",
    // C14, C13 et J15 (14/11/2026) : l'intérêt de l'avocat avant les questions, ni pièces ni procès-verbal.
    // Révision 12 (27/11/2026) : reprise automatique de certaines informations, sans relecture préalable.
    "Ces points manquent à notre fiche ou s’y contredisent. Une fiche exacte évite aux candidats de vous interroger sur ce qui est déjà connu. Une réponse, même partielle, suffit. Certaines informations de votre réponse peuvent être reprises automatiquement sur la fiche, après une analyse par un outil d’IA et sans relecture préalable par notre équipe ; vous pouvez en demander le retrait à tout moment.",
    "Répondre est facultatif. Le plus simple : un retour à cet email. Aucun compte n’est nécessaire.",
    // Le lien du HTML coupe la phrase (« dossier , sur ») une fois les balises retirées.
    "Vous pouvez aussi répondre dans l’espace privé de ce dossier",
    "Ce lien est propre à ce dossier. Ce qui y est déposé est relu par notre équipe avant toute publication.",
    "Ne communiquez que des informations déjà destinées à tout candidat acquéreur (celles du cahier des conditions de vente : mise à prix, garantie exigée pour enchérir, dates de visite, audience) : votre secret professionnel prime sur notre demande. Inutile de joindre des pièces. Si ce dossier est suivi par un collaborateur ou un autre interlocuteur, vous pouvez lui transférer ce message.",
    "Merci par avance.",
    "Bien cordialement, L’équipe Immojudis",
  ];

  const courtTemplateSentences = [
    "Immojudis est un site privé d’information sur les ventes immobilières aux enchères, destiné aux candidats acquéreurs. Il ne vend aucun bien et n’agit pas au nom d’un tribunal.",
    "Nous vous écrivons au sujet d’une vente annoncée devant votre tribunal :",
    "L’annonce publique de cette vente ne mentionne pas l’adresse de l’avocat poursuivant. Notre demande se limite donc à ceci.",
    "Pouvez-vous nous indiquer l’avocat poursuivant de cette vente ou, à défaut, où et selon quelles modalités un candidat acquéreur peut consulter le cahier des conditions de vente ?",
    "Répondre est facultatif : un simple retour à cet email suffit, et vous pouvez le transmettre au service concerné. Nous écrivons au plus une fois par vente. Ne communiquez que ce qui est communicable à tout candidat acquéreur : les règles de votre juridiction priment sur notre demande.",
    "Merci par avance de votre aide.",
    "Bien cordialement, L’équipe Immojudis",
  ];

  it("courrier à un avocat : pied RGPD, opposition, origine et textes du modèle", async () => {
    const automated: InformationAgentLegalFooter = {
      ...legalFooter,
      automatedSearch: true,
      replyDisplay: "source_lawyer",
    };
    const { bodyText: body } = renderInformationAgentEmailContent({
      template: DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE,
      values,
    });
    const message = await renderInformationRequestEmail({
      subject: "Appartement T3 à Bordeaux, audience du 14/09/2026 : vérification de l’annonce",
      bodyText: body,
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
      contributionUrl: "https://immojudis.com/contribuer/mission#secret-token",
      legalFooter: { ...automated, saleReference: "Maison — 33000 Bordeaux" },
    });
    for (const [name, output] of [
      ["html", flat(message.html)],
      ["texte", flat(message.text)],
    ] as const) {
      for (const sentence of [...lawyerLegalSentences, ...lawyerTemplateSentences]) {
        expect(output, `${name} : ${sentence.slice(0, 60)}`).toContain(sentence);
      }
      // Publication automatique (décision du propriétaire du 27/11/2026) : plus aucune promesse de relecture
      // de chaque réponse avant toute mise à jour.
      expect(output).not.toContain("notre équipe la relit avant toute mise à jour");
      expect(output).not.toContain("relit chaque réponse");
      expect(output).not.toContain("Rien n’est publié sans relecture");
    }
  });

  it("courrier à un greffe : variante du pied, pas de « Pourquoi vous ? », textes du modèle", async () => {
    const origin = informationAgentAddressOrigin({
      sourceKind: "court_registry_fallback",
      sourceName: "Tribunal judiciaire de Bordeaux",
      observedAt: "2026-10-14",
    });
    const { bodyText: body } = renderInformationAgentEmailContent({
      template: COURT_REGISTRY_EMAIL_TEMPLATE,
      values: {
        ...values,
        salutation: "Madame, Monsieur,",
        questions: `- ${COURT_REGISTRY_QUESTION}`,
      },
    });
    const message = await renderInformationRequestEmail({
      subject:
        "Vente aux enchères du 14/09/2026 (Bordeaux) : avocat poursuivant et consultation du cahier",
      bodyText: body,
      replyTo: "enquete+1234@reponses.immojudis.com",
      caseReference: "IJ-8F31A290",
      legalFooter: {
        ...legalFooter,
        addressOrigin: origin.text,
        addressOriginUrl: null,
        courtRegistryDailyCap: 3,
        replyDisplay: "court_registry",
      },
    });
    const courtLegal = [
      "Base : intérêt légitime à obtenir des informations exactes sur les ventes aux enchères (art. 6.1.f RGPD). Nous écrivons au plus une fois par vente et, pour un même tribunal, au plus 3 messages par jour, sans relance.",
      "l’adresse de contact de votre greffe et, si vous répondez, le nom, la fonction et les coordonnées de la personne qui répond, ainsi que nos échanges. Origine : adresse de contact de votre juridiction, issue du référentiel des tribunaux tenu par Immojudis, relevée le 14/10/2026 ; l’annonce ne donne aucune adresse d’avocat.",
      "Vous pouvez vous opposer à tout moment, sans motif, à ce que nous vous contactions",
      "Ne plus être contacté",
    ];
    for (const [name, output] of [
      ["html", flat(message.html)],
      ["texte", flat(message.text)],
    ] as const) {
      for (const sentence of [...courtTemplateSentences, ...courtLegal]) {
        expect(output, `${name} : ${sentence.slice(0, 60)}`).toContain(sentence);
      }
      expect(output).toContain("Madame, Monsieur,");
      expect(output).not.toContain("Pourquoi vous ?");
      expect(output).not.toContain("Quelques points à vérifier");
      // La réponse d'un greffe sert à trouver l'avocat poursuivant : jamais affichée ni attribuée.
      expect(output).toContain(
        "Affichage sur la fiche : Votre réponse sert à identifier l’avocat poursuivant, à qui nous écrirons ensuite, ou à indiquer aux candidats où consulter le cahier.",
      );
      expect(output).not.toContain("Les informations que vous nous transmettez");
    }
    // L'origine du greffe n'est pas répétée en ouverture : elle figure une seule fois, dans « Vos données ».
    expect(message.text.match(/adresse de contact de votre juridiction/g)).toHaveLength(1);
  });
});
