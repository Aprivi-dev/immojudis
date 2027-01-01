import { describe, expect, it } from "vitest";
import { buildThankYouParts } from "../../../emails/information-request-thank-you";
import { buildThankYouMessage } from "@/lib/information-agent/thank-you-message";
import { DELIVERED, GMAIL_HEADER, OUTLOOK_HEADER, quoted, SENT } from "./delivered-message.fixture";
import {
  detectInformationAgentContactOptOut,
  detectPossibleInformationAgentContactOptOut,
} from "./reply-intent";
import { reviewReceivedReply } from "./reception-review";
import { cleanInboundReply } from "./text";

const MESSAGE = buildThankYouMessage({
  requestSubject: "Maison à Valmont : vérification de l’annonce",
  requestSentAt: "2026-11-06T09:00:00Z",
  recipientName: "Maître Fictel",
  saleSnapshot: { title: "Maison", city: "Valmont-sur-Exemple" },
})!;
const { text: THANKS, html: THANKS_HTML } = buildThankYouParts({
  message: MESSAGE,
  footer: {
    controllerName: "Exemple Éditions SAS",
    controllerAddress: "1 rue de l’Exemple, 99000 Exempleville",
    contactEmail: "contact@editeur.example",
    privacyUrl: "https://immojudis.example/privacy",
    optOutUrl: "https://immojudis.example/api/information-agent/opt-out?e=x&t=0123456789abcdef",
  },
});

const read = (text: string | null, html: string | null = null) => {
  const reply = cleanInboundReply(text, html, SENT, MESSAGE.bodyText);
  return {
    ...reply,
    optOut: detectInformationAgentContactOptOut(reply.bodyText),
    ...reviewReceivedReply({
      ...reply,
      subject: `Re: ${MESSAGE.subject}`,
      sender: "recipient",
      outsiderUnread: false,
      senderAuthentication: { status: "pass", dkim: "pass", dmarc: "pass" } as never,
    }),
  };
};
const ANSWER = "Bonjour,\n\nLa surface habitable de la maison est de 84 m².\n\nMe Fictel";
const QUOTES: Array<[string, (above: string) => [string | null, string | null]]> = [
  ["Gmail", (above) => [`${above}\n\n${GMAIL_HEADER}\n${quoted(THANKS)}`, null]],
  ["Outlook", (above) => [`${above}\n\n${OUTLOOK_HEADER}\n\n${THANKS}`, null]],
  [
    "HTML seul",
    (above) => [
      null,
      `<div>${above.replaceAll("\n", "<br>")}</div><div class="gmail_quote"><div>${GMAIL_HEADER.replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</div><blockquote>${THANKS_HTML}</blockquote></div>`,
    ],
  ],
];

describe.each(QUOTES)("remerciement cité dans une réponse : %s", (_label, quoting) => {
  it("est le nôtre : la réponse est lue normalement, sans opposition", () => {
    const reply = read(...quoting(ANSWER));
    expect(reply.bodyText).toBe(ANSWER);
    expect(reply.receivedText).not.toMatch(/Ne plus être contacté|remercie/);
    expect(reply).toMatchObject({ optOut: false, unreadReason: null, readingReason: null });
  });

  it.each([
    "Ne plus être contacté",
    "Merci de ne plus me contacter.",
    "STOP",
    "Bonjour,\n\nNe plus être contacté\n\nMe Fictel",
  ])("une vraie opposition écrite au-dessus compte : %s", (above) => {
    expect(read(...quoting(above)).optOut).toBe(true);
  });

  it("une demande de retrait écrite au-dessus va en relecture", () => {
    expect(read(...quoting("Retirez ces informations de votre fiche.")).unreadReason).toBe(
      "possible_opposition",
    );
  });
});

describe("remerciement cité, autres cas", () => {
  it("une opposition écrite sous la citation compte", () => {
    const reply = read(`${GMAIL_HEADER}\n${quoted(THANKS)}\n\nNe plus être contacté`);
    expect(reply.optOut).toBe(true);
  });

  it("une réponse à la demande d'origine est lue comme sans le remerciement", () => {
    for (const received of [
      `${ANSWER}\n\n${GMAIL_HEADER}\n${quoted(DELIVERED)}`,
      `Ne plus être contacté\n\n${GMAIL_HEADER}\n${quoted(DELIVERED)}`,
      ANSWER,
      "Merci d’avoir pris le temps de nous répondre.",
    ]) {
      expect(cleanInboundReply(received, null, SENT, MESSAGE.bodyText)).toEqual(
        cleanInboundReply(received, null, SENT),
      );
    }
  });

  it("les deux messages cités l'un après l'autre sont retirés", () => {
    const reply = read(
      `${ANSWER}\n\n${GMAIL_HEADER}\n${quoted(THANKS)}\n\n${GMAIL_HEADER}\n${quoted(DELIVERED)}`,
    );
    expect(reply.optOut).toBe(false);
    expect(detectPossibleInformationAgentContactOptOut(reply.receivedText)).toBe(false);
    expect(reply.bodyText).toBe(ANSWER);
  });
});
