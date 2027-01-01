import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  excluded: vi.fn(),
  record: vi.fn(),
  queue: vi.fn(),
  gaps: vi.fn(),
  search: vi.fn(),
  allowed: vi.fn(),
  persist: vi.fn(),
  sales: new Map<string, Row>(),
  registryReadable: true,
  /** Journal des recherches, tel que la base le rend. */
  events: [] as Array<{ saleId: string; at: string; refusedSites?: string[] }>,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      let rows = mocks.events;
      const query = {
        select: () => query,
        eq: () => query,
        gte: (_column: string, since: string) => {
          rows = rows.filter((row) => row.at >= since);
          return query;
        },
        in: async (_column: string, ids: string[]) => ({
          data: rows.filter((row) => ids.includes(row.saleId)),
          error: null,
        }),
        contains: (_column: string, { refusedSites }: { refusedSites: string[] }) => {
          rows = rows.filter((row) => row.refusedSites?.includes(refusedSites[0]!));
          return query;
        },
        limit: async () => ({ data: rows, error: null }),
      };
      return query;
    },
  },
}));
vi.mock("@/lib/admin-information-agent-sale", () => ({
  loadAdminInformationAgentSale: async ({ saleId }: { saleId: string }) => mocks.sales.get(saleId),
  loadInformationAgentContactSales: async () => ({
    sales: mocks.sales,
    registryReadable: mocks.registryReadable,
  }),
}));
vi.mock("@/lib/information-agent/autopilot-candidates", () => ({
  CONTACT_SALES_CHUNK: 100,
  QUEUE_READ_SIZE: 200,
  readQueue: mocks.queue,
  saleInformationGaps: mocks.gaps,
}));
vi.mock("@/lib/information-agent/autopilot-settings", () => ({
  loadAutopilotSettings: mocks.settings,
  loadExcludedIdentityKeys: mocks.excluded,
  recordAutopilotEvent: mocks.record,
}));
vi.mock("@/lib/information-agent/address-search", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/information-agent/address-search")>()),
  searchInformationAgentAddress: mocks.search,
}));
vi.mock("@/lib/information-agent/contacts", () => ({
  assertInformationAgentContactAllowed: mocks.allowed,
  persistInformationAgentContactObservations: mocks.persist,
}));

import { PublicApiError } from "@/lib/api-errors";
import { runAutopilotAddressSearches } from "@/lib/information-agent/autopilot-address-search";

const NOW = new Date("2026-11-03T09:30:00Z"); // mardi 10 h 30 à Paris
const env = { VERCEL_ENV: "production", SITE_URL: "https://immojudis.com" };
const run = (overrides: Partial<Parameters<typeof runAutopilotAddressSearches>[0]> = {}) =>
  runAutopilotAddressSearches({
    finishBy: new Date(NOW.getTime() + 200_000),
    env,
    now: () => NOW,
    ...overrides,
  });
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

function addSale(id: string, overrides: Row = {}) {
  mocks.sales.set(id, {
    id,
    source_name: "licitor",
    source_url: `https://www.licitor.com/annonce/${id}.html`,
    lawyer_name: "Maître Jean Dupont",
    lawyer_contact: "Tél.: 05 56 00 00 01 | www.cabinet-dupont.test",
    city: "Bordeaux",
    tribunal: "Tribunal judiciaire de Bordeaux",
    sale_date: "2026-12-15T09:00:00Z",
    information_agent_organizer_type: "pursuing_lawyer",
    ...overrides,
  });
}

const candidate = {
  email: "contact@cabinet-dupont.test",
  name: "Maître Jean Dupont",
  role: "lawyer",
  recipientKind: "source_lawyer",
  confidence: "high",
  provenance: [],
  source: {
    kind: "firm_website",
    name: null,
    url: "https://www.cabinet-dupont.test/contact",
    observedAt: NOW.toISOString(),
    observedBy: "agent",
  },
};
const found = { status: "found", candidate, attempts: [] };
const none = { status: "none", attempts: [] };
const details = () => mocks.record.mock.calls.map(([, , value]) => value);

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  mocks.sales.clear();
  mocks.events = [];
  mocks.registryReadable = true;
  mocks.settings.mockResolvedValue({
    mode: "live",
    allowSearchedAddresses: true,
    recipientTypes: ["lawyer"],
    pausedUntil: null,
  });
  mocks.excluded.mockResolvedValue(new Set());
  mocks.queue.mockImplementation(async (contactClass: string) =>
    contactClass === "C" ? [...mocks.sales.keys()] : [],
  );
  mocks.gaps.mockResolvedValue([{ key: "occupancy", contradictory: false }]);
  mocks.search.mockResolvedValue(none);
});

