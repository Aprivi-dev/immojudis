import { beforeAll, describe, expect, it } from "vitest";
import { buildInformationRequestParts } from "../../../emails/information-request";
import {
  informationAgentAddressOrigin,
  type InformationAgentLegalFooter,
} from "@/lib/information-agent-compliance";
import { INFORMATION_AGENT_QUESTIONS } from "@/lib/information-agent-questions";
import { mentionsDoNotPublish } from "@/lib/information-agent/auto-publication-text";
import {
  DELIVERED,
  DELIVERED_HTML,
  FOOTER,
  GMAIL_HEADER,
  OUTLOOK_HEADER,
  quoted,
  SENT,
} from "./delivered-message.fixture";
import { extractInformationAgentFacts as extractFacts } from "./fact-extraction";
import {
  detectInformationAgentContactOptOut,
  detectPossibleInformationAgentContactOptOut,
} from "./reply-intent";
import { reviewReceivedReply } from "./reception-review";
import { cleanInboundBody, cleanInboundReply, replyTextForExtraction } from "./text";

/** Texte lu sans date de réception. */
const extractInformationAgentFacts = (text: string) => extractFacts(text, null);

const { occupancy, surface, composition, visit } = INFORMATION_AGENT_QUESTIONS;

const clean = (text: string | null, html: string | null = null) =>
  cleanInboundBody(text, html, SENT);
/** Insère une réponse juste après une ligne de notre message. */
const answerAfter = (message: string, marker: string, answer: string) => {
  expect(message).toContain(marker);
  return message.replace(marker, () => `${marker}\n${answer}`);
};

