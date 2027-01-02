import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  missions: vi.fn(),
  calls: [] as Array<[string, ...unknown[]]>,
  upsert: vi.fn(),
  ip: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => {
  const query: Record<string, unknown> = {};
  for (const method of [
    "select",
    "eq",
    "ilike",
    "in",
    "neq",
    "gte",
    "lte",
    "overlaps",
    "contains",
    "containedBy",
    "order",
    "like",
  ]) {
    query[method] = (...args: unknown[]) => {
      mocks.calls.push([method, ...args]);
      return query;
    };
  }
  query.limit = () => mocks.missions();
  const nothingUnrouted: Record<string, unknown> = {
    select: () => nothingUnrouted,
    eq: () => nothingUnrouted,
    limit: async () => ({ data: [], error: null }),
  };
  return {
    supabaseAdmin: {
      from: (table: string) =>
        // La page d'opposition lit aussi les clés d'identité de l'adresse (lecture seule).
        table === "information_agent_contacts"
          ? { ...query, upsert: mocks.upsert }
          : table === "information_agent_unrouted_messages"
            ? nothingUnrouted
            : query,
      rpc: vi.fn(),
    },
  };
});
vi.mock("@/lib/email-alerts", () => ({ sendResendEmail: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ enforceIpRateLimit: mocks.ip }));

import { assertInformationAgentControllerIdentity } from "@/lib/information-agent/message-guards";
import { assertInformationAgentRecipientCooldown } from "@/lib/information-agent/recipient-cooldown";
import {
  describeInformationAgentAddressOrigin,
  informationAgentAddressOrigin,
  informationAgentControllerIdentity,
  informationAgentLegalFooterLines,
} from "./information-agent-compliance";
import { classifyInformationAgentReplyIntent } from "@/lib/information-agent-inbound/reply-intent";
import {
  buildInformationAgentOptOutUrl,
  createInformationAgentOptOutToken,
  parseOptOutEmail,
  verifyInformationAgentOptOutToken,
} from "./information-agent-signed-link";
import {
  GET as optOutPage,
  POST as optOutConfirm,
} from "@/app/api/information-agent/opt-out/route";

const SECRET = "portal-secret-that-is-at-least-32-characters-long";

