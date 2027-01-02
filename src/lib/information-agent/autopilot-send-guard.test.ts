import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  excluded: vi.fn(),
  registry: vi.fn(),
  history: vi.fn(),
  saleRefusal: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: vi.fn(), rpc: vi.fn() },
}));
vi.mock("@/lib/information-agent/autopilot-settings", () => ({
  loadAutopilotSettings: mocks.settings,
  loadExcludedIdentityKeys: mocks.excluded,
}));
vi.mock("@/lib/information-agent/autopilot-facts", () => ({
  loadAutopilotRegistryFacts: mocks.registry,
  loadAutopilotHistoryFacts: mocks.history,
}));

vi.mock("@/lib/admin-information-agent-sale", () => ({
  loadAdminInformationAgentSale: async ({ saleId }: { saleId: string }) => ({ id: saleId }),
}));
vi.mock("@/lib/information-agent/autopilot-court-registry", () => ({
  courtRegistrySaleRefusal: mocks.saleRefusal,
}));

import {
  assertAutopilotSendAllowed,
  AutopilotSendRefusedError,
} from "@/lib/information-agent/autopilot-send-guard";

const NOW = new Date("2026-11-03T09:30:00Z");
const base = {
  saleId: "sale-1",
  email: "Me.Dupont@cabinet-dupont.fr",
  identityKeys: ["lawyer|bordeaux|dupont jean"],
  recipientKind: "source_lawyer",
  addressOriginKind: "sale_listing" as string | null,
  now: NOW,
};

const COURT = {
  recipientKind: "source_contact",
  recipientOrigin: "court_registry_fallback",
  addressOriginKind: "court_registry_fallback",
  questionAudience: "other",
  email: "greffe@example.test",
  identityKeys: [],
} as const;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.settings.mockResolvedValue({
    mode: "live",
    allowLicitorDecoded: false,
    allowSearchedAddresses: false,
    recipientTypes: ["lawyer"],
    art14RuleEnabled: true,
    art14MaxAgeDays: 30,
  });
  mocks.excluded.mockResolvedValue(new Set());
  mocks.registry.mockResolvedValue({
    firstRecordedAt: "2026-10-25T10:00:00Z",
    observedAt: "2026-10-25T10:00:00Z",
    originKinds: ["sale_listing"],
    licitorDecoded: false,
  });
  mocks.history.mockResolvedValue({
    alreadyInformed: false,
    lastReplyAt: null,
    lastLongPauseReplyAt: null,
    silentSendsInSixMonths: 0,
    lastSilenceAfterSilenceAt: null,
    lastSendAt: null,
  });
});

