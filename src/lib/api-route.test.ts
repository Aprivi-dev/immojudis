import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthRequiredError, ForbiddenError, NotFoundError, PublicApiError } from "@/lib/api-errors";
import { apiRoute } from "./api-route";

const report = vi.hoisted(() => vi.fn());
vi.mock("@/lib/error-reporting", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/error-reporting")>()),
  reportError: report,
}));

const request = (headers: HeadersInit = {}) =>
  new Request("https://example.test/api/x", { headers });
const failing = (error: unknown, scope = "api.test") =>
  apiRoute({ scope, fallbackMessage: "Diagnostic indisponible" }, async () => {
    throw error;
  });

describe("apiRoute", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    report.mockReset();
  });

  it("garde les statuts d'autorisation, avec un message générique et un identifiant de requête", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const unauthorized = await failing(new AuthRequiredError("Unauthorized: session required"))(
      request(),
    );
    const forbidden = await failing(new ForbiddenError("Réservé"))(request());
    const notFound = await failing(new NotFoundError("Introuvable"))(request());

    expect(unauthorized.status).toBe(401);
    expect(await unauthorized.json()).toMatchObject({
      ok: false,
      error: "Authentification requise.",
      code: "AUTH_REQUIRED",
      requestId: expect.any(String),
    });
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("x-request-id")).toEqual(expect.any(String));
    expect(notFound.status).toBe(404);
  });

  it("répond 500 avec le message de la route pour une panne inconnue", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await failing(null)(request());

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: "Diagnostic indisponible" });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("vary")).toBe("authorization");
  });

  it("garde le détail de la base dans le journal et hors de la réponse, sous l'identifiant reçu", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await failing(
      new Error('duplicate key value violates unique constraint "auction_sales_pkey"'),
    )(request({ "x-request-id": "support-12345678" }));
    const body = await response.json();

    expect(body).toEqual({
      ok: false,
      error: "Diagnostic indisponible",
      code: "INTERNAL_ERROR",
      requestId: "support-12345678",
    });
    expect(String(errorLog.mock.calls[0]?.[0])).toContain("auction_sales_pkey");
  });

  it("journalise le succès, le rend privé et y renvoie l'identifiant de requête", async () => {
    const infoLog = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const route = apiRoute({ scope: "api.test", fallbackMessage: "x" }, async () => ({
      items: [1],
    }));
    const response = await route(request({ "x-request-id": "client-12345678" }));

    expect(await response.json()).toEqual({ items: [1] });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-request-id")).toBe("client-12345678");
    expect(JSON.parse(String(infoLog.mock.calls[0]?.[0]))).toMatchObject({
      scope: "api.test",
      status: 200,
    });
  });

  it("laisse un cache public posé par la route et n'y répète pas l'identifiant de requête", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    const route = apiRoute({ scope: "api.test", fallbackMessage: "x" }, async () =>
      Response.json({ ok: true }, { headers: { "cache-control": "public, s-maxage=60" } }),
    );
    const response = await route(request({ "x-request-id": "client-12345678" }));

    expect(response.headers.get("cache-control")).toBe("public, s-maxage=60");
    expect(response.headers.get("x-request-id")).toBeNull();
    expect(response.headers.get("vary")).toBeNull();
  });

  it("fusionne la forme de succès vide dans le corps d'erreur", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const route = apiRoute(
      { scope: "api.test", fallbackMessage: "x", emptyBody: { favorites: [] } },
      async () => {
        throw new Error("boom");
      },
    );
    expect(await (await route(request())).json()).toMatchObject({ ok: false, favorites: [] });
  });

  it("signale une erreur 5xx au suivi d'erreurs, sans message, adresse ni corps de requête", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const route = apiRoute({ scope: "api.test", fallbackMessage: "x" }, async (incoming) => {
      await incoming.json();
      throw Object.assign(new Error("Key (email)=(jean.dupont@exemple.fr) already exists"), {
        code: "23505",
      });
    });
    const response = await route(
      new Request("https://example.test/api/sales/123?email=jean.dupont@exemple.fr", {
        method: "POST",
        headers: { "x-request-id": "client-12345678", authorization: "Bearer secret" },
        body: JSON.stringify({ note: "Mme Martin" }),
      }),
    );

    expect(response.status).toBe(500);
    expect(report).toHaveBeenCalledTimes(1);
    const [error, context] = report.mock.calls[0] as [Error, unknown];
    expect(error).toMatchObject({ name: "Error", message: "23505" });
    expect(error.stack).toContain("api-route.test.ts");
    expect(context).toEqual({
      source: "route",
      route: "api.test",
      requestId: "client-12345678",
      extra: { method: "POST", status: 500 },
    });
    expect(`${error.stack} ${JSON.stringify(context)}`).not.toMatch(/dupont|Martin|secret|sales/i);
  });

  it("ne signale ni un succès ni une erreur 4xx", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await apiRoute({ scope: "api.test", fallbackMessage: "x" }, async () => ({}))(request());
    await failing(new ForbiddenError("Réservé"))(request());
    expect(report).not.toHaveBeenCalled();
  });

  it("garde la réponse quand le signalement échoue", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { reportError } =
      await vi.importActual<typeof import("@/lib/error-reporting")>("@/lib/error-reporting");
    const fetchImpl = vi.fn().mockRejectedValue(new Error("collecteur injoignable"));
    report.mockImplementation((error, context) =>
      reportError(error, context, { dsn: "https://cle@collecteur.test/1", fetchImpl }),
    );
    expect((await failing(new Error("boom"), "api.report-down")(request())).status).toBe(500);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await expect(report.mock.results[0]?.value).resolves.toBeNull();
  });

  it("signale une panne une fois par minute, par route et par code", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const outage = (code: string, scope = "api.outage") =>
      failing(Object.assign(new Error("panne"), { code }), scope)(request());

    for (let call = 0; call < 60; call += 1) await outage("57014");
    expect(report).toHaveBeenCalledTimes(1);
    await outage("08006");
    await outage("57014", "api.outage-other");
    expect(report).toHaveBeenCalledTimes(3);

    vi.advanceTimersByTime(60_000);
    await outage("57014");
    expect(report).toHaveBeenCalledTimes(4);
  });

  it("ne signale pas un 503 voulu, mais signale celui qui cache une panne", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const closed = await failing(new PublicApiError("Fermé.", 503), "api.closed")(request());
    expect(closed.status).toBe(503);
    expect(report).not.toHaveBeenCalled();

    const cause = new TypeError("fetch failed");
    await failing(new PublicApiError("Indisponible.", 503, { cause }), "api.closed")(request());
    expect(report).toHaveBeenCalledTimes(1);
  });
});
