import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentReadingPoint } from "./document-reading";

/**
 * La route des écarts (`src/app/api/sales/[id]/listing-gaps/route.ts`) avec le vrai calcul et le vrai
 * cache : seuls la base, le modèle et les droits sont simulés. Vérifie qu'un refus gardé en cache
 * revient comme « indisponible » sans rappeler le modèle ni compter dans le plafond journalier.
 */
const mocks = vi.hoisted(() => {
  const rows = new Map<string, { cache_key: string; stage: string; result: unknown }>();
  const id = (key: unknown, stage: unknown) => `${String(key)}|${String(stage)}`;
  const upsert = vi.fn(async (row: { cache_key: string; stage: string; result: unknown }) => {
    rows.set(id(row.cache_key, row.stage), JSON.parse(JSON.stringify(row)));
    return { error: null };
  });
  const from = vi.fn(() => {
    const filters: Record<string, unknown> = {};
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => {
        filters[column] = value;
        return query;
      },
      maybeSingle: async () => ({
        data: rows.get(id(filters.cache_key, filters.stage)) ?? null,
        error: null,
      }),
      upsert,
    };
    return query;
  });
  return { ask: vi.fn(), from, upsert, rows, reading: vi.fn(), daily: vi.fn(), refund: vi.fn() };
});

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "token",
  requireSupabaseAuthContext: async () => ({ userId: "user-1" }),
}));
vi.mock("@/lib/rate-limit", () => ({
  enforceUserRateLimit: async () => 1,
  enforceDailyOperationLimits: mocks.daily,
  refundDailyOperation: mocks.refund,
}));
vi.mock("@/lib/entitlements.server", () => ({
  saleFeatureDoor: async () => "plan",
  readSaleThroughDoor: async () => ({}),
  getSaleForDoor: async () => ({
    sale: { id: "sale", description: "Appartement libre de toute occupation." },
    enrichmentKey: null,
  }),
  resolvePlanEntitlements: async () => ({ launchOffer: false }),
}));
vi.mock("@/lib/dossier-ai.server", async (importOriginal) => ({
  DossierAiUnavailableError: (await importOriginal<typeof import("@/lib/dossier-ai.server")>())
    .DossierAiUnavailableError,
  chargedDossierAiCall: (await importOriginal<typeof import("@/lib/dossier-ai.server")>())
    .chargedDossierAiCall,
  dossierAiLogFields: (await importOriginal<typeof import("@/lib/dossier-ai.server")>())
    .dossierAiLogFields,
  dossierAiConfigured: () => true,
  askDossierAi: mocks.ask,
  dossierAiModel: () => "modele-test",
}));
vi.mock("@/lib/document-reading.server", () => ({ getDocumentReading: mocks.reading }));
vi.mock("@/lib/dossier-question.server", () => ({
  saleReadingSource: async () => ({ sourceUrl: null, excluded: false }),
}));

import { DossierAiUnavailableError } from "@/lib/dossier-ai.server";
import { GET } from "@/app/api/sales/[id]/listing-gaps/route";

const saleId = "11111111-1111-4111-8111-111111111111";
const points: DocumentReadingPoint[] = [
  {
    theme: "occupation",
    importance: "alerte",
    title: "Bail en cours",
    explanation: null,
    quote: "loué selon bail du 1er juin 2021",
    page: 4,
    document: { label: "Procès-verbal", url: null, documentType: "pv_huissier" },
  },
];
const open = () =>
  GET(new Request(`https://example.test/api/sales/${saleId}/listing-gaps`), {
    params: Promise.resolve({ id: saleId }),
  });
const visit = async () => (await open()).json();

describe("listing gaps: a refusal kept in the cache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rows.clear();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.reading.mockResolvedValue({ status: "completed", points });
  });

  it("answers « unavailable » on the second visit without asking the model again", async () => {
    mocks.ask.mockResolvedValue({
      gaps: [
        {
          point: 1,
          kind: "omission",
          title: "Bail non annoncé",
          explanation: "Voir https://exemple.fr/bail pour le détail.",
          listing_quote: "",
        },
      ],
    });

    expect(await visit()).toEqual({ access: "full", status: "unavailable", gaps: [] });
    expect(mocks.ask).toHaveBeenCalledTimes(1);
    expect([...mocks.rows.values()].map((row) => row.result)).toEqual([{ withheld: true }]);

    expect(mocks.daily).toHaveBeenCalledTimes(1);
    expect(await visit()).toEqual({ access: "full", status: "unavailable", gaps: [] });
    expect(mocks.ask).toHaveBeenCalledTimes(1);
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.daily).toHaveBeenCalledTimes(1);
    expect(mocks.refund).not.toHaveBeenCalled();
  });

  it("serves a kept comparison on the second visit without asking the model again", async () => {
    mocks.ask.mockResolvedValue({
      gaps: [
        {
          point: 1,
          kind: "contradiction",
          title: "Annoncé libre, un bail est cité",
          explanation: "Le bail du 1er juin 2021 se poursuivrait avec l'acheteur.",
          listing_quote: "libre de toute occupation",
        },
      ],
    });

    const first = await visit();
    expect(first).toMatchObject({ access: "full", status: "ready" });
    expect(first.gaps).toHaveLength(1);
    expect(await visit()).toEqual(first);
    expect(mocks.ask).toHaveBeenCalledTimes(1);
  });

  it("pauses after a failure that may have been billed: no call, no daily count, and when to retry", async () => {
    mocks.ask.mockRejectedValue(new DossierAiUnavailableError("timeout"));
    expect((await open()).status).toBe(503);
    expect(mocks.ask).toHaveBeenCalledTimes(1);
    expect(mocks.daily).toHaveBeenCalledTimes(1);

    const paused = await open();
    expect(paused.status).toBe(503);
    const wait = Number(paused.headers.get("retry-after"));
    expect(wait).toBeGreaterThan(590);
    expect(wait).toBeLessThanOrEqual(600);
    expect(mocks.ask).toHaveBeenCalledTimes(1);
    expect(mocks.daily).toHaveBeenCalledTimes(1);
  });
});
