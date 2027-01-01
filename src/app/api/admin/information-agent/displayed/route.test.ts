import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertNamedPersonConfirmed,
  listDisplayedReplyFacts,
  previewReplyFacts,
} from "@/lib/admin-information-agent-displayed-facts";
import { DELETE } from "./route";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), fact: vi.fn() }));

vi.mock("@/integrations/supabase/auth-middleware", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/integrations/supabase/auth-middleware")>()),
  requireSupabaseAuthContext: mocks.auth,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: mocks.rpc,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.fact }) }) }),
  },
}));

const FACT_ID = "95300000-5000-4000-8000-000000000003";
const remove = (body: unknown) =>
  DELETE(
    new Request("https://immojudis.test/api/admin/information-agent/displayed", {
      method: "DELETE",
      headers: { authorization: "Bearer test-token", "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
const row = {
  fact_id: FACT_ID,
  fact_key: "visit_information",
  sale_id: "sale-1",
  value: "le 06/10/2026",
  received_on: "2026-09-13",
  from_lawyer: false,
  sender_type: null,
  document_type: null,
  page_number: null,
  reviewed_at: "2026-09-14T10:00:00Z",
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ isAdmin: true, userId: "admin-1" });
  mocks.rpc.mockResolvedValue({ data: {}, error: null });
});

describe("DELETE /api/admin/information-agent/displayed", () => {
  it("retire l'information au nom de l'administrateur connecté", async () => {
    expect((await remove({ factId: FACT_ID })).status).toBe(200);
    expect(mocks.rpc.mock.calls).toEqual([
      ["withdraw_sale_accepted_reply_fact", { p_reviewer_id: "admin-1", p_fact_id: FACT_ID }],
    ]);
  });

  it("refuse un compte qui n'est pas administrateur et une demande mal formée", async () => {
    expect((await remove({ factId: "x" })).status).toBe(400);
    mocks.auth.mockResolvedValue({ isAdmin: false, userId: "user-1" });
    expect((await remove({ factId: FACT_ID })).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refuse une information qui n'est plus acceptée, avec un message clair", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "55000" } });
    const response = await remove({ factId: FACT_ID });
    expect(response.status).toBe(409);
    expect(await response.text()).toContain("rien n’a été retiré");
  });
});

describe("aperçu et liste des informations affichées", () => {
  it("rend la phrase de la fiche, et signale un nom de personne", async () => {
    mocks.rpc.mockResolvedValue({ data: [row], error: null });
    const previews = await previewReplyFacts([
      { id: FACT_ID, fact_key: "visit_information", display_value: "avec M. Exemple" },
      { id: "hidden", fact_key: "energy_diagnostics", display_value: "DPE vierge" },
      { id: "surface", fact_key: "surface_m2", display_value: "54 m²" },
    ]);
    expect(previews.get(FACT_ID)).toEqual({
      sentence: expect.stringMatching(/^Visite : le 06\/10\/2026\. Source : réponse reçue le 13/),
      namesPerson: true,
    });
    expect(previews.get("hidden")).toEqual({ sentence: null, namesPerson: false });
    expect(previews.has("surface")).toBe(false);
  });

  it("rend un aperçu nul quand la lecture échoue", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
    const previews = await previewReplyFacts([
      { id: FACT_ID, fact_key: "visit_information", display_value: "le 06/10/2026" },
    ]);
    expect(previews.get(FACT_ID)).toBeNull();
  });

  it("liste ce que les fiches affichent", async () => {
    mocks.rpc.mockResolvedValue({ data: [row], error: null });
    expect(await listDisplayedReplyFacts()).toMatchObject([
      { factId: FACT_ID, saleId: "sale-1", acceptedAt: row.reviewed_at },
    ]);
  });
});

describe("acceptation d'une visite qui semble citer une personne", () => {
  it("demande une confirmation, côté serveur aussi", async () => {
    mocks.fact.mockResolvedValue({
      data: { fact_key: "visit_information", display_value: "Visite avec Mme Exemple" },
      error: null,
    });
    await expect(assertNamedPersonConfirmed({ factId: FACT_ID })).rejects.toMatchObject({
      status: 409,
    });
    await expect(
      assertNamedPersonConfirmed({ factId: FACT_ID, namedPersonConfirmed: true }),
    ).resolves.toBeUndefined();
    mocks.fact.mockResolvedValue({
      data: { fact_key: "visit_information", display_value: "Visite le 06/10/2026 à 14 h" },
      error: null,
    });
    await expect(assertNamedPersonConfirmed({ factId: FACT_ID })).resolves.toBeUndefined();
  });
});
