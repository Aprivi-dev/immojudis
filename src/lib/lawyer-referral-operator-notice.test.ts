import { beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn());
vi.mock("@/lib/send-tracked-email", () => ({ sendTrackedEmail: send }));

import {
  buildLawyerReferralOperatorMessage,
  notifyLawyerReferralReceived,
} from "./lawyer-referral-operator-notice";

const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
const FACTS = {
  saleTitle: "Appartement à Bordeaux",
  tribunal: "Tribunal judiciaire de Bordeaux",
  saleDate: "2027-01-14",
  lawyerProposed: true,
};
const ENV = {
  RESEND_API_KEY: "re_test",
  ALERT_EMAIL_FROM: "Immojudis <alertes@immojudis.test>",
  SITE_URL: "https://immojudis.test",
  OPERATIONS_ALERT_EMAIL_TO: "un@immojudis.test, deux@immojudis.test",
};
const envelope = { from: "a@immojudis.test", to: "b@immojudis.test", appUrl: ENV.SITE_URL };

beforeEach(() => {
  send.mockReset().mockResolvedValue({ id: "email-1" });
});

describe("email à l'exploitation pour une demande de mise en relation", () => {
  it("donne la vente, l'état de la demande et le lien vers l'écran Avocats", () => {
    const message = buildLawyerReferralOperatorMessage(FACTS, envelope);
    expect(message.subject).toBe("[Immojudis] Nouvelle demande de mise en relation");
    expect(message.replyTo).toBeNull();
    expect(message.text).toBe(
      [
        "Nouvelle demande de mise en relation",
        "",
        "Un acheteur demande à être mis en relation avec un avocat.",
        "",
        "Vente : Appartement à Bordeaux",
        "Tribunal : Tribunal judiciaire de Bordeaux",
        "Date de la vente : 14 janvier 2027",
        "À faire : un avocat est proposé, il reste à lui envoyer la demande",
        "",
        "Ouvrir l’écran Avocats : https://immojudis.test/admin/lawyers",
        "",
        "Les coordonnées de l’acheteur et le nom de l’avocat ne sont pas repris ici : ils se lisent dans l’écran Avocats.",
      ].join("\n"),
    );
    expect(message.html).toContain("https://immojudis.test/admin/lawyers");
  });

  it("dit qu'une demande sans avocat est à traiter à la main, et ce qui manque sur la vente", () => {
    const { text } = buildLawyerReferralOperatorMessage(
      { ...FACTS, tribunal: null, saleDate: null, lawyerProposed: false },
      envelope,
    );
    expect(text).toContain(
      "À faire : aucun avocat n’est proposé, la demande est à traiter à la main",
    );
    expect(text).toContain("Tribunal : à préciser");
    expect(text).toContain("Date de la vente : à préciser");
  });

  it("échappe le titre de la vente dans le HTML", () => {
    const { html } = buildLawyerReferralOperatorMessage(
      { ...FACTS, saleTitle: "<b>Maison</b>" },
      envelope,
    );
    expect(html).not.toContain("<b>Maison</b>");
  });

  it("part à chaque adresse réglée, avec une clé par demande et destinataire", async () => {
    await notifyLawyerReferralReceived(REQUEST_ID, FACTS, ENV);
    expect(send.mock.calls.map(([input]) => [input.message.to, input.idempotencyKey])).toEqual([
      ["un@immojudis.test", `lawyer-referral-operator-${REQUEST_ID}-un@immojudis.test`],
      ["deux@immojudis.test", `lawyer-referral-operator-${REQUEST_ID}-deux@immojudis.test`],
    ]);
    expect(send.mock.calls[0][0]).toMatchObject({
      category: "operations",
      templateKey: "lawyer_referral_operator",
    });
  });

  it("n'envoie rien et ne dit rien sans adresse réglée", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await notifyLawyerReferralReceived(REQUEST_ID, FACTS, {
      ...ENV,
      OPERATIONS_ALERT_EMAIL_TO: undefined,
    });
    expect(send).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("un échec est journalisé par son code seul et n'arrête pas les autres destinataires", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    send.mockRejectedValueOnce(new Error("refus pour un@immojudis.test"));
    await expect(notifyLawyerReferralReceived(REQUEST_ID, FACTS, ENV)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(2);
    expect(error.mock.calls).toEqual([
      [JSON.stringify({ scope: "lawyer-referral-operator-notice", code: "Error" })],
    ]);
    error.mockRestore();
  });
});
