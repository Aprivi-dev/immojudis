import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthRequiredError, NotFoundError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), enable: vi.fn(), disable: vi.fn() }));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: (request: Request) => {
    if (!request.headers.get("authorization")) {
      throw new AuthRequiredError("Unauthorized: No authorization header provided");
    }
    return "token";
  },
  requireSupabaseAuthContext: mocks.auth,
}));
vi.mock("@/lib/property-reports", () => ({
  enablePropertyReportShare: mocks.enable,
  disablePropertyReportShare: mocks.disable,
}));

import { DELETE, POST } from "./route";

const params = { params: Promise.resolve({ id: "51515151-5151-4515-8515-515151515151" }) };
const post = (body?: string, withToken = true) =>
  POST(
    new Request(
      "https://immojudis.test/api/property-reports/51515151-5151-4515-8515-515151515151/share",
      {
        method: "POST",
        headers: withToken ? { authorization: "Bearer token" } : undefined,
        body,
      },
    ),
    params,
  );

describe("POST /api/property-reports/[id]/share", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.auth.mockResolvedValue({ userId: "user-1" });
    mocks.enable.mockResolvedValue({ share: { enabled: true } });
  });

  it("answers 401 without a token, whatever the body", async () => {
    expect((await post("{bad", false)).status).toBe(401);
    expect(mocks.enable).not.toHaveBeenCalled();
  });

  it("answers 400 for a null, malformed or wrongly typed body, without enabling the share", async () => {
    for (const body of ["null", "{pas du json", "[]", '"texte"', '{"expiresAt":42}']) {
      const response = await post(body);
      expect(response.status, body).toBe(400);
      expect(await response.json()).toMatchObject({ code: "INVALID_REQUEST" });
    }
    expect(mocks.enable).not.toHaveBeenCalled();
  });

  it("uses the default duration when the body is absent, empty or has no date", async () => {
    for (const body of [undefined, "  ", "{}", '{"expiresAt":null}']) {
      expect((await post(body)).status, String(body)).toBe(200);
    }
    expect(mocks.enable).toHaveBeenCalledTimes(4);
    expect(mocks.enable).toHaveBeenLastCalledWith(
      expect.objectContaining({
        reportId: "51515151-5151-4515-8515-515151515151",
        expiresAt: null,
      }),
    );
  });

  it("passes a requested expiry date", async () => {
    await post(JSON.stringify({ expiresAt: "2026-12-01T00:00:00.000Z" }));

    expect(mocks.enable).toHaveBeenCalledWith(
      expect.objectContaining({ expiresAt: "2026-12-01T00:00:00.000Z" }),
    );
  });

  it("answers 400 with the business message for an invalid or too distant date", async () => {
    mocks.enable.mockRejectedValue(new Error("La durée maximale d'un partage est de 90 jours."));

    const response = await post(JSON.stringify({ expiresAt: "2030-01-01T00:00:00.000Z" }));

    expect(response.status).toBe(400);
  });
});

describe("DELETE /api/property-reports/[id]/share", () => {
  const REPORT_ID = "51515151-5151-4515-8515-515151515151";
  const remove = (id = REPORT_ID, withToken = true) =>
    DELETE(
      new Request(`https://immojudis.test/api/property-reports/${id}/share`, {
        method: "DELETE",
        headers: withToken ? { authorization: "Bearer token" } : undefined,
      }),
      { params: Promise.resolve({ id }) },
    );

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.auth.mockResolvedValue({ userId: "user-1" });
    mocks.disable.mockResolvedValue({
      reportId: REPORT_ID,
      share: { enabled: false, token: null, url: null },
    });
  });

  it("answers 401 without a token, without touching the link", async () => {
    expect((await remove(REPORT_ID, false)).status).toBe(401);
    expect(mocks.disable).not.toHaveBeenCalled();
  });

  it("answers 400 for an identifier that is not a GUID", async () => {
    const response = await remove("report-1");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_REQUEST" });
    expect(mocks.disable).not.toHaveBeenCalled();
  });

  it("disables the link of the report for the session, privately", async () => {
    const response = await remove();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(["reportId", "share"]);
    expect(body).toEqual({
      reportId: REPORT_ID,
      share: { enabled: false, token: null, url: null },
    });
    expect(mocks.disable).toHaveBeenCalledOnce();
    expect(mocks.disable).toHaveBeenCalledWith({
      auth: { userId: "user-1" },
      reportId: REPORT_ID,
      origin: "https://immojudis.test",
    });
  });

  it("answers 404 for a report the account does not own", async () => {
    mocks.disable.mockRejectedValue(new NotFoundError("Rapport introuvable."));

    const response = await remove();

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ error: "Rapport introuvable." });
  });
});