describe("notre message cité est retiré", () => {
  it.each([
    ["Gmail, chevrons et lignes recoupées", `${GMAIL_HEADER}\n\n${quoted(DELIVERED)}`],
    ["Outlook, sans chevron", `${OUTLOOK_HEADER}\n\n${quoted(DELIVERED, "", 90)}`],
    [
      "Outlook, message d'origine",
      `-----Message d'origine-----\n${OUTLOOK_HEADER}\n\n${DELIVERED}`,
    ],
    ["double citation", `> ${GMAIL_HEADER}\n${quoted(DELIVERED, ">> ")}`],
  ])("%s", (_label, quote) => {
    const body = clean(`Bonjour,\n\nLa maison fait 84 m² habitables.\n\nCordialement\n\n${quote}`);
    expect(body).toBe("Bonjour,\n\nLa maison fait 84 m² habitables.\n\nCordialement");
    expect(mentionsDoNotPublish(body)).toBe(false);
  });

  it("notre pied cité ne vaut pas demande d'un droit ; la demande écrite au-dessus, si", () => {
    const received = (answer: string) => {
      const body = clean(`${answer}\n\n${GMAIL_HEADER}\n${quoted(DELIVERED)}`);
      return detectPossibleInformationAgentContactOptOut(body);
    };
    expect(received("La surface est de 84 m².")).toBe(false);
    expect(received("D'où tenez-vous mon adresse ?")).toBe(true);
  });

  it("une demande d'un droit écrite dans notre message cité est gardée", () => {
    const answered = answerAfter(quoted(DELIVERED), "> ", "Je demande l'accès à mes données.");
    expect(clean(`Bonjour,\n\n${GMAIL_HEADER}\n${answered}`)).toContain("l'accès à mes données");
  });

  // Aucun de ces mots n'est protégé (`SIGNAL_WORD_RE`) : c'est la demande entière qui est reconnue.
  it.each([
    "Où avez-vous déniché notre adresse ?",
    "Restreignez l'exploitation de nos coordonnées.",
    "Dites-nous l'origine de votre liste.",
    "Gelez votre traitement le temps de me répondre.",
    "Je m'appuie sur l'article 20 pour récupérer ce que vous gardez.",
    "Ma fiche est à détruire.",
  ])("même à la place d'une partie variable de notre message : « %s »", (request) => {
    const message = quoted(DELIVERED, "> ", 400);
    const line = message.split("\n").find((text) => text.includes("dans l’espace privé"))!;
    for (const answer of [request, `> ${request}`]) {
      const body = clean(`Bonjour,\n\n${GMAIL_HEADER}\n${answerAfter(message, line, answer)}`);
      expect(body).toContain(request);
      expect(detectPossibleInformationAgentContactOptOut(body)).toBe(true);
    }
  });

  it("chaque variante du pied légal est reconnue", () => {
    const origin = (sourceKind: "admin_entry" | "official_directory" | "firm_website") =>
      informationAgentAddressOrigin({ sourceKind, sourceUrl: "https://a.example/b" }).text;
    const variants: InformationAgentLegalFooter[] = [
      { ...FOOTER, automaticSend: false },
      { ...FOOTER, replyDisplay: "professional", addressOrigin: origin("admin_entry") },
      {
        ...FOOTER,
        replyDisplay: "professional",
        structureAddress: "sale_organizer",
        structureOpposition: "judicial_officer_office",
      },
      { ...FOOTER, structureOpposition: "law_firm", addressOrigin: origin("official_directory") },
      { ...FOOTER, structureAddress: "notary_office", addressOrigin: origin("firm_website") },
      ...(["firm_website", "other_listing"] as const).flatMap((automatedSearchSource) =>
        [false, true].map((automaticSend) => ({
          ...FOOTER,
          automaticSend,
          automatedSearch: true,
          automatedSearchSource,
        })),
      ),
      { ...FOOTER, automaticSend: false, replyDisplay: "court_registry", courtRegistryDailyCap: 5 },
      { ...FOOTER, automaticSend: true, replyDisplay: "court_registry", courtRegistryDailyCap: 3 },
    ];
    for (const legalFooter of variants) {
      const { text } = buildInformationRequestParts({
        subject: "Vérification",
        bodyText: SENT,
        replyTo: "enquete+0000@reponses.example",
        caseReference: "IJ-0001",
        contributionUrl: "https://immojudis.example/contribuer/mission#jeton",
        legalFooter,
      });
      expect(clean(`Bien reçu.\n\n${GMAIL_HEADER}\n${quoted(text)}`)).toBe("Bien reçu.");
    }
  });

  it("la phrase du pied d'avant la v17, citée, n'est pas lue comme une réponse", () => {
    const former = quoted(DELIVERED).replace(
      /L’outil[\s\S]*?vente, et/,
      "L’outil n’écrit qu’à l’avocat dont l’adresse figure dans l’annonce publique de la vente, et",
    );
    expect(former).toContain("qu’à l’avocat dont");
    expect(clean(`Bien reçu.\n\n${GMAIL_HEADER}\n${former}`)).toBe("Bien reçu.");
  });

  it("les phrases du pied d'avant le délai après une réponse, citées, ne sont pas lues comme une réponse", () => {
    for (const sentence of [
      "Nous vous écrivons au plus une fois par période de 30 jours, toutes ventes confondues, et sans relance.",
      "Nous vous envoyons au plus une demande par période de 30 jours, toutes ventes confondues, et sans relance. Si vous y répondez, vous pouvez recevoir en plus, une seule fois, un message automatique de remerciement, sans nouvelle question.",
    ]) {
      const former = DELIVERED.replace(
        /Nous vous écrivons au plus[\s\S]*?trois\s+demandes\s+par\s+période\s+de\s+30\s+jours\./,
        sentence,
      );
      expect(former).toContain(sentence);
      expect(clean(`Bien reçu.\n\n${GMAIL_HEADER}\n${quoted(former)}`)).toBe("Bien reçu.");
    }
  });

  it("les phrases du pied d'avant les dates de visite, citées, ne sont pas lues comme une réponse", () => {
    const former = quoted(DELIVERED).replace(
      /ainsi\s+(?:>\s*)?que\s+(?:>\s*)?les\s+(?:>\s*)?dates\s+(?:>\s*)?de\s+(?:>\s*)?visite\s+(?:>\s*)?écrites\s+(?:>\s*)?dans\s+(?:>\s*)?le\s+(?:>\s*)?message,\s+(?:>\s*)?/g,
      "",
    );
    expect(former).not.toBe(quoted(DELIVERED));
    expect(clean(`Bien reçu.\n\n${GMAIL_HEADER}\n${former}`)).toBe("Bien reçu.");
  });

  it("un message HTML seul ne fait pas passer notre texte pour une réponse", () => {
    const html = `<div>Bien reçu, je reviens vers vous.</div><div id="divRplyFwdMsg"><b>De :</b> Immojudis &lt;enquete+0000@reponses.example&gt;<br><b>Envoyé :</b> mardi 6 novembre 2026<br><b>À :</b> contact@cabinet.example<br><b>Objet :</b> Vérification</div>${DELIVERED_HTML}`;
    const body = clean(null, html);
    expect(body).toBe("Bien reçu, je reviens vers vous.");
    expect(extractInformationAgentFacts(body)).toEqual([]);
  });

  it("une citation vide de toute réponse ne laisse rien", () => {
    expect(clean(`${GMAIL_HEADER}\n${quoted(DELIVERED)}`)).toBe(
      "Réponse reçue sans corps de texte.",
    );
  });

  it("ne retire jamais un morceau d'une phrase du professionnel", () => {
    const reply =
      "Le bien est libre et la surface habitable, la surface Carrez et la surface du terrain figurent au cahier des conditions de vente.\nVotre mise à prix annoncée : 60 000 € est fausse, elle est de 45 000 €.\n\nBien cordialement,\nMaître Fictel";
    expect(clean(reply)).toBe(reply);
    expect(clean(`${reply}\n\n${GMAIL_HEADER}\n${quoted(DELIVERED)}`)).toBe(reply);
  });

  it("sans notre message, le texte et l'historique d'un tiers sont laissés tels quels", () => {
    const reply = `Voyez mon confrère.\n\nDe : Maître Autre <autre@cabinet.example>\nEnvoyé : lundi\nÀ : contact@cabinet.example\nObjet : Vente\n\nSurface 120 m²`;
    expect(clean(reply)).toBe(reply);
    expect(replyTextForExtraction(clean(reply))).toBe("Voyez mon confrère.");
  });
});

