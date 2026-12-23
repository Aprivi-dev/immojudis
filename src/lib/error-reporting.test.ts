import { describe, expect, it, vi } from "vitest";
import { buildErrorEnvelope, errorWithoutMessage, parseDsn, reportError } from "./error-reporting";

const dsn = "https://publickey@o123.ingest.example.io/456";

describe("error reporting", () => {
  it("lit un DSN Sentry et en déduit l'adresse d'ingestion", () => {
    expect(parseDsn(dsn)).toEqual({
      publicKey: "publickey",
      endpoint:
        "https://o123.ingest.example.io/api/456/envelope/?sentry_version=7&sentry_key=publickey",
    });
    expect(parseDsn("")).toBeNull();
    expect(parseDsn(undefined)).toBeNull();
    expect(parseDsn("pas un dsn")).toBeNull();
  });

  it("n'envoie rien tant qu'aucun DSN n'est configuré", async () => {
    const fetchImpl = vi.fn();
    const result = await reportError(new Error("boom"), {}, { dsn: "", fetchImpl });
    expect(result).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("envoie l'erreur avec le requestId, sans requête ni en-têtes", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    const id = await reportError(
      new Error("échec de lecture"),
      {
        source: "route",
        route: "/api/sales/[id]?token=secret",
        requestId: "req-123",
        digest: "d1",
      },
      { dsn, fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/api/456/envelope/");
    const lines = String(init.body).split("\n");
    const event = JSON.parse(lines[2]);
    expect(event.exception.values[0]).toMatchObject({ type: "Error", value: "échec de lecture" });
    expect(event.tags).toMatchObject({
      request_id: "req-123",
      digest: "d1",
      route: "/api/sales/[id]",
    });
    expect(JSON.stringify(event)).not.toContain("secret");
    expect(JSON.stringify(event)).not.toMatch(/cookie|authorization/i);
  });

  it("ne lève jamais d'erreur quand l'envoi échoue", async () => {
    const failing = vi.fn(async () => {
      throw new Error("réseau");
    });
    await expect(
      reportError(new Error("x"), {}, { dsn, fetchImpl: failing as unknown as typeof fetch }),
    ).resolves.toBeNull();
    const refused = vi.fn(async () => new Response("", { status: 429 }));
    await expect(
      reportError(new Error("x"), {}, { dsn, fetchImpl: refused as unknown as typeof fetch }),
    ).resolves.toBeNull();
  });

  it("réduit une erreur à son type, son code et sa pile, même quand le message imite une pile", () => {
    const error = Object.assign(new TypeError("Mme Martin\n    at 3 rue des Lilas"), {
      code: "57014",
    });
    const reduced = errorWithoutMessage(error);
    expect(reduced).toMatchObject({ name: "TypeError", message: "57014" });
    expect(reduced.stack).toMatch(/^TypeError: 57014\n\s+at .*error-reporting\.test\.ts/);
    expect(reduced.stack).not.toMatch(/Martin|Lilas/);

    // Le client Supabase rejette aussi des objets qui ne sont pas des `Error`.
    const plain = errorWithoutMessage({ message: "Mme Martin", code: "PGRST301" });
    expect(plain.stack).toBe("Error: PGRST301");
    expect(errorWithoutMessage("Mme Martin").stack).toBe("Error: unknown");
  });

  it("ne garde de la pile que des lignes de fichier quand le message a changé depuis la création", () => {
    for (const later of ["", "Mme Martin"]) {
      const error = new Error("Mme Martin\n    at 3 rue des Lilas\n    at 12:30:45");
      error.message = later;
      const { stack } = errorWithoutMessage(error);
      expect(stack).toMatch(/\n\s+at .*error-reporting\.test\.ts/);
      expect(stack).not.toMatch(/Martin|Lilas|12:30:45/);
    }
  });

  it("abandonne l'envoi après trois secondes", async () => {
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(AbortSignal.abort(new Error("délai dépassé")));
    const pending = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          if (init.signal?.aborted) reject(init.signal.reason);
        }),
    );
    try {
      await expect(
        reportError(new Error("x"), {}, { dsn, fetchImpl: pending as unknown as typeof fetch }),
      ).resolves.toBeNull();
      expect(timeout).toHaveBeenCalledWith(3_000);
      expect(pending).toHaveBeenCalledTimes(1);
    } finally {
      timeout.mockRestore();
    }
  });

  it("borne la taille du message", () => {
    const { body } = buildErrorEnvelope(new Error("a".repeat(5_000)));
    const event = JSON.parse(body.split("\n")[2]);
    expect(event.exception.values[0].value.length).toBe(1_000);
  });
});
