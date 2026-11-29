import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthRequiredError, RateLimitError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({ sign: vi.fn(), ip: vi.fn() }));

vi.mock("@/lib/information-agent-evidence-url", () => ({
  createApprovedEvidenceSignedUrl: mocks.sign,
}));
vi.mock("@/lib/rate-limit", () => ({ enforceIpRateLimit: mocks.ip }));

/**
 * Jetons des tests : « jeton-admin » (administrateur), « jeton-utilisateur » (compte ordinaire, abonné
 * compris), tout autre jeton est refusé par Supabase. La lecture de l'en-tête reste la vraie.
 */
vi.mock("@/integrations/supabase/auth-middleware", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/integrations/supabase/auth-middleware")>()),
  requireSupabaseAuthContext: async (token: string) => {
    if (token !== "jeton-admin" && token !== "jeton-utilisateur") {
      throw new AuthRequiredError("Unauthorized: Invalid token");
    }
    const isAdmin = token === "jeton-admin";
    return {
      supabase: {},
      userId: "00000000-0000-4000-8000-000000000001",
      claims: { sub: "00000000-0000-4000-8000-000000000001" },
      accountTier: isAdmin ? "free" : "premium",
      userRole: isAdmin ? "admin" : "user",
      isAdmin,
    };
  },
}));

import { GET } from "./route";

const get = (path = "x", token: string | null = "jeton-admin", query = "") =>
  new Request(`https://immojudis.com/api/information-agent/evidence?path=${path}${query}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

describe("GET /api/information-agent/evidence", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.ip.mockResolvedValue(undefined);
    mocks.sign.mockResolvedValue("https://signed.example/doc?t=1");
  });

  it("refuses a visitor without a session before signing anything", async () => {
    const response = await GET(get("a/b/c.pdf", null));
    expect(response.status).toBe(401);
    expect(response.headers.get("location")).toBeNull();
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(mocks.ip).not.toHaveBeenCalled();
  });

  it("refuses an invalid session", async () => {
    const response = await GET(get("a/b/c.pdf", "jeton-inconnu"));
    expect(response.status).toBe(401);
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it("refuses a signed-in account that is not an administrator, subscriber included", async () => {
    const response = await GET(get("a/b/c.pdf", "jeton-utilisateur"));
    expect(response.status).toBe(403);
    expect(response.headers.get("location")).toBeNull();
    expect(JSON.stringify(await response.json())).not.toContain("signed.example");
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it("redirects an administrator to the freshly signed URL without letting it be cached", async () => {
    const response = await GET(get("a/b/c.pdf"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://signed.example/doc?t=1");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(mocks.sign).toHaveBeenCalledWith("a/b/c.pdf");
  });

  it("gives an administrator client the signed URL as JSON", async () => {
    const response = await GET(get("a/b/c.pdf", "jeton-admin", "&format=json"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ signedUrl: "https://signed.example/doc?t=1" });
  });

  it("answers a uniform 404 when nothing can be signed", async () => {
    mocks.sign.mockResolvedValue(null);
    const response = await GET(get());
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({
      ok: false,
      error: "Pièce introuvable.",
      code: "NOT_FOUND",
    });
  });

  it("is rate limited per IP", async () => {
    mocks.ip.mockRejectedValue(new RateLimitError(undefined, 30));
    const response = await GET(get());
    expect(response.status).toBe(429);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
});