describe("réponse écrite dans notre message", () => {
  const occupancyLine = `> - ${occupancy.question}`;
  const values = (body: string) =>
    Object.fromEntries(
      extractInformationAgentFacts(body).map((fact) => [fact.factKey, fact.proposedValue.value]),
    );

  it("sous sa question, sans chevron (Gmail, Thunderbird)", () => {
    const quote = answerAfter(quoted(DELIVERED, "> ", 400), occupancyLine, "Le bien est loué.");
    const body = clean(
      `Mes réponses ci-dessous.\n\nEnvoyé de mon iPhone\n\n${GMAIL_HEADER}\n${quote}`,
    );
    expect(body).toBe(
      "Mes réponses ci-dessous.\n\n[Sous notre question : Occupation]\nLe bien est loué.\n\nEnvoyé de mon iPhone",
    );
    expect(values(body)).toEqual({ occupancy_status: "rented" });
  });

  it("dans le texte cité par Outlook, sur la même ligne ou la suivante", () => {
    const quote = DELIVERED.replace(
      occupancy.question,
      () => `${occupancy.question} Le bien est loué.`,
    ).replace(composition.question, () => `${composition.question}\nLa maison compte 5 pièces.`);
    const body = clean(`Voir ci-dessous\n--\nMaître Fictel\n\n${OUTLOOK_HEADER}\n\n${quote}`);
    expect(values(body)).toEqual({ occupancy_status: "rented", rooms_count: 5 });
    expect(replyTextForExtraction(body)).toContain("[Sous notre question : Composition]");
    expect(replyTextForExtraction(body)).not.toContain("Maître Fictel");
  });

  it("dans un message HTML, à l'intérieur ou entre deux citations", () => {
    const split = DELIVERED_HTML.replace(
      /(libre, occupé ou loué \?<\/li>)/u,
      "$1</ul></blockquote><div>Le bien est loué.</div><blockquote><ul>",
    );
    expect(split).not.toBe(DELIVERED_HTML);
    const html = `<div dir="ltr">Voir ci-dessous.</div><div class="gmail_quote"><div class="gmail_attr">${GMAIL_HEADER.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</div><blockquote class="gmail_quote">${split}</blockquote></div>`;
    expect(values(clean(null, html))).toEqual({ occupancy_status: "rented" });
    const inside = DELIVERED_HTML.replace(
      "libre, occupé ou loué ?",
      "libre, occupé ou loué ? <span>Le bien est loué.</span>",
    );
    expect(
      values(clean("", `<div>Voir.</div><blockquote type="cite">${inside}</blockquote>`)),
    ).toEqual({ occupancy_status: "rented" });
  });

  it("sous la citation", () => {
    const body = clean(`${GMAIL_HEADER}\n${quoted(DELIVERED)}\n\nLe bien est loué.\nMaître Fictel`);
    expect(body).toBe("Le bien est loué.\nMaître Fictel");
  });

  it("une demande de ne pas publier ou de ne plus écrire, dans la citation, compte toujours", () => {
    const refusal = clean(
      `Voir ci-dessous.\n\n${GMAIL_HEADER}\n${answerAfter(quoted(DELIVERED, "> ", 400), occupancyLine, "Le bien est loué, merci de ne pas publier.")}`,
    );
    expect(mentionsDoNotPublish(refusal)).toBe(true);
    expect(detectPossibleInformationAgentContactOptOut(refusal)).toBe(true);
    const stop = clean(
      `${GMAIL_HEADER}\n${answerAfter(quoted(DELIVERED, "> ", 400), occupancyLine, "> Ne m'écrivez plus.")}`,
    );
    expect(detectInformationAgentContactOptOut(stop)).toBe(true);
  });

  it("notre pied légal cité ne vaut ni opposition ni refus de publier", () => {
    const body = clean(`Le bien est loué.\n\n${OUTLOOK_HEADER}\n\n${DELIVERED}`);
    expect(detectPossibleInformationAgentContactOptOut(body)).toBe(false);
    expect(mentionsDoNotPublish(body)).toBe(false);
  });

  it("question recopiée sans chevron", () => {
    const body = clean(`Bonjour,\n\n${surface.question}\n62,40 m² Carrez\n\nCordialement`);
    expect(body).toContain("[Sous notre question : Surface]\n62,40 m² Carrez");
    expect(values(body)).not.toHaveProperty("land_surface_m2");
  });
});

