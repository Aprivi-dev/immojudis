import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc } }));

import { confirmInformationAgentSend } from "@/lib/information-agent-inbound/send-confirmation";
import { informationAgentCaseTag } from "@/lib/information-agent/send-confirmation";

const CASE_ID = "33333333-3333-4333-8333-333333333333";
const ENV = { INFORMATION_AGENT_EMAIL_FROM: "Assistant Immojudis <agent@immojudis.test>" };
const tag = informationAgentCaseTag(CASE_ID);

const event = (type: string, data: Record<string, unknown> = {}) =>
  ({
    type,
    created_at: "2027-01-01T10:05:00.000Z",
    data: {
      email_id: "email-1",
      created_at: "2027-01-01T10:00:00.000Z",
      from: "Assistant Immojudis <agent@immojudis.test>",
      to: ["Avocat@Cabinet.example.test"],
      tags: { category: "agent", [tag.name]: tag.value },
      ...data,
    },
  }) as unknown as Parameters<typeof confirmInformationAgentSend>[0];

beforeEach(() => {
  rpc.mockReset().mockResolvedValue({ data: true, error: null });
});

describe("envoi « à vérifier » confirmé par Resend", () => {
  it("l'étiquette respecte la forme admise par Resend et ne porte que le dossier", () => {
    for (const text of [tag.name, tag.value]) expect(text).toMatch(/^[A-Za-z0-9_-]{1,256}$/);
    expect(tag.value).toBe(CASE_ID);
  });

  it.each(["email.sent", "email.delivered"])(
    "%s : dossier, destinataire, identifiant, date du message et évènement",
    async (type) => {
      await confirmInformationAgentSend(event(type), ENV);
      expect(rpc).toHaveBeenCalledExactlyOnceWith("confirm_information_agent_send", {
        p_case_id: CASE_ID,
        p_recipient_email: "avocat@cabinet.example.test",
        p_provider_message_id: "email-1",
        p_sent_at: "2027-01-01T10:00:00.000Z",
        p_event_type: type,
        p_event_at: "2027-01-01T10:05:00.000Z",
      });
    },
  );

  it.each([
    ["autre évènement", event("email.bounced")],
    ["message sans étiquette", event("email.sent", { tags: undefined })],
    ["autre message de l'agent", event("email.sent", { tags: { category: "agent" } })],
    ["étiquette mal formée", event("email.sent", { tags: { [tag.name]: "x" } })],
    ["autre expéditeur", event("email.sent", { from: "alertes@immojudis.test" })],
    ["plusieurs destinataires", event("email.sent", { to: ["a@b.test", "c@d.test"] })],
  ])("%s : aucune écriture", async (_label, other) => {
    await confirmInformationAgentSend(other, ENV);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("base indisponible : l'erreur remonte, Resend rejoue l'évènement", async () => {
    rpc.mockResolvedValue({ data: null, error: new Error("base indisponible") });
    await expect(confirmInformationAgentSend(event("email.sent"), ENV)).rejects.toThrow();
  });
});
