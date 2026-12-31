import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
      }),
    }),
  },
}));

import { buildInformationRequestParts } from "../../../emails/information-request";
import { getPublishedInformationAgentEmailTemplate } from "@/lib/admin-information-agent-email-template";
import { assertNoInformationAgentCommercialMention } from "@/lib/information-agent-commercial-guard";
import { informationAgentLegalFooterSections } from "@/lib/information-agent-compliance";
import { FOOTER, quoted } from "@/lib/information-agent-inbound/delivered-message.fixture";
import { removeOwnMessage } from "@/lib/information-agent-inbound/own-message";
import {
  INFORMATION_AGENT_EMAIL_TEMPLATE_REVISION,
  informationAgentEmailTemplateContentSchema,
} from "@/lib/information-agent-email-template";
import { buildInformationRequestDraft, questionFirstLines } from "@/lib/information-agent/draft";
import {
  questionFirstLayout,
  questionFirstTemplate,
  type QuestionFirstLayout,
  QUESTION_FIRST_EMAIL_TEMPLATE,
  QUESTION_FIRST_METADATA,
  QUESTION_FIRST_TEMPLATE_REVISION,
} from "@/lib/information-agent/question-first-message";

const APP = "https://immojudis.example";
const NO_PIECES_FOOTER =
  "Inutile de nous transmettre des pièces : nous indiquer où les consulter suffit.";
const LINK = `${APP}/contribuer/mission#jeton`;
const sale = {
  id: "sale-1",
  title: "Maison",
  property_type: "house",
  address: "8 rue du Témoin",
  postal_code: "99100",
  city: "Valmont-sur-Exemple",
  tribunal: "Tribunal judiciaire de Valmont-sur-Exemple",
  sale_date: "2027-01-14T13:00:00.000Z",
  starting_price_eur: 60_000,
} as never;

type QuestionKeys = Parameters<typeof questionFirstLines>[0];
const draftFor = (questionKeys: QuestionKeys) =>
  buildInformationRequestDraft({
    sale,
    recipientName: "Maître Aurore Fictel",
    questionKeys,
    questionLines: questionFirstLines(questionKeys),
    template: questionFirstTemplate(questionKeys),
  });
const draft = draftFor(["surface", "occupancy"]);
const usualDraft = buildInformationRequestDraft({
  sale,
  recipientName: "Maître Aurore Fictel",
  questionKeys: ["surface", "documents"],
});
const send = (
  message: typeof draft,
  questionFirst: QuestionFirstLayout | null,
  legalFooter = FOOTER,
) =>
  buildInformationRequestParts({
    ...message,
    replyTo: "enquete+0000@reponses.example",
    caseReference: "IJ-0001",
    appUrl: APP,
    contributionUrl: LINK,
    legalFooter,
    questionFirst,
  });
const render = (questionKeys: QuestionKeys = ["surface", "occupancy"], legalFooter = FOOTER) =>
  send(
    draftFor(questionKeys),
    questionFirstLayout({ metadata: QUESTION_FIRST_METADATA, question_keys: questionKeys }),
    legalFooter,
  );
const usual = () => send(usualDraft, null);

afterEach(() => vi.unstubAllEnvs());

