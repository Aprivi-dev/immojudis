import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { verifyUnsubscribeToken } from "@/lib/email-unsubscribe-token";
import { buildSaleCompletionMessage, type CompletedSale } from "./sale-completion-emails";

const now = new Date("2027-01-03T10:30:00Z");
const env = { SUPABASE_SERVICE_ROLE_KEY: "service-role-test-key" };
const userId = "7d335032-e935-4550-9347-ed22b0f63449";
const house: CompletedSale = {
  path: "/sales/a",
  propertyType: "house",
  city: "Lens",
  tribunalName: "Tribunal judiciaire de Béthune",
  tribunalCity: "Béthune",
  kinds: ["surface", "piece", "proces_verbal"],
};
const flat: CompletedSale = {
  ...house,
  path: "/sales/b",
  propertyType: "apartment",
  city: "Arras",
  kinds: ["occupation"],
};
const build = (sales: CompletedSale[], internal = false) =>
  buildSaleCompletionMessage({
    userId,
    sales,
    recipientEmail: "a@example.test",
    from: "Immojudis <ne-pas-repondre@immojudis.test>",
    appUrl: "https://immojudis.test",
    internal,
    now,
    env,
  });

describe("buildSaleCompletionMessage", () => {
  it("nomme la vente et les types d'information arrivés, avec le lien de sa fiche", () => {
    const message = build([house]);
    expect(message.subject).toBe("Fiche complétée : Maison à Lens");
    for (const body of [message.text, message.html]) {
      expect(body).toContain("surface, procès-verbal");
      expect(body).toContain("https://immojudis.test/sales/a");
      expect(body).toContain("Béthune");
    }
  });

  it("regroupe deux ventes dans un seul message", () => {
    const message = build([house, flat]);
    expect(message.subject).toBe("2 fiches complétées");
    expect(message.text).toContain("Maison à Lens");
    expect(message.text).toContain("Appartement à Arras");
  });

  it("reste un message de service : ni prix, ni offre, ni autre déblocage", () => {
    const { text, subject } = build([house, flat]);
    expect(`${subject} ${text}`).not.toMatch(/€|euro|offre|abonne|achet|Analyse|débloquez/i);
  });

  it("porte un lien d'arrêt en un clic de sa seule portée, et aucune adresse de réponse", () => {
    const message = build([house]);
    const token = new URL(message.unsubscribeUrl).searchParams.get("token");
    expect(verifyUnsubscribeToken(token, { now, env })).toMatchObject({
      userId,
      scope: { kind: "sale-completions" },
    });
    expect(message).toMatchObject({ oneClickUnsubscribe: true, replyTo: null });
    expect(message.text).toContain(message.unsubscribeUrl);
  });

  it("signale l'exemple des administrateurs dans l'objet", () => {
    expect(build([house], true).subject).toMatch(/^\[Test interne\] /);
  });
});