describe("recherche planifiée de l'adresse d'un avocat", () => {
  it("enregistre l'adresse trouvée avec son origine, et le résultat sans nom ni adresse", async () => {
    addSale("v1");
    mocks.search.mockResolvedValue(found);
    expect(await run()).toEqual({ searched: 1, found: 1 });
    expect(mocks.persist).toHaveBeenCalledWith({
      saleId: "v1",
      candidates: [expect.objectContaining({ email: candidate.email, source: candidate.source })],
    });
    expect(mocks.record.mock.calls).toEqual([
      ["address_search", null, { saleId: "v1", code: "found" }],
    ]);
  });

  it.each([
    ["réglage fermé", { allowSearchedAddresses: false }, env],
    ["pilote arrêté", { mode: "off" }, env],
    ["hors production", {}, { ...env, VERCEL_ENV: "preview" }],
    ["autre origine", {}, { ...env, SITE_URL: "https://apercu.vercel.app" }],
  ])("%s : aucune recherche", async (_label, settings, runEnv) => {
    addSale("v1");
    mocks.settings.mockResolvedValue({ ...(await mocks.settings()), ...settings });
    expect(await run({ env: runEnv })).toBeNull();
    expect(mocks.queue).not.toHaveBeenCalled();
  });

  it("trois ventes au plus par passage, dans l'ordre de la file", async () => {
    for (const id of ["v1", "v2", "v3", "v4"]) addSale(id);
    expect(await run()).toEqual({ searched: 3, found: 0 });
    expect(details()).toEqual(["v1", "v2", "v3"].map((saleId) => ({ saleId, code: "none" })));
  });

  it("ne commence aucune vente qui ne finirait pas dans le temps du passage", async () => {
    addSale("v1");
    expect(await run({ finishBy: new Date(NOW.getTime() + 19_000) })).toEqual({
      searched: 0,
      found: 0,
    });
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("une vente cherchée il y a moins de 30 jours attend, une plus ancienne repasse", async () => {
    addSale("v1");
    addSale("v2");
    mocks.events = [
      { saleId: "v1", at: daysAgo(29) },
      { saleId: "v2", at: daysAgo(31) },
    ];
    await run();
    expect(details()).toEqual([{ saleId: "v2", code: "none" }]);
  });

  it.each([
    ["adresse déjà dans l'annonce", { lawyer_contact: "jean.dupont@cabinet-dupont.test" }],
    ["aucun avocat nommé", { lawyer_name: null }],
    ["un notaire", { lawyer_name: "Maître Jean Dupont, notaire" }],
    ["avocat poursuivant non établi", { information_agent_organizer_type: "unknown" }],
    ["vente notariale", { information_agent_organizer_type: "notary" }],
    ["audience dans moins de 10 jours", { sale_date: "2026-11-10T09:00:00Z" }],
    ["audience inconnue", { sale_date: null }],
  ])("pas de recherche : %s", async (_label, overrides) => {
    addSale("v1", overrides);
    expect(await run()).toEqual({ searched: 0, found: 0 });
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("registre illisible : une adresse est peut-être connue, rien n'est cherché", async () => {
    addSale("v1");
    mocks.registryReadable = false;
    expect(await run()).toEqual({ searched: 0, found: 0 });
  });

  it("aucune information manquante, ou avocat exclu du pilote : ni recherche, ni trace", async () => {
    addSale("v1");
    mocks.gaps.mockResolvedValueOnce([]);
    expect(await run()).toEqual({ searched: 0, found: 0 });
    mocks.excluded.mockResolvedValueOnce(new Set(["lawyer|bordeaux|dupont jean"]));
    expect(await run()).toEqual({ searched: 0, found: 0 });
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("adresse d'une structure opposée : jamais enregistrée", async () => {
    addSale("v1");
    mocks.search.mockResolvedValue(found);
    mocks.allowed.mockRejectedValue(new PublicApiError("Opposition", { status: 409 }));
    expect(await run()).toEqual({ searched: 1, found: 0 });
    expect(mocks.persist).not.toHaveBeenCalled();
    expect(details()).toEqual([{ saleId: "v1", code: "opposed" }]);
  });

  it("un site qui a refusé la lecture n'est plus jamais rouvert, et le journal ne le nomme pas", async () => {
    addSale("v1");
    mocks.search.mockResolvedValue({
      status: "none",
      attempts: [
        { method: "firm_website", detail: "robots_disallowed", host: "cabinet-dupont.test" },
      ],
    });
    await run();
    const [{ refusedSites }] = details();
    expect(refusedSites).toEqual([expect.stringMatching(/^[0-9a-f]{32}$/)]);

    mocks.sales.clear();
    addSale("v2");
    mocks.events = [{ saleId: "v1", at: daysAgo(200), refusedSites }];
    await run();
    expect([...mocks.search.mock.calls[1]![0].refusedHosts]).toEqual(["cabinet-dupont.test"]);
  });

  it("panne d'une recherche : notée, la vente suivante est cherchée", async () => {
    addSale("v1");
    addSale("v2");
    mocks.search.mockRejectedValueOnce(new Error("réseau")).mockResolvedValueOnce(found);
    expect(await run()).toEqual({ searched: 2, found: 1 });
    expect(details().map(({ code }) => code)).toEqual(["error", "found"]);
  });

  it("panne de la file : avalée, avec son code", async () => {
    mocks.queue.mockRejectedValue(new Error("base indisponible"));
    expect(await run()).toEqual({ searched: 0, found: 0, error: expect.any(String) });
  });
});
