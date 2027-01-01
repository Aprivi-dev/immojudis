import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE,
  renderInformationAgentEmailContent,
} from "@/lib/information-agent-email-template";
import {
  assertNoInformationAgentCommercialMention,
  findInformationAgentCommercialMentions,
  normalizeInformationAgentGuardText,
} from "@/lib/information-agent-commercial-guard";
import {
  INFORMATION_AGENT_QUESTIONS,
  type InformationAgentQuestionKey,
} from "@/lib/information-agent-questions";
import { INFORMATION_AGENT_LAWYER_REPLY_DISPLAY_STATEMENT } from "@/lib/information-agent-compliance";
import { buildInformationRequestDraft } from "@/lib/information-agent/draft";
import { COURT_REGISTRY_QUESTION } from "@/lib/information-agent/court-registry-template";
import { informationAgentAudienceTemplate } from "@/lib/information-agent/recipient-templates";
import { INFORMATION_AGENT_QUESTION_AUDIENCES } from "@/lib/information-agent/recipient-questions";
import { renderInformationRequestEmail } from "../../emails/information-request";

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: vi.fn() },
}));

const APP_URL = "https://immojudis.example";
const values = {
  recipient_name: "Maître Dupont",
  salutation: "Bonjour Maître Dupont,",
  sale_title: "Appartement T3 à Bordeaux",
  sale_subject_title: "Appartement T3 à Bordeaux",
  question_topics: "surface et occupation",
  sale_reference: "Appartement T3 à Bordeaux — 33000 Bordeaux — Tribunal judiciaire de Bordeaux",
  location: "33000 Bordeaux",
  tribunal: "Tribunal judiciaire de Bordeaux",
  hearing_date: "14 septembre 2026",
  hearing_line: "Audience annoncée : 14 septembre 2026",
  subject_date: "audience du 14/09/2026",
  starting_price: "85 000 €",
  price_line: "Mise à prix annoncée : 85 000 €",
  questions: Object.values(INFORMATION_AGENT_QUESTIONS)
    .map((question) => `- ${question.question}`)
    .join("\n"),
};