describe("une phrase à nous n'est retirée que dans notre message cité", () => {
  const review = (text: string | null, html: string | null = null) =>
    reviewReceivedReply({
      ...cleanInboundReply(text, html, SENT),
      subject: "Re: vérification",
      sender: "recipient",
      outsiderUnread: false,
      senderAuthentication: { status: "pass", dkim: "pass", dmarc: "pass" } as never,
    });
  const ANSWER = "La surface habitable de la maison est de 84 m².";
  const inOutlook = (message: string) => `${ANSWER}\n\n${OUTLOOK_HEADER}\n\n${message}`;
  const edited = (from: string, to: string) => {
    expect(DELIVERED).toContain(from);
    return inOutlook(DELIVERED.replace(from, () => to));
  };

  it.each([
    ["seul", "Ne plus être contacté."],
    [
      "avant la citation",
      `Bonjour,\n\nNe plus être contacté\n\nMe Fictel\n\n${GMAIL_HEADER}\n${quoted(DELIVERED)}`,
    ],
    ["sous la citation", `${GMAIL_HEADER}\n${quoted(DELIVERED)}\n\nNe plus être contacté`],
    [
      "sous une question",
      inOutlook(answerAfter(DELIVERED, visit.question, "Ne plus être contacté")),
    ],
  ])("le libellé de notre lien recopié est une opposition : %s", (_label, text) => {
    expect(detectInformationAgentContactOptOut(clean(text))).toBe(true);
  });

  it("le libellé écrit juste au-dessus de notre message cité, sans en-tête, est une opposition", () => {
    const label = "Ne plus être contacté";
    for (const body of [
      clean(null, `<div>${label}</div><hr>${DELIVERED_HTML}`),
      clean(null, `<div>${label}</div><hr>${DELIVERED_HTML}<hr>${DELIVERED_HTML}`),
      clean(`${label}\n\n${DELIVERED}`),
    ]) {
      expect(detectInformationAgentContactOptOut(body)).toBe(true);
    }
  });

  it.each([
    ...["law_firm", "notary_office", "state_service", "unknown"].map((structureAddress) => ({
      structureAddress,
    })),
    ...[
      "admin_entry",
      "official_directory",
      "firm_website",
      "other_listing",
      "court_registry_fallback",
    ].map((sourceKind) => ({ sourceKind })),
  ])("le haut de notre message cité sans en-tête reste le nôtre : %o", (origin) => {
    const { html } = buildInformationRequestParts({
      subject: "Vérification",
      bodyText: SENT,
      replyTo: "reponse@exemple.test",
      caseReference: "IJ-0001",
      contributionUrl: "https://immojudis.example/contribuer/mission#jeton",
      legalFooter: {
        ...FOOTER,
        addressOrigin: informationAgentAddressOrigin({
          sourceName: "Licitor",
          sourceUrl: "https://annonces.example/a/1.html",
          observedAt: "2026-10-14",
          ...(origin as object),
        }).text,
      },
    });
    for (const quote of [html, `${html}<hr>${html}`]) {
      expect(clean(null, `<div>${ANSWER}</div><hr>${quote}`)).toBe(ANSWER);
      expect(clean(null, `<hr>${quote}<div>${ANSWER}</div>`)).toBe(ANSWER);
    }
  });

  it.each([
    "Je souhaite ne plus être sollicité.",
    "Merci de ne plus être contacté à cette adresse.",
    "Vous ne nous solliciterez plus.",
  ])("variante : %s", (text) => {
    expect(detectInformationAgentContactOptOut(clean(text))).toBe(true);
  });

  it("une phrase du pied recopiée puis complétée reste au professionnel", () => {
    const text = `${ANSWER}\nVous pouvez demander le retrait d'une information à tout moment : je demande ce retrait.`;
    expect(clean(`${text}\n\n${GMAIL_HEADER}\n${quoted(DELIVERED)}`)).toBe(text);
    expect(review(text).unreadReason).toBe("possible_opposition");
  });

  it.each([
    ["Date : mardi 5 janvier 2027 à 14 h, sur place.", null],
    ["Pièces jointes : confidentielles, ne pas publier.", "possible_opposition"],
    ["Objet : je m'oppose à la publication.", "possible_opposition"],
    ["De : 14 h à 16 h le 5 janvier 2027.", null],
  ])("sous une question, « %s » est une réponse, pas un en-tête", (answer, unreadReason) => {
    const text = inOutlook(answerAfter(DELIVERED, visit.question, answer));
    expect(clean(text)).toContain(`[Sous notre question : Visites]\n${answer}`);
    expect(review(text).unreadReason).toBe(unreadReason);
  });

  it("un report écrit sous une question, derrière « Date : », est signalé", () => {
    const answer = "Date : la vente est reportée au 18 mars 2027.";
    const text = inOutlook(answerAfter(DELIVERED, visit.question, answer));
    expect(review(text)).toEqual({ unreadReason: null, readingReason: "sale_status_change" });
  });

  it("l'historique d'un tiers entre deux copies de notre message n'est jamais une réponse", () => {
    const colleague =
      "De : Jean Fictel <jean@cabinet.example>\nEnvoyé : mercredi 7 novembre 2026 09:00\nÀ : Léa Test <lea@cabinet.example>\nObjet : TR: vérification\n\nLa surface habitable est de 91 m².";
    const copy = `${OUTLOOK_HEADER}\n\n${DELIVERED}`;
    for (const text of [
      `Voici.\n\n${copy}\n\n${colleague}\n\n${copy}`,
      `Voici.\n\n${copy}\n\n${colleague}`,
    ]) {
      expect(clean(text)).toBe(`Voici.\n\n${colleague}`);
      expect(replyTextForExtraction(clean(text))).toBe("Voici.");
    }
  });

  it.each([
    [
      "demander le retrait à tout moment.",
      "demander le retrait à tout moment. => NON",
      "text_in_own_message",
    ],
    [
      "Certaines informations de votre réponse peuvent être reprises",
      "AUCUNE information de ma réponse ne peut être reprise",
      "text_in_own_message",
    ],
    ["Mise à prix annoncée : 60 000 €", "Mise à prix annoncée : 45 000 €", "text_in_own_message"],
    [
      "Tribunal judiciaire de Valmont.",
      "Tribunal judiciaire de Valmont (vente annulée).",
      "sale_status_change",
    ],
  ])("« %s » modifié : lu, jamais publié seul", (from, to, readingReason) => {
    expect(review(edited(from, to))).toEqual({ unreadReason: null, readingReason });
  });

  it("une opposition glissée dans une partie variable de notre pied est gardée", () => {
    const text = edited(
      "Responsable de traitement : Exemple Éditions SAS",
      "Responsable de traitement : je m'oppose à ce traitement, Exemple Éditions SAS",
    );
    expect(detectInformationAgentContactOptOut(clean(text))).toBe(true);
  });

  it("un refus présent dans la seule version HTML compte", () => {
    expect(review(ANSWER, `<p>${ANSWER}</p><p>Merci de ne rien publier.</p>`).unreadReason).toBe(
      "possible_opposition",
    );
    expect(review(ANSWER, `<p>${ANSWER}</p><p>La vente est annulée.</p>`).readingReason).toBe(
      "sale_status_change",
    );
    expect(review(ANSWER, `<p>${ANSWER}</p>`)).toEqual({ unreadReason: null, readingReason: null });
  });

  it.each(["1)", "1/", "1."])("question recopiée après « %s »", (number) => {
    const body = clean(`Bonjour,\n\n${number} ${occupancy.question}\nOccupé.`);
    expect(body).toBe("Bonjour,\n\n[Sous notre question : Occupation]\nOccupé.");
  });
});

