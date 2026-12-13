import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthRequiredError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  list: vi.fn(),
}));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: (request: Request) => {
    if (!request.headers.get("authorization")) {
      throw new AuthRequiredError("Unauthorized: No authorization header provided");
    }
    return "token";
  },
  requireSupabaseAuthContext: mocks.auth,
}));
vi.mock("@/lib/property-reports", () => ({ listPropertyReportShareLinks: mocks.list }));

import * as route from "./route";

const url = "https://immojudis.test/api/property-reports/share-links";
const LINK = {
  id: "51515151-5151-4515-8515-515151515151",
  sharedAt: "2026-12-01T10:00:00.000Z",
  expiresAt: "2026-12-31T10:00:00.000Z",
  title: "Maison à Bordeaux – vente du 20 janvier 2027",
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mocks.auth.mockResolvedValue({ userId: "owner-1" });
  mocks.list.mockResolvedValue({ links: [LINK] });
});

describe("GET /api/property-reports/share-links", () => {
  it("answers 401 without a session, before any read", async () => {
    const response = await route.GET(new Request(url));

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("lists the links of the verified session, privately, in this exact shape", async () => {
    const response = await route.GET(new Request(url, { headers: { authorization: "Bearer t" } }));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.list).toHaveBeenCalledWith({ auth: { userId: "owner-1" } });
    expect(await response.json()).toEqual({ links: [LINK] });
  });

  it("only reads: the links are disabled through the existing share route", () => {
    expect(Object.keys(route)).toEqual(["GET"]);
  });
});