describe("message « question en tête »", () => {
  it.each([undefined, "", "1", "TRUE"])("reste fermé avec le réglage %s", async (value) => {
    vi.stubEnv("INFORMATION_AGENT_QUESTION_FIRST_ENABLED", value);
    const template = await getPublishedInformationAgentEmailTemplate();
    expect(template.revision).toBe(INFORMATION_AGENT_EMAIL_TEMPLATE_REVISION);
    expect(template.questionFirst).toBeUndefined();
  });

  it("ouvert, remplace le modèle des professionnels sous sa propre révision", async () => {
    vi.stubEnv("INFORMATION_AGENT_QUESTION_FIRST_ENABLED", "true");
    expect(await getPublishedInformationAgentEmailTemplate()).toEqual({
      id: null,
      revision: QUESTION_FIRST_TEMPLATE_REVISION,
      content: QUESTION_FIRST_EMAIL_TEMPLATE,
      questionFirst: true,
    });
    expect(
      informationAgentEmailTemplateContentSchema.safeParse(QUESTION_FIRST_EMAIL_TEMPLATE),
    ).toMatchObject({ success: true });
  });

  it("la forme se lit sur la mission, pas sur le réglage", () => {
    const layout = (metadata: unknown, ...question_keys: string[]) =>
      questionFirstLayout({ metadata, question_keys });
    expect(layout(QUESTION_FIRST_METADATA, "surface")).toEqual({ asksDocuments: false });
    expect(layout(QUESTION_FIRST_METADATA, "surface", "documents")).toEqual({
      asksDocuments: true,
    });
    expect(layout({}, "documents")).toBeNull();
    expect(layout(null)).toBeNull();
  });

  it("nomme la ville et les sujets dans l'objet, jamais l'audience", () => {
    expect(draft.subject).toBe(
      "Immojudis – surface et occupation, vente immobilière, 99100 Valmont-sur-Exemple",
    );
  });

  it("suit l'ordre fixé : qui et quelle vente, questions et lien, mentions, opposition, pied entier", () => {
    const { text, html } = render();
    const order = [
      "Immojudis, site privé d’information ; nous n’agissons pas au nom d’un tribunal.",
      "Vente concernée : ",
      "- Pouvez-vous confirmer séparément la surface",
      "libre, occupé ou loué ?",
      LINK,
      "Répondre est facultatif.",
      "votre secret professionnel prime",
      "outil d’IA et sans relecture préalable",
      "toujours relue par notre équipe avant publication",
      FOOTER.addressOrigin,
      "L’équipe Immojudis",
      `Ne plus être contacté : ${FOOTER.optOutUrl}`,
      "Référence de suivi",
      ...informationAgentLegalFooterSections(FOOTER).map((section) => section.text),
    ];
    let position = -1;
    for (const part of order) {
      const next = text.indexOf(part, position + 1);
      expect(next, part).toBeGreaterThan(position);
      position = next;
    }
    expect(html).toContain("le formulaire de cette vente");
  });

  it("garde le pied de l'autre message, mot pour mot", () => {
    const footer = (text: string) => text.slice(text.indexOf("Ne plus être contacté :"));
    expect(footer(render().text)).toBe(footer(usual().text));
    // Demande des pièces : seule la dernière ligne, qui la contredirait, disparaît.
    expect(`${footer(render(["surface", "documents"]).text)}\n${NO_PIECES_FOOTER}`).toBe(
      footer(usual().text),
    );
  });

  it("dit « inutile de joindre des pièces » sauf quand la demande porte sur elles", () => {
    const { text, html } = render(["surface", "documents"]);
    expect(text).toContain(
      "- Où le cahier des conditions de vente et ses annexes peuvent-ils être consultés ? Un lien suffit. S’ils sont librement remis aux candidats acquéreurs, vous pouvez aussi les joindre à votre réponse.\n",
    );
    expect(text).toContain("votre secret professionnel prime sur notre demande.\n");
    expect(text + html).not.toContain("Inutile de");
    const other = render(["surface", "occupancy"]);
    expect(other.text).toContain("prime sur notre demande. Inutile de joindre des pièces.\n");
    for (const part of [other.html, other.text]) expect(part).toContain(NO_PIECES_FOOTER);
  });

  // L'empreinte approuvée du pilote ne couvre que le modèle : ce rendu fige aussi les questions, la phrase du lien et
  // le pied. Un écart ici change ce que reçoivent les avocats : le faire relire avant `vitest -u`.
  it.each([
    ["message habituel", usual],
    ["question en tête, sans les pièces", () => render(["surface", "occupancy"])],
    ["question en tête, avec les pièces", () => render(["surface", "documents"])],
  ])("rendu complet : %s", (_name, rendered) => {
    const { text, html } = rendered();
    expect(text).toMatchSnapshot("texte");
    expect(html).toMatchSnapshot("html");
  });

  it("ne contient aucune mention commerciale", () => {
    const optOutUrl = `${APP}/api/information-agent/opt-out?e=x&t=0`;
    const { html, text } = render(["documents", "visit"], { ...FOOTER, optOutUrl });
    expect(() =>
      assertNoInformationAgentCommercialMention(`${draft.subject}\n${html}\n${text}`, {
        appOrigin: APP,
        allowedUrls: [FOOTER.addressOriginUrl, "https://annonces.example/a/1.html"],
        ignore: [FOOTER.saleReference],
      }),
    ).not.toThrow();
  });

  it("une fois cité, seul le texte du professionnel reste à lire", () => {
    const reply = quoted(render().text).replace(/(occupé ou loué \?|loué \?)\n/u, "$1\nLibre.\n");
    const read = removeOwnMessage(`Bonjour,\n\n${reply}`, draft.bodyText, (value) => value.length);
    expect(read).toContain("Libre.");
    expect(read).toContain("Occupation");
    expect(read).not.toMatch(/formulaire|facultatif|contacté|secret/u);
  });

  it("une réponse sous la question des pièces est lue sous cette question, sans nos phrases", () => {
    const link = "https://cabinet.example/cahier";
    const reply = quoted(render(["surface", "documents"]).text).replace(
      /(à\s+(?:> )?votre\s+(?:> )?réponse\.)\n/u,
      `$1\n${link}\n`,
    );
    expect(reply).toContain(link);
    const read = removeOwnMessage(
      `Bonjour,\n\n${reply}`,
      draftFor(["surface", "documents"]).bodyText,
      (value) => value.length,
    );
    expect(read).toBe(`Bonjour,\n\n[Sous notre question : Pièces du dossier]\n${link}`);
  });
});