describe("one email per recipient per 30 days (P4-12)", () => {
  beforeEach(() => {
    mocks.calls.length = 0;
    mocks.missions.mockReset();
  });

  it("refuses a recipient already solicited in the last 30 days, whatever the sale", async () => {
    mocks.missions.mockResolvedValue({
      data: [
        {
          id: "other",
          recipient_email: "cabinet@example.test",
          approved_at: "2026-10-01T10:00:00.000Z",
        },
      ],
      error: null,
    });

    await expect(
      assertInformationAgentRecipientCooldown({
        saleId: "sale-1",
        email: "Cabinet@Example.test",
        missionId: "mission-2",
        now: new Date("2026-10-10T10:00:00.000Z"),
      }),
    ).rejects.toThrow("déjà été sollicité");

    expect(mocks.calls).toContainEqual(["ilike", "recipient_email", "cabinet@example.test"]);
    expect(mocks.calls).toContainEqual(["neq", "id", "mission-2"]);
    expect(mocks.calls).toContainEqual(["gte", "approved_at", "2026-09-10T10:00:00.000Z"]);
    // No sale filter: the window is global to the recipient.
    expect(mocks.calls.some(([, column]) => column === "sale_id")).toBe(false);
    expect(mocks.calls).toContainEqual([
      "in",
      "status",
      ["approved", "sending", "sent", "replied", "completed"],
    ]);
  });

  it("dates the last solicitation and the day sending reopens", async () => {
    mocks.missions.mockResolvedValue({
      data: [
        {
          id: "other",
          recipient_email: "cabinet@example.test",
          approved_at: "2026-10-01T10:00:00.000Z",
        },
      ],
      error: null,
    });
    await expect(
      assertInformationAgentRecipientCooldown({
        saleId: "sale-1",
        email: "cabinet@example.test",
        now: new Date("2026-10-10T10:00:00.000Z"),
      }),
    ).rejects.toThrow(
      "déjà été sollicité le 01/10/2026, toutes ventes confondues : un seul email est autorisé par période de 30 jours. Prochain envoi possible à partir du 31/10/2026.",
    );
    // No mission yet (draft being prepared): every mission counts.
    expect(mocks.calls.some(([name, column]) => name === "neq" && column === "id")).toBe(false);
  });

  it("also refuses the same professional under another address", async () => {
    mocks.missions
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({
        data: [
          {
            id: "other",
            recipient_email: "cabinet@example.test",
            approved_at: "2026-10-05T10:00:00.000Z",
          },
        ],
        error: null,
      })
      .mockResolvedValue({ data: [], error: null });
    await expect(
      assertInformationAgentRecipientCooldown({
        saleId: "sale-1",
        email: "jean.dupont@cabinet.test",
        missionId: "m",
        identityKeys: ["lawyer|bordeaux|dupont jean"],
        now: new Date("2026-10-10T10:00:00.000Z"),
      }),
    ).rejects.toThrow("déjà été sollicité le 05/10/2026");
    expect(mocks.calls).toContainEqual([
      "overlaps",
      "recipient_identity_keys",
      ["lawyer|bordeaux|dupont jean"],
    ]);
  });

  it("also refuses a recipient whose last send needs checking (Resend timed out)", async () => {
    // L'envoi de cette demande a dépassé le délai de Resend : l'email est peut-être parti, la demande
    // est « failed » avec send_outcome = unverified. Une autre demande ne doit pas écrire une seconde fois.
    mocks.missions
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({
        data: [
          {
            id: "unverified",
            recipient_email: "cabinet@example.test",
            approved_at: "2026-10-05T10:00:00.000Z",
          },
        ],
        error: null,
      })
      .mockResolvedValue({ data: [], error: null });

    await expect(
      assertInformationAgentRecipientCooldown({
        saleId: "sale-1",
        email: "cabinet@example.test",
        missionId: "other-mission",
        now: new Date("2026-10-10T10:00:00.000Z"),
      }),
    ).rejects.toThrow("déjà été sollicité le 05/10/2026");
    expect(mocks.calls).toContainEqual(["in", "status", ["draft", "failed"]]);
    expect(mocks.calls).toContainEqual(["eq", "metadata->>send_outcome", "unverified"]);
  });

  it("allows a recipient with no recent solicitation", async () => {
    mocks.missions.mockResolvedValue({ data: [], error: null });
    await expect(
      assertInformationAgentRecipientCooldown({
        saleId: "sale-1",
        email: "new@example.test",
        missionId: "m",
      }),
    ).resolves.toBeUndefined();
  });

  it("only counts older approvals once this mission is approved, so concurrent sends are ordered", async () => {
    mocks.missions.mockResolvedValue({ data: [], error: null });
    await assertInformationAgentRecipientCooldown({
      saleId: "sale-1",
      email: "new@example.test",
      missionId: "m",
      approvedAt: "2026-10-10T09:00:00.000Z",
    });
    expect(mocks.calls).toContainEqual(["lte", "approved_at", "2026-10-10T09:00:00.000Z"]);
  });

  it("escapes LIKE wildcards in the address and propagates database errors", async () => {
    mocks.missions.mockResolvedValue({ data: null, error: new Error("db down") });
    await expect(
      assertInformationAgentRecipientCooldown({
        saleId: "sale-1",
        email: "a_b@example.test",
        missionId: "m",
      }),
    ).rejects.toThrow("db down");
    expect(mocks.calls).toContainEqual(["ilike", "recipient_email", "a\\_b@example.test"]);
  });
});

