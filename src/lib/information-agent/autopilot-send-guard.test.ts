import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  excluded: vi.fn(),
  registry: vi.fn(),
  history: vi.fn(),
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
  courtFallback: false,
  now: NOW,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.settings.mockResolvedValue({
    mode: "live",
    allowLicitorDecoded: false,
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
    silentSendsInSixMonths: 0,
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
          recipientTypes: ["lawyer"],
          art14RuleEnabled: true,
          art14MaxAgeDays: 30,
        }),
      {},
      "not_live",
    ],
    ["greffe de secours", () => undefined, { courtFallback: true }, "court_registry_refused"],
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

  it("adresse Licitor décodée, réglage activé : l'avocat passe, un notaire ou un commissaire de justice est refusé", async () => {
    mocks.settings.mockResolvedValue({
      ...(await mocks.settings()),
      allowLicitorDecoded: true,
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
      ).rejects.toMatchObject({ refusal: "licitor_decoded_refused" });
    }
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
