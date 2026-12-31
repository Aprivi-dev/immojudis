import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthRequiredError, NotFoundError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({ requireAuth: vi.fn(), enforce: vi.fn(), contents: vi.fn() }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: vi.fn(() => "token"),
  requireSupabaseAuthContext: mocks.requireAuth,
}));
vi.mock("@/lib/rate-limit", () => ({ enforceUserRateLimit: mocks.enforce }));
vi.mock("@/lib/sale-sheet-contents.server", () => ({ getSaleSheetContents: mocks.contents }));

import { GET } from "./route";

const saleId = "11111111-1111-4111-8111-111111111111";
const auth = { userId: "user-1" };
const get = () =>
  GET(new Request(`https://example.test/api/sales/${saleId}/sheet-contents`), {
    params: Promise.resolve({ id: saleId }),
  });

describe("GET /api/sales/[id]/sheet-contents", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    for (const level of ["info", "warn", "error"] as const)
      vi.spyOn(console, level).mockImplementation(() => undefined);
    mocks.requireAuth.mockResolvedValue(auth);
  });

  it("répond au compte, sans cache partagé", async () => {
    mocks.contents.mockResolvedValue({ pieceCount: 2 });
    const response = await get();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ contents: { pieceCount: 2 } });
    expect(mocks.contents).toHaveBeenCalledWith(auth, saleId);
  });

  it("refuse sans compte, et une vente que le compte ne voit pas", async () => {
    mocks.contents.mockRejectedValue(new NotFoundError("Vente introuvable."));
    expect((await get()).status).toBe(404);

    mocks.contents.mockClear();
    mocks.requireAuth.mockRejectedValue(new AuthRequiredError("Unauthorized"));
    expect((await get()).status).toBe(401);
    expect(mocks.contents).not.toHaveBeenCalled();
  });
});