describe("revérification des règles du pilote juste avant l'envoi", () => {
  it("laisse passer l'avocat poursuivant de l'annonce quand rien n'a changé", async () => {
    await expect(assertAutopilotSendAllowed(base)).resolves.toBeUndefined();
  });

  it.each([
    [
      "pilote repassé hors du mode réel entre la sélection et l'envoi",
      () =>
        mocks.settings.mockResolvedValue({
          mode: "simulation",
          allowLicitorDecoded: false,
          allowSearchedAddresses: false,
          recipientTypes: ["lawyer"],
          art14RuleEnabled: true,
          art14MaxAgeDays: 30,
        }),
      {},
      "not_live",
    ],
    [
      "greffe, type fermé",
      () =>
        mocks.registry.mockResolvedValue({
          firstRecordedAt: null,
          observedAt: "2026-11-01T10:00:00Z",
          originKinds: ["court_registry_fallback"],
          licitorDecoded: false,
        }),
      COURT,
      "recipient_type_closed_court_registry",
    ],
    [
      "greffe dont l'adresse n'a pas l'origine du référentiel",
      () => undefined,
      { ...COURT, addressOriginKind: "sale_listing" },
      "court_registry_refused",
    ],
    [
      "origine résolue autre que l'annonce",
      () => undefined,
      { addressOriginKind: "admin_entry" },
      "source_not_sale_listing",
    ],
    [
      "origine absente : aucune valeur par défaut",
      () => undefined,
      { addressOriginKind: null },
      "source_not_sale_listing",
    ],
    [
      "une autre origine existe pour cette adresse et cette vente",
      () =>
        mocks.registry.mockResolvedValue({
          firstRecordedAt: "2026-10-25T10:00:00Z",
          observedAt: "2026-10-25T10:00:00Z",
          originKinds: ["sale_listing", "agent_search"],
          licitorDecoded: false,
        }),
      {},
      "source_not_sale_listing",
    ],
    [
      "destinataire de type inconnu",
      () => undefined,
      { recipientKind: "source_contact" },
      "recipient_type_unknown",
    ],
    [
      "messagerie grand public",
      () => undefined,
      { email: "me.dupont@gmail.com" },
      "consumer_domain",
    ],
    [
      "sous-domaine d'une messagerie grand public",
      () => undefined,
      { email: "me.dupont@smtp.orange.fr" },
      "consumer_domain",
    ],
    [
      "identité exclue depuis la sélection",
      () => mocks.excluded.mockResolvedValue(new Set(["lawyer|bordeaux|dupont jean"])),
      {},
      "identity_excluded",
    ],
    [
      "réponse reçue depuis la sélection : pause de 90 jours",
      () =>
        mocks.history.mockResolvedValue({
          alreadyInformed: true,
          lastReplyAt: "2026-10-30T10:00:00Z",
          silentSendsInSixMonths: 0,
          lastSilenceAfterSilenceAt: null,
          lastSendAt: "2026-10-01T10:00:00Z",
        }),
      {},
      "reply_pause",
    ],
    [
      "deux envois sans réponse : pause de 6 mois",
      () =>
        mocks.history.mockResolvedValue({
          alreadyInformed: true,
          lastReplyAt: null,
          lastLongPauseReplyAt: null,
          silentSendsInSixMonths: 2,
          lastSendAt: "2026-09-01T10:00:00Z",
        }),
      {},
      "silence_pause",
    ],
    [
      "date de relevé absente",
      () =>
        mocks.registry.mockResolvedValue({
          firstRecordedAt: "2026-10-25T10:00:00Z",
          observedAt: null,
          originKinds: ["sale_listing"],
          licitorDecoded: false,
        }),
      {},
      "address_stale",
    ],
    [
      "article 14 : premier relevé trop ancien, personne non informée",
      () =>
        mocks.registry.mockResolvedValue({
          firstRecordedAt: "2026-08-01T10:00:00Z",
          observedAt: "2026-10-25T10:00:00Z",
          originKinds: ["sale_listing"],
          licitorDecoded: false,
        }),
      {},
      "art14_window_expired",
    ],
    [
      "article 14 : date du premier relevé absente",
      () =>
        mocks.registry.mockResolvedValue({
          firstRecordedAt: null,
          observedAt: "2026-10-25T10:00:00Z",
          originKinds: ["sale_listing"],
          licitorDecoded: false,
        }),
      {},
      "art14_unknown",
    ],
    [
      "type fermé, ou refermé entre le brouillon et l'envoi",
      () => undefined,
      {
        recipientKind: "source_contact",
        questionAudience: "notary",
        roleAudience: "notary" as const,
        identityKeys: ["notary|bordeaux|martin jean"],
      },
      "recipient_type_closed_notary",
    ],
    [
      "adresse exacte exclue, sans personne identifiée",
      () =>
        mocks.excluded.mockImplementation(
          async (keys: string[]) =>
            new Set(keys.filter((key) => key === "address|me.dupont@cabinet-dupont.fr")),
        ),
      {},
      "identity_excluded",
    ],
    [
      "adresse générique sans identité du professionnel : la clé de structure ne suffit pas",
      () => undefined,
      { identityKeys: ["structure|domain|cabinet-dupont.fr"] },
      "identity_incomplete",
    ],
    [
      "adresse Licitor décodée sans réglage",
      () =>
        mocks.registry.mockResolvedValue({
          firstRecordedAt: "2026-10-25T10:00:00Z",
          observedAt: "2026-10-25T10:00:00Z",
          originKinds: ["sale_listing"],
          licitorDecoded: true,
        }),
      {},
      "licitor_decoded_refused",
    ],
  ])("refuse : %s", async (_label, arrange, overrides, code) => {
    arrange();
    const check = assertAutopilotSendAllowed({ ...base, ...overrides });
    await expect(check).rejects.toThrow(`(${code})`);
    // Refus dédié : l'exécuteur le journalise à part, jamais comme une erreur d'API.
    await expect(check).rejects.toBeInstanceOf(AutopilotSendRefusedError);
    await expect(check).rejects.toMatchObject({ refusal: code, status: 409 });
  });

  it("adresse Licitor décodée, réglage activé : avocat, notaire et commissaire de justice passent", async () => {
    mocks.settings.mockResolvedValue({
      ...(await mocks.settings()),
      allowLicitorDecoded: true,
      allowSearchedAddresses: false,
      recipientTypes: ["lawyer", "notary", "judicial_officer"],
    });
    mocks.registry.mockResolvedValue({ ...(await mocks.registry()), licitorDecoded: true });
    await expect(assertAutopilotSendAllowed(base)).resolves.toBeUndefined();
    for (const type of ["notary", "judicial_officer"] as const) {
      await expect(
        assertAutopilotSendAllowed({
          ...base,
          identityKeys: [`${type}|bordeaux|martin jean`],
          recipientKind: "source_contact",
          questionAudience: type,
          roleAudience: type,
        }),
      ).resolves.toBeUndefined();
    }
  });

  it.each(["other_listing", "firm_website"])(
    "adresse retrouvée par l'agent (%s) : réglage ouvert, et aucune autre origine enregistrée",
    async (kind) => {
      const searched = { ...base, addressOriginKind: kind };
      mocks.registry.mockResolvedValue({ ...(await mocks.registry()), originKinds: [kind] });
      await expect(assertAutopilotSendAllowed(searched)).rejects.toMatchObject({
        refusal: "searched_address_refused",
      });
      mocks.settings.mockResolvedValue({
        ...(await mocks.settings()),
        allowSearchedAddresses: true,
      });
      await expect(assertAutopilotSendAllowed(searched)).resolves.toBeUndefined();
      mocks.registry.mockResolvedValue({
        ...(await mocks.registry()),
        originKinds: [kind, "admin_entry"],
      });
      await expect(assertAutopilotSendAllowed(searched)).rejects.toMatchObject({
        refusal: "source_not_sale_listing",
      });
    },
  );

  it("avocat connu par un seul mot : passe quand son domaine porte ce mot, et lit les pauses de tout le domaine", async () => {
    const identityKeys = ["structure|domain|cabinet-dupont.fr"];
    const firm = { ...base, identityKeys, firmDomain: "cabinet-dupont.fr" };
    await expect(assertAutopilotSendAllowed(firm)).resolves.toBeUndefined();
    expect(mocks.history).toHaveBeenCalledWith(
      expect.any(String),
      { identityKeys, firmDomain: firm.firmDomain },
      NOW,
    );
    await expect(
      assertAutopilotSendAllowed({ ...firm, recipientKind: "source_contact" }),
    ).rejects.toMatchObject({ refusal: "identity_incomplete" });
  });

  it("messagerie grand public : l'avocat nommé dans la rubrique de contact passe", async () => {
    const email = "me.dupont@gmail.com";
    await expect(
      assertAutopilotSendAllowed({ ...base, email, namedInContactField: true }),
    ).resolves.toBeUndefined();
  });

  it("greffe, type ouvert : passe, sauf si un professionnel est connu depuis la sélection", async () => {
    mocks.settings.mockResolvedValue({
      ...(await mocks.settings()),
      recipientTypes: ["lawyer", "court_registry"],
    });
    mocks.registry.mockResolvedValue({
      firstRecordedAt: null,
      observedAt: "2026-11-01T10:00:00Z",
      originKinds: ["court_registry_fallback"],
      licitorDecoded: false,
    });
    mocks.saleRefusal.mockResolvedValue(null);
    await expect(assertAutopilotSendAllowed({ ...base, ...COURT })).resolves.toBeUndefined();
    mocks.saleRefusal.mockResolvedValue("court_registry_professional_known");
    await expect(assertAutopilotSendAllowed({ ...base, ...COURT })).rejects.toMatchObject({
      refusal: "court_registry_professional_known",
    });
  });

  it("type ouvert : la boîte d'un service passe sans personne nommée ; le même envoi est refusé type fermé", async () => {
    const service = {
      ...base,
      email: "pole-gestion@exemple-fictif.finances.gouv.fr",
      identityKeys: [],
      recipientKind: "source_contact",
      questionAudience: "state_service",
      roleAudience: "state_service",
      serviceContact: true,
    } as const;
    await expect(assertAutopilotSendAllowed(service)).rejects.toMatchObject({
      refusal: "recipient_type_closed_state_service",
    });
    const opened = await mocks.settings();
    mocks.settings.mockResolvedValue({ ...opened, recipientTypes: ["lawyer", "state_service"] });
    await expect(assertAutopilotSendAllowed(service)).resolves.toBeUndefined();
    // La vente seule le désigne comme un service : le rôle du contact n'est pas établi.
    await expect(
      assertAutopilotSendAllowed({ ...service, roleAudience: null }),
    ).rejects.toMatchObject({ refusal: "recipient_type_unknown" });
    await expect(
      assertAutopilotSendAllowed({ ...service, serviceContact: false }),
    ).rejects.toMatchObject({ refusal: "identity_incomplete" });
  });
});