describe("aucune mention commerciale dans le message de l'agent (cadrage juridique 7.8)", () => {
  it("le gabarit par défaut, avec toutes les questions possibles, ne contient aucune mention commerciale", () => {
    const rendered = renderInformationAgentEmailContent({
      template: DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE,
      values,
    });
    expect(findInformationAgentCommercialMentions(rendered.subject)).toEqual([]);
    expect(findInformationAgentCommercialMentions(rendered.bodyText)).toEqual([]);
    for (const block of DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE.blocks) {
      expect(findInformationAgentCommercialMentions(block.content)).toEqual([]);
    }
  });

  it("le brouillon de chaque question reste purement informatif", () => {
    for (const key of Object.keys(INFORMATION_AGENT_QUESTIONS) as InformationAgentQuestionKey[]) {
      const draft = buildInformationRequestDraft({
        sale: {
          id: "sale",
          title: "Appartement T3 à Bordeaux",
          city: "Bordeaux",
          postal_code: "33000",
          tribunal: "Tribunal judiciaire de Bordeaux",
          sale_date: "2026-09-14",
          starting_price_eur: 85000,
        } as never,
        recipientName: "Maître Dupont",
        questionKeys: [key],
      });
      expect(findInformationAgentCommercialMentions(draft.subject), key).toEqual([]);
      expect(findInformationAgentCommercialMentions(draft.bodyText), key).toEqual([]);
    }
  });

  it("le message rendu (HTML et texte), pied et liens compris, ne contient aucune mention commerciale", async () => {
    const { bodyText, subject } = renderInformationAgentEmailContent({
      template: DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE,
      values,
    });
    const email = await renderInformationRequestEmail({
      subject,
      bodyText,
      replyTo: "enquete+jeton@reponses.immojudis.example",
      caseReference: "IJ-ABC123",
      appUrl: APP_URL,
      contributionUrl: `${APP_URL}/contribuer/jeton-prive`,
      legalFooter: {
        controllerName: "Immojudis SAS",
        controllerAddress: "1 rue de la Paix, 75002 Paris",
        contactEmail: "contact@immojudis.example",
        saleReference: "Appartement T3 à Bordeaux",
        addressOrigin:
          "Votre adresse professionnelle figure dans l’annonce publique de cette vente sur Licitor (https://www.licitor.com/annonce/1), consultée le 14/10/2026.",
        addressOriginUrl: "https://www.licitor.com/annonce/1",
        automatedSearch: true,
        replyDisplay: "source_lawyer",
        aiProvider: { id: "anthropic", name: "Anthropic", country: "États-Unis" },
        privacyUrl: `${APP_URL}/privacy`,
        optOutUrl: `${APP_URL}/api/information-agent/opt-out?e=abc&t=def`,
      },
    });
    for (const output of [email.html, email.text]) {
      expect(
        findInformationAgentCommercialMentions(output, {
          appOrigin: APP_URL,
          allowedUrls: ["https://www.licitor.com/annonce/1"],
          ignore: ["Appartement T3 à Bordeaux"],
        }),
      ).toEqual([]);
      // Les textes du lot C (14/11/2026) sont bien dans le message contrôlé.
      expect(output).toContain("Une fiche exacte évite aux candidats");
      expect(output).toContain(
        "Ce qui y est déposé est relu par notre équipe avant toute publication.",
      );
      expect(output).toContain("Les informations que vous nous transmettez peuvent être affichées");
      // Relecture juridique-rgpd du 14/11/2026.
      expect(output).toContain("cette mention vous rend identifiable");
      expect(output).toContain("Inutile de joindre des pièces.");
      expect(output).toContain(
        "Inutile de nous transmettre des pièces : nous indiquer où les consulter suffit.",
      );
    }
    // Plus de présentation du service ni de lien vers le site : l'identité tient au pied du message.
    for (const output of [email.html, email.text]) {
      expect(output).not.toContain("Service indépendant d’aide à l’analyse");
      expect(output).not.toContain("Ventes immobilières aux enchères : tribunal, notaire, État");
      expect(output).not.toMatch(/>immojudis\.com</);
    }
  });

  it("accepte chacun des nouveaux textes du lot C, seul ou dans le modèle de chaque type de destinataire", () => {
    const lotC = [
      DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE.blocks.find((block) => block.id === "request_intro")!
        .content,
      DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE.blocks.find(
        (block) => block.id === "reply_instructions",
      )!.content,
      DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE.blocks.find((block) => block.id === "closing")!
        .content,
      INFORMATION_AGENT_QUESTIONS.sale_terms.question,
      INFORMATION_AGENT_QUESTIONS.documents.question,
      INFORMATION_AGENT_QUESTIONS.photos.question,
      INFORMATION_AGENT_QUESTIONS.occupancy.question,
      COURT_REGISTRY_QUESTION,
      INFORMATION_AGENT_LAWYER_REPLY_DISPLAY_STATEMENT,
      "Les informations que vous nous transmettez peuvent compléter ou corriger la fiche publique de cette vente, sans votre nom ni votre qualité. Pour les faire retirer : répondez à cet email.",
      "Votre réponse sert à identifier l’avocat poursuivant, à qui nous écrirons ensuite, ou à indiquer aux candidats où consulter le cahier.",
      "Inutile de nous transmettre des pièces : nous indiquer où les consulter suffit.",
      "Vous pouvez aussi répondre dans l’espace privé de ce dossier, sur immojudis.example. Ce lien est propre à ce dossier. Ce qui y est déposé est relu par notre équipe avant toute publication.",
    ];
    for (const text of lotC) {
      expect(
        findInformationAgentCommercialMentions(text, { appOrigin: APP_URL }),
        text.slice(0, 60),
      ).toEqual([]);
    }
    for (const audience of INFORMATION_AGENT_QUESTION_AUDIENCES) {
      for (const established of [false, true]) {
        const template = informationAgentAudienceTemplate(audience, established);
        if (!template) continue;
        const { bodyText } = renderInformationAgentEmailContent({ template, values });
        expect(findInformationAgentCommercialMentions(bodyText), template.name).toEqual([]);
      }
    }
  });

  it("admet le logo de la charte (une image), sur la production comme en préproduction, et rien d'autre du site", () => {
    const logo = (name: string) => `<img src="https://immojudis.com/brand/email/${name}">`;
    for (const appOrigin of ["https://immojudis.com", "https://staging.immojudis.test"]) {
      for (const name of ["immojudis-logo-email-v2.png", "immojudis-logo-email-dark-v2.png"]) {
        expect(findInformationAgentCommercialMentions(logo(name), { appOrigin })).toEqual([]);
      }
    }
    // Un autre fichier, une autre extension, un paramètre ou un autre hôte restent des liens refusés.
    for (const refused of [
      "https://immojudis.com/brand/email/promo.png",
      "https://immojudis.com/brand/email/immojudis-logo-email-v2.png?utm_source=x",
      "https://immojudis.com/brand/immojudis-mark-transparent.png",
      "https://autre.example/brand/email/immojudis-logo-email-v2.png",
      "https://immojudis.com/offres",
    ]) {
      const rules = findInformationAgentCommercialMentions(`<a href="${refused}">x</a>`, {
        appOrigin: "https://immojudis.com",
      }).map((mention) => mention.rule);
      expect(rules.length, refused).toBeGreaterThan(0);
      expect(new Set(rules), refused).toEqual(new Set(["link"]));
    }
  });

  it("n'admet le logo que dans le `src` d'un <img>, jamais dans un lien ni dans un texte", () => {
    const logo = "https://immojudis.com/brand/email/immojudis-logo-email-v2.png";
    const options = { appOrigin: "https://immojudis.com" };
    expect(
      findInformationAgentCommercialMentions(`<img src="${logo}" width="144">`, options),
    ).toEqual([]);
    expect(
      findInformationAgentCommercialMentions(`<img class="a" alt="x" src="${logo}">`, options),
    ).toEqual([]);
    for (const refused of [
      `<a href="${logo}">logo</a>`,
      `<a href="${logo}"><img src="${logo}"></a> <a href="${logo}">x</a>`,
      `Le logo : ${logo}`,
      `<img data-x="${logo}">`,
      `<img src="${logo}" onerror="location='https://evil.example'">`,
    ]) {
      const rules = findInformationAgentCommercialMentions(refused, options).map((m) => m.rule);
      expect(rules, refused).toContain("link");
    }
  });

  it("le courrier rendu passe la garde même sans origine de site (préproduction) : style, logo et préheader compris", async () => {
    const { bodyText, subject } = renderInformationAgentEmailContent({
      template: DEFAULT_INFORMATION_AGENT_EMAIL_TEMPLATE,
      values,
    });
    const email = await renderInformationRequestEmail({
      subject,
      bodyText,
      replyTo: "enquete+jeton@reponses.immojudis.example",
      caseReference: "IJ-ABC123",
      contributionUrl: "https://staging.immojudis.test/contribuer/jeton-prive",
    });
    expect(
      findInformationAgentCommercialMentions(email.html, {
        appOrigin: "https://staging.immojudis.test",
        ignore: ["Appartement T3 à Bordeaux"],
      }),
    ).toEqual([]);
  });

  it.each([
    ["offer", "Découvrez nos offres pour les professionnels."],
    ["offer", "Notre offre Analyse est disponible."],
    ["offer", "Souscrivez un abonnement."],
    ["offer", "Un essai gratuit est possible."],
    ["offer", "Nous cherchons un partenaire pour ce secteur."],
    ["offer", "Proposons un partenariat entre nos structures."],
    ["offer", "Une mise en relation avec des acquéreurs est possible."],
    ["offer", "Notre plateforme vous apporte de la clientèle."],
    ["offer", "Inscrivez-vous à la newsletter."],
    ["offer", "Nous vous proposons une démonstration."],
    ["account", "Créez un compte professionnel Immojudis."],
    ["account", "Créer un compte gratuit pour nous transmettre vos ventes."],
    ["account", "Inscrivez-vous sur Immojudis."],
    ["account", "L'inscription gratuite prend une minute."],
    ["promotion", "Bénéficiez d'une mise en avant de vos ventes."],
    ["promotion", "Nous pouvons référencer votre cabinet."],
    ["promotion", "Ce service sponsorisé est réservé aux avocats."],
    ["price", "À partir de 29 € par mois."],
    ["price", "Nos tarifs sont publics."],
    ["price", "Le tarif d'Immojudis est de 29 euros HT."],
    ["price", "Notre prix est attractif."],
  ])("refuse la mention %s : %s", (rule, text) => {
    const mentions = findInformationAgentCommercialMentions(text);
    expect(mentions.map((mention) => mention.rule)).toContain(rule);
    expect(() => assertNoInformationAgentCommercialMention(text)).toThrow(
      "aucune mention commerciale",
    );
  });

  it("n'écarte pas à tort le vocabulaire de la vente et les termes juridiques courants", () => {
    for (const text of [
      "Pouvez-vous confirmer la mise à prix applicable à ce lot ?",
      "Les mises à prix des lots 1 et 2 sont-elles confirmées ?",
      "Quel est le prix de départ, et le prix atteint à l'audience précédente ?",
      "Le prix d'adjudication sera-t-il publié ? Quel est le prix de réserve ?",
      "Quelle est la date limite de dépôt des offres ?",
      "Une offre d'achat a-t-elle été déposée ?",
      "Une inscription hypothécaire ou une inscription au rôle est-elle en cours ?",
      "La publicité de la vente et la publicité foncière ont-elles été faites ?",
      "Quels sont les émoluments et les frais annoncés, en HT ou TTC ?",
      "Quelle est la visibilité du bien depuis la rue ? C'est une promotion immobilière.",
      "Le forfait de consignation et le pack de diagnostics sont-ils joints ?",
      "Quel est le tarif du droit de plaidoirie ?",
      "Le lieu ou la plateforme de vente est-il confirmé ?",
      "Aucun compte n’est nécessaire.",
      "Vous pouvez déposer vos pièces sans créer de compte.",
      "Quelles sont les modalités d'inscription aux visites ?",
      "Ce message ne contient aucune offre commerciale.",
      "Référence de suivi : IJ-ABC123",
      "Votre adresse professionnelle figure sur votre fiche publique de l’annuaire des avocats du Conseil national des barreaux.",
    ]) {
      expect(findInformationAgentCommercialMentions(text), text).toEqual([]);
    }
  });

  it("résiste aux contournements simples (caractères invisibles, entités, espaces insécables)", () => {
    for (const text of [
      "Une mise\u200b en avant de vos ventes",
      "Une mise\u00a0en\u00a0avant de vos ventes",
      "Cr\u00adéez un compte professionnel",
      "Abonne\u2060ment annuel",
      "<p>Nos&nbsp;tarifs sont publics</p>",
    ]) {
      expect(findInformationAgentCommercialMentions(text).length, text).toBeGreaterThan(0);
    }
  });

  it("écarte du contrôle les textes issus de l'annonce, sans affaiblir le reste", () => {
    const html = "<p>Vente : Résidence Premium, forfait inclus. Créez un compte.</p>";
    const mentions = findInformationAgentCommercialMentions(html, {
      ignore: ["Résidence Premium, forfait inclus"],
    });
    expect(mentions.map((mention) => mention.excerpt)).toEqual(["Créez un compte"]);
  });

  it("contrôle les liens même dans les textes repris de l'annonce", () => {
    const options = {
      appOrigin: APP_URL,
      ignore: ["Appartement T3 https://offres.exemple.test/promo"],
    };
    const mentions = findInformationAgentCommercialMentions(
      "<p>Appartement T3 https://offres.exemple.test/promo à Bordeaux</p>",
      options,
    );
    expect(mentions.map((mention) => mention.rule)).toEqual(["link"]);
    expect(() =>
      assertNoInformationAgentCommercialMention("Appartement T3 exemple.fr/promo", {
        ignore: ["Appartement T3 exemple.fr/promo"],
      }),
    ).toThrow("aucune mention commerciale");
  });

  it("un texte à ignorer trop court n'efface pas le message", () => {
    for (const ignored of ["a", "A", "e", " ", "", null, undefined, "Pau", "Aix"]) {
      const mentions = findInformationAgentCommercialMentions(
        "Créez un compte pour déposer vos ventes. Nos tarifs sont publics.",
        { ignore: [ignored] },
      );
      expect(mentions.length, String(ignored)).toBeGreaterThan(0);
    }
  });

  it("n'écarte que les occurrences isolées du texte de l'annonce", () => {
    // « Premium » collé à un autre mot ne fait pas partie du titre ignoré.
    expect(
      findInformationAgentCommercialMentions("Résidence Premium. Abonnement Premiumplus", {
        ignore: ["Résidence Premium"],
      }).map((mention) => mention.excerpt),
    ).toEqual(["Abonnement"]);
    expect(
      findInformationAgentCommercialMentions("Super Résidence Premiums", {
        ignore: ["Résidence Premium"],
      }),
    ).toEqual([]);
  });

  it.each([
    "Voir exemple.fr",
    "Voir www.exemple.test",
    "Voir exemple.fr/offres",
    "Voir WWW.Exemple.COM/inscription",
    "Voir sous-domaine.cabinet-exemple.com",
    "<p>Notre site : offres.exemple.io/pro</p>",
    "Voir immojudis.example.evil.com",
    "Voir www.immojudis.example/offres",
  ])("refuse le nom de domaine sans http : %s", (text) => {
    const options = { appOrigin: APP_URL };
    expect(
      findInformationAgentCommercialMentions(text, options).map((mention) => mention.rule),
    ).toContain("link");
  });

  it.each([
    "Écrire à contact@example.fr",
    "Écrire à prenom.nom@cabinet-exemple.com avant le 12.",
    "Voir l'article 12.3 et le lot n°2.",
    "Mme.Dupont a répondu le 14.09.2026.",
    "Voir www.immojudis.example",
    "Voir cnil.fr/plaintes",
    "Voir www.cnil.fr/fr/plaintes",
    "Voir www.immojudis.example/privacy",
    "Voir licitor.com",
    "Voir www.licitor.com/annonce/1",
    "Fichier plan.pdf joint.",
  ])("n'écarte pas à tort : %s", (text) => {
    expect(
      findInformationAgentCommercialMentions(text, {
        appOrigin: APP_URL,
        allowedUrls: ["https://www.licitor.com/annonce/1"],
      }),
      text,
    ).toEqual([]);
  });

  it.each([
    "Déposez vos ventes sur notre site.",
    "Vous pouvez déposer vous-même vos prochaines ventes.",
    "Publiez vos annonces directement.",
    "Transmettez-nous vos prochaines ventes.",
    "Déposez toutes vos ventes ici.",
    "Pour vos prochaines ventes, contactez-nous.",
    "Confiez-nous vos mandats.",
    "DÉPOSEZ VOS VENTES",
  ])("refuse l'invitation à déposer ses ventes : %s", (text) => {
    expect(findInformationAgentCommercialMentions(text).map((mention) => mention.rule)).toContain(
      "offer",
    );
  });

  it("garde le dépôt de pièces et d'offres d'achat", () => {
    for (const text of [
      "Vous pouvez déposer vos pièces dans l'espace privé de ce dossier.",
      "Déposez vos offres avant l'audience ?",
      "Transmettez-nous le cahier des conditions de vente.",
      "La vente est prévue à l'audience du 14 septembre.",
    ]) {
      expect(findInformationAgentCommercialMentions(text), text).toEqual([]);
    }
  });

  it.each([
    `${APP_URL}/offres`,
    `${APP_URL}/offres?utm_source=agent`,
    `${APP_URL}/login?mode=professional`,
    `${APP_URL}/inscription`,
    `${APP_URL}/avocats`,
    `${APP_URL}/offres/analyse`,
    `${APP_URL}/`,
    "https://www.immojudis.example/offres",
    "http://immojudis.example:8080/offres",
    "https://immojudis.example.evil.test/privacy",
    "https://annonces-concurrent.example.test/vente",
    "https://www.licitor.com/autre-page",
  ])("refuse le lien : %s", (link) => {
    const options = { appOrigin: APP_URL, allowedUrls: ["https://www.licitor.com/annonce/1"] };
    expect(
      findInformationAgentCommercialMentions(`Voir ${link}`, options).map(
        (mention) => mention.rule,
      ),
    ).toContain("link");
    expect(
      findInformationAgentCommercialMentions(`<p><a href="${link}">Voir</a></p>`, options).map(
        (mention) => mention.rule,
      ),
    ).toContain("link");
    // Attribut entre apostrophes.
    expect(
      findInformationAgentCommercialMentions(`<a href='${link}'>Voir</a>`, options).map(
        (mention) => mention.rule,
      ),
    ).toContain("link");
  });

  it.each([
    `${APP_URL}/privacy`,
    `https://www.immojudis.example/privacy`,
    `${APP_URL}/contribuer/abc123`,
    `${APP_URL}/api/information-agent/opt-out?e=a&t=b`,
    "https://www.cnil.fr/fr/plaintes",
    "https://www.licitor.com/annonce/1",
    "https://www.licitor.com/annonce/1/",
  ])("admet le lien utile au destinataire : %s", (link) => {
    const options = { appOrigin: APP_URL, allowedUrls: ["https://www.licitor.com/annonce/1"] };
    expect(findInformationAgentCommercialMentions(`Voir ${link}`, options)).toEqual([]);
    expect(findInformationAgentCommercialMentions(`<a href="${link}">Voir</a>`, options)).toEqual(
      [],
    );
  });

  it("refuse tout lien quand aucune origine ni source n'est fournie", () => {
    expect(findInformationAgentCommercialMentions("Voir https://example.test/page")).toHaveLength(
      1,
    );
    expect(findInformationAgentCommercialMentions("Écrire à contact@example.test")).toEqual([]);
  });

  it("décode les entités une seule fois : &amp;nbsp; et &amp;quot; restent littéraux", () => {
    expect(normalizeInformationAgentGuardText("a&amp;nbsp;b")).toBe("a&nbsp;b");
    expect(normalizeInformationAgentGuardText("a&amp;quot;b")).toBe("a&quot;b");
    expect(normalizeInformationAgentGuardText("a&amp;amp;b")).toBe("a&amp;b");
    expect(normalizeInformationAgentGuardText("a&nbsp;b&quot;c&#x27;d&amp;e")).toBe("a b\"c'd&e");
    // Une entité doublement encodée ne fabrique pas un espace qui masquerait « mise en avant ».
    expect(findInformationAgentCommercialMentions("mise&amp;nbsp;en&amp;nbsp;avant")).toEqual([]);
    expect(findInformationAgentCommercialMentions("mise&nbsp;en&nbsp;avant")).toHaveLength(1);
  });
});