describe("art. 14 GDPR prerequisites (P4-12)", () => {
  it("refuses to send without a configured data controller", () => {
    expect(informationAgentControllerIdentity({})).toBeNull();
    expect(() => assertInformationAgentControllerIdentity({})).toThrow("responsable de traitement");
    expect(() =>
      assertInformationAgentControllerIdentity({ NEXT_PUBLIC_LEGAL_ENTITY_NAME: "Immojudis SAS" }),
    ).toThrow("responsable de traitement");
    // L'adresse de contact est obligatoire : c'est le moyen d'exercer ses droits sans compte.
    expect(() =>
      assertInformationAgentControllerIdentity({
        NEXT_PUBLIC_LEGAL_ENTITY_NAME: "Immojudis SAS",
        NEXT_PUBLIC_LEGAL_ENTITY_ADDRESS: "1 rue de la Paix",
      }),
    ).toThrow("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL");
    expect(
      informationAgentControllerIdentity({
        NEXT_PUBLIC_LEGAL_ENTITY_NAME: "Immojudis SAS",
        NEXT_PUBLIC_LEGAL_ENTITY_ADDRESS: "1 rue de la Paix",
        NEXT_PUBLIC_LEGAL_CONTACT_EMAIL: "dpo@immojudis.test",
      }),
    ).toEqual({
      name: "Immojudis SAS",
      address: "1 rue de la Paix",
      contactEmail: "dpo@immojudis.test",
    });
  });

  it("states where the address comes from, with the public listing link", () => {
    expect(
      informationAgentAddressOrigin({
        sourceName: "licitor",
        sourceUrl: "https://www.licitor.com/annonce/1",
      }),
    ).toEqual({
      text: "Votre adresse professionnelle figure dans l’annonce publique de cette vente sur Licitor (https://www.licitor.com/annonce/1).",
      url: "https://www.licitor.com/annonce/1",
      automated: false,
    });
    expect(
      informationAgentAddressOrigin({
        sourceUrl: "https://annuaire.example.test/me-x",
        manual: true,
      }).text,
    ).toBe(
      "Votre adresse professionnelle a été relevée par un membre de l’équipe Immojudis sur une page publique (https://annuaire.example.test/me-x).",
    );
    expect(informationAgentAddressOrigin({ sourceUrl: "javascript:alert(1)" }).url).toBeNull();
    expect(describeInformationAgentAddressOrigin({})).toContain("avis de vente publié");

    const lines = informationAgentLegalFooterLines({
      controllerName: "Immojudis SAS",
      controllerAddress: "1 rue de la Paix",
      contactEmail: "contact@immojudis.test",
      addressOrigin: "Origine X.",
      addressOriginUrl: "https://www.licitor.com/annonce/1",
      aiProvider: { id: "anthropic", name: "Anthropic", country: "États-Unis" },
      privacyUrl: "https://immojudis.com/privacy",
      optOutUrl: "https://immojudis.com/api/information-agent/opt-out?e=a&t=b",
    }).join("\n");
    expect(lines).toContain("Responsable de traitement : Immojudis SAS, 1 rue de la Paix");
    expect(lines).toContain("Origine : Origine X.");
    expect(lines).toContain("https://immojudis.com/privacy");
    expect(lines).toContain("24 mois après le dernier échange");
    expect(lines).toContain("opt-out?e=a&t=b");
  });
});

