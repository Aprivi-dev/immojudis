import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn() }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "token",
  requireSupabaseAuthContext: mocks.auth,
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));

import { GET } from "./route";

const request = () => new Request("https://example.test/api/admin/withheld-sales");
const line = {
  source_name: "avoventes",
  reason: "ambiguous_persisted_identity",
  label: "Ressemble à plusieurs ventes déjà enregistrées",
  hidden_sales: 6,
  refused_listings: 1,
  usual_hidden: 4,
  usual_refused: 2,
  urls: ["https://example.test/annonce/1", "javascript:alert(1)"],
};

describe("GET /api/admin/withheld-sales", () => {
  beforeEach(() => vi.resetAllMocks());

  it("ne lit rien pour un compte qui n'est pas administrateur", async () => {
    mocks.auth.mockResolvedValue({ isAdmin: false });

    expect((await GET(request())).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("rend les comptes en français, avec leur évolution et leurs annonces", async () => {
    mocks.auth.mockResolvedValue({ isAdmin: true });
    mocks.rpc.mockResolvedValue({
      data: {
        rows: [
          line,
          {
            ...line,
            reason: "expired",
            label: "Date de vente passée",
            hidden_sales: 0,
            usual_hidden: 0,
            usual_refused: 1,
          },
          {
            ...line,
            source_name: "nouvelle",
            reason: "other",
            label: "Autre motif",
            usual_hidden: null,
          },
        ],
        collected_at: { avoventes: "2026-11-05T13:30:00Z" },
      },
      error: null,
    });

    const response = await GET(request());

    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("admin_withheld_sales_summary");
    expect((await response.json()).rows).toEqual([
      {
        key: "avoventes:ambiguous_persisted_identity",
        source: "Avoventes",
        collected: "05/11/2026 14:30",
        reason: "Ressemble à plusieurs ventes déjà enregistrées",
        hidden: 6,
        refused: 1,
        change: "+2 masquées, −1 refusée",
        urls: ["https://example.test/annonce/1"],
      },
      expect.objectContaining({ reason: "Date de vente passée", change: "Stable" }),
      expect.objectContaining({
        source: "nouvelle",
        collected: "aucun passage réussi récent",
        reason: "Autre motif",
        change: "Pas encore mesurée",
      }),
    ]);
  });
});