describe("texte long ou hostile", () => {
  let hostile = "";
  beforeAll(() => {
    hostile = "Ne plus être contacté : ".repeat(2_500);
  });
  it("reste borné en temps", () => {
    const start = performance.now();
    clean(hostile);
    clean(`<blockquote>${hostile}</blockquote>`, `<blockquote>${hostile}</blockquote>`);
    clean(`${OUTLOOK_HEADER}\n\n${DELIVERED}\n${"de:a@".repeat(12_000)}`);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe("tout ce que le professionnel écrit est gardé", () => {
  const GMAIL_CUT = GMAIL_HEADER.replace("Immojudis <", "Immojudis\n<");
  const LINES = [
    "Le cabinet s'oppose à toute publication de ces éléments.",
    "Le tout est confidentiel, à ne pas publier.",
    "Le dossier est clos : la vente est annulée.",
    "Le 14 janvier la vente n'aura pas lieu.",
    "On ne publie rien.",
    "Le bien est loué.",
    "Date : la vente est annulée",
    "De : Me Fictel, confidentiel",
    "Objet : retrait",
    "Mise à prix : 45 000 €",
    "Audience annoncée : 21 janvier 2027",
    "Vente concernée : ce n'est pas la bonne",
    "Répondre est facultatif, je ne réponds pas.",
    "- ne pas publier",
    "1. Occupé",
    "Surface habitable : 84 m²",
    "Ne plus être contacté",
    "STOP",
    "NON",
    "Merci.",
  ];
  const html = (lines: string[], tag: string) =>
    lines.map((line) => `<${tag}>${line}</${tag}>`).join("");
  type Layout = (lines: string[], separator: string) => [string | null, string | null];
  const LAYOUTS: Record<string, Layout> = {
    gmail: (r, s) => [`${r.join(s)}\n\n${GMAIL_HEADER}\n${quoted(DELIVERED)}`, null],
    "gmail, sans ligne vide": (r, s) => [
      `${r.join(s)}\n${GMAIL_HEADER}\n${quoted(DELIVERED)}`,
      null,
    ],
    "gmail, en-tête coupé": (r, s) => [`${r.join(s)}\n${GMAIL_CUT}\n${quoted(DELIVERED)}`, null],
    apple: (r, s) => [`${r.join(s)}\n\n> ${GMAIL_HEADER}\n>\n${quoted(DELIVERED)}`, null],
    outlook: (r, s) => [`${r.join(s)}\n\n${OUTLOOK_HEADER}\n\n${DELIVERED}`, null],
    "outlook, sans ligne vide": (r, s) => [`${r.join(s)}\n${OUTLOOK_HEADER}\n\n${DELIVERED}`, null],
    "message d'origine": (r, s) => [
      `${r.join(s)}\n\n-----Message d'origine-----\n${OUTLOOK_HEADER}\n\n${DELIVERED}`,
      null,
    ],
    "sous la citation": (r, s) => [`${GMAIL_HEADER}\n${quoted(DELIVERED)}\n\n${r.join(s)}`, null],
    "sans en-tête": (r, s) => [`${r.join(s)}\n\n${DELIVERED}`, null],
    "html gmail": (r) => [
      null,
      `${html(r, "div")}<br><div class="gmail_quote">${html([GMAIL_HEADER.replace(/<|>/gu, "")], "div")}<blockquote>${DELIVERED_HTML}</blockquote></div>`,
    ],
    "html outlook": (r) => [
      null,
      `${html(r, "p")}<div><p>${OUTLOOK_HEADER.replace(/<|>/gu, "").replaceAll("\n", "<br>")}</p></div>${DELIVERED_HTML}`,
    ],
    "sous une question": (r) => [
      `Voir.\n\n${OUTLOOK_HEADER}\n\n${answerAfter(DELIVERED, visit.question, r.join("\n"))}`,
      null,
    ],
  };
  const words = (value: string) => (value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");

  it("tirage fixe de réponses, dans toutes les mises en page", () => {
    // Suite pseudo-aléatoire à graine constante : le même tirage à chaque passage.
    let seed = 7;
    const pick = <T>(items: readonly T[]): T => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return items[(seed >> 8) % items.length]!;
    };
    const lost = new Set<string>();
    for (let round = 0; round < 40; round += 1) {
      for (const [name, layout] of Object.entries(LAYOUTS)) {
        const reply = Array.from({ length: pick([1, 2, 3, 4]) }, () => pick(LINES));
        const [text, body] = layout(reply, pick(["\n", "\n\n"]));
        const { bodyText, receivedText } = cleanInboundReply(text, body, SENT);
        const kept = words(`${bodyText}\n${receivedText}`);
        for (const line of reply) {
          if (!kept.includes(words(line))) lost.add(`${name} : ${line} (${reply.join(" / ")})`);
        }
      }
    }
    expect([...lost]).toEqual([]);
  });

  it.each([
    "Le cabinet s'oppose à toute publication de ces éléments.",
    "Le tout est confidentiel, à ne pas publier.",
    "Le dossier est clos : la vente est annulée.",
  ])("juste au-dessus de l'en-tête, entier ou coupé : « %s »", (line) => {
    for (const header of [GMAIL_HEADER, GMAIL_CUT]) {
      for (const gap of ["\n", "\n\n"]) {
        expect(clean(`Bonjour,${gap}${line}${gap}${header}\n${quoted(DELIVERED)}`)).toBe(
          `Bonjour,${gap}${line}`,
        );
      }
      // Notre message inconnu : la phrase reste lue aussi, l'historique non.
      expect(replyTextForExtraction(`Bonjour,\n${line}\n${header}\n> Bonjour`)).toBe(
        `Bonjour,\n${line}`,
      );
    }
  });

  it.each(["Objet : retrait de la fiche", "Date : la vente est annulée", "De : Me Fictel"])(
    "champ écrit au-dessus d'un en-tête Outlook : « %s »",
    (line) => {
      expect(clean(`Bonjour,\n\n${line}\n${OUTLOOK_HEADER}\n\n${DELIVERED}`)).toContain(line);
      expect(replyTextForExtraction(`Bonjour,\n${line}\n${OUTLOOK_HEADER}\n\nTexte cité`)).toBe(
        `Bonjour,\n${line}`,
      );
    },
  );
});