describe("one-click objection link (P4-12)", () => {
  beforeEach(() => {
    mocks.upsert.mockReset();
    mocks.ip.mockReset();
    mocks.ip.mockResolvedValue(undefined);
    mocks.upsert.mockResolvedValue({ error: null });
    // Clés d'identité de l'adresse, lues par la page : aucune ici.
    mocks.missions.mockReset();
    mocks.missions.mockResolvedValue({ data: [], error: null });
    vi.stubEnv("INFORMATION_AGENT_PORTAL_SECRET", SECRET);
  });

  it("signs the normalised address and rejects tampering", () => {
    const token = createInformationAgentOptOutToken("Cabinet@Example.test", SECRET);
    expect(verifyInformationAgentOptOutToken("cabinet@example.test", token, SECRET)).toBe(true);
    expect(verifyInformationAgentOptOutToken("other@example.test", token, SECRET)).toBe(false);
    expect(
      verifyInformationAgentOptOutToken("cabinet@example.test", token, "another-secret-value-123"),
    ).toBe(false);
    expect(verifyInformationAgentOptOutToken("cabinet@example.test", "zz", SECRET)).toBe(false);
  });

  it("asks for confirmation on GET without writing (link scanners must not unsubscribe)", async () => {
    const url = buildInformationAgentOptOutUrl({
      appUrl: "https://immojudis.com",
      email: "Cabinet@Example.test",
      secret: SECRET,
    });
    const response = await optOutPage(new Request(url));

    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('method="post"');
    // 15 px of text + 2 x 14 px of padding: a touch target of at least 44 px.
    expect(html).toContain("padding:14px 18px");
    expect(html).toContain("cabinet@example.test");
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ["the confirmation button", undefined],
    ["a one-click mail client (RFC 8058)", "List-Unsubscribe=One-Click"],
  ])("records a global opposition from %s", async (_label, body) => {
    const url = buildInformationAgentOptOutUrl({
      appUrl: "https://immojudis.com",
      email: "Cabinet@Example.test",
      secret: SECRET,
    });
    const response = await optOutConfirm(
      new Request(url, {
        method: "POST",
        ...(body ? { body, headers: { "content-type": "application/x-www-form-urlencoded" } } : {}),
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "cabinet@example.test",
        scope_sale_id: null,
        opposition_status: "opposed",
      }),
      { onConflict: "scope_sale_id,normalized_email" },
    );
    expect(await response.text()).toContain("Opposition enregistrée");
  });

  it("rejects a forged or incomplete link without touching the registry", async () => {
    const forged = new URL(
      buildInformationAgentOptOutUrl({
        appUrl: "https://immojudis.com",
        email: "a@example.test",
        secret: SECRET,
      }),
    );
    forged.searchParams.set("e", Buffer.from("victim@example.test").toString("base64url"));

    expect((await optOutConfirm(new Request(forged, { method: "POST" }))).status).toBe(400);
    expect((await optOutPage(new Request(forged))).status).toBe(400);
    expect(
      (
        await optOutConfirm(
          new Request("https://immojudis.com/api/information-agent/opt-out", { method: "POST" }),
        )
      ).status,
    ).toBe(400);
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(parseOptOutEmail("not base64!")).toBeNull();
  });
});

describe("human review of unrecognised replies (P4-12)", () => {
  it("trusts only an explicit opposition or an explicit agreement/answer", () => {
    expect(
      classifyInformationAgentReplyIntent("Merci de ne plus me contacter.", { hasEvidence: false }),
    ).toBe("opposition");
    expect(
      classifyInformationAgentReplyIntent("Oui, ci-joint le cahier des charges.", {
        hasEvidence: false,
      }),
    ).toBe("agreement");
    expect(
      classifyInformationAgentReplyIntent("D'accord, je vous envoie ça.", { hasEvidence: false }),
    ).toBe("agreement");
    expect(
      classifyInformationAgentReplyIntent("La surface est de 70 m².", { hasEvidence: true }),
    ).toBe("agreement");
  });

  it("recognises the usual ways of asking to stop contact", () => {
    for (const reply of [
      "Veuillez ne plus me contacter.",
      "Ne plus me contacter svp",
      "Je vous demande de ne plus nous contacter.",
      "Ne m'écrivez plus.",
      "Je me désabonne.",
      "Je ne souhaite plus recevoir vos messages.",
      "Je ne veux plus être sollicitée.",
      "Je m'oppose au traitement de mes données.",
      "Stop, merci",
      "Cessez vos envois svp",
    ]) {
      expect(classifyInformationAgentReplyIntent(reply, { hasEvidence: false }), reply).toBe(
        "opposition",
      );
    }
  });

  it("sends everything else to a human", () => {
    for (const reply of [
      "Je verrai cela plus tard.",
      "Rappelez-moi demain.",
      "Quelle est l'origine de votre demande ?",
      "Non, je ne peux pas vous aider.",
      "Je ne souhaite plus organiser de visites pour ce bien.",
      "Le bien ne se visite plus.",
      "",
    ]) {
      expect(classifyInformationAgentReplyIntent(reply, { hasEvidence: false }), reply).toBe(
        "ambiguous",
      );
    }
  });

  it("does not take an agreement out of a refusal", () => {
    expect(
      classifyInformationAgentReplyIntent("Non merci, je ne suis pas d'accord.", {
        hasEvidence: false,
      }),
    ).toBe("ambiguous");
  });
});
