import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted(() => ({
  env: vi.fn(),
  fetch: vi.fn(),
  refund: vi.fn(),
  after: vi.fn(),
  from: vi.fn(),
  insert: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ serverEnv: mocks.env }));
vi.mock("@/lib/rate-limit", () => ({ refundDailyOperation: mocks.refund }));
// `after()` simulé : ses rappels ne partent que quand un test les lance (`sentResponse`).
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: mocks.after,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      mocks.from(table);
      return { insert: mocks.insert };
    },
  },
}));

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { apiError, createApiRequestContext } from "@/lib/api-observability";
import type { DailyOperationCharge } from "@/lib/rate-limit";
import {
  askDossierAi,
  chargedDossierAiCall,
  dossierAiConfigured,
  dossierAiFailure,
  dossierAiModel,
  DOSSIER_AI_DEFAULT_MODEL,
  type DossierAiFailure,
  type DossierAiOperation,
  DossierAiUnavailableError,
} from "./dossier-ai.server";

/*
 * Le vrai client du SDK, avec un `fetch` simulé : aucun appel réseau. Le client lit `fetch` à sa
 * construction et le module le garde tant que la clé ne change pas : chaque test prend une clé neuve.
 */
let keyIndex = 0;
const useKey = (extra: Record<string, unknown> = {}) => {
  keyIndex += 1;
  mocks.env.mockReturnValue({
    dossierAi: { apiKey: `sk-test-${keyIndex}`, model: undefined, ...extra },
  });
};

const schema = z.object({ found: z.boolean() });
const ask = () =>
  askDossierAi({
    operation: "dossier_question",
    instructions: "Consigne",
    stable: "Pièces",
    question: "Question",
    schema,
  });

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const message = (stopReason: string, content: { type: "text"; text: string }[]) =>
  json(200, {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "modele",
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  });
const text = (value: string) => [{ type: "text" as const, text: value }];
const providerError = (
  status: number,
  type: string,
  messageText: string,
  headers: Record<string, string> = {},
  details?: Record<string, string>,
) =>
  json(
    status,
    { type: "error", error: { type, message: messageText, ...(details ? { details } : {}) } },
    headers,
  );

/** Les champs que l'échec ajoute à la ligne de journal de la requête, ou `null` s'il n'est pas rangé. */
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof DossierAiUnavailableError ? error.logFields : null),
  );
/** L'erreur levée, telle quelle. */
const caught = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

describe("askDossierAi", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("fetch", mocks.fetch);
    useKey();
  });

  it("is off without a key, and never calls the provider", async () => {
    mocks.env.mockReturnValue({ dossierAi: { apiKey: " ", model: undefined } });
    expect(dossierAiConfigured()).toBe(false);
    expect(await failure(ask())).toEqual({ aiFailure: "not_configured" });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("sends exactly the request that messages.parse sent", async () => {
    mocks.fetch.mockImplementation(async () => message("end_turn", text('{"found":true}')));
    expect(await ask()).toEqual({ found: true });
    const [ourUrl, ours] = mocks.fetch.mock.calls[0] as [string, RequestInit];

    // La requête d'avant : `messages.parse`, mêmes réglages du client, mêmes paramètres.
    const reference = new Anthropic({
      apiKey: `sk-test-${keyIndex}`,
      timeout: 45_000,
      maxRetries: 0,
    });
    await reference.messages.parse({
      model: DOSSIER_AI_DEFAULT_MODEL,
      max_tokens: 6_000,
      system: [
        { type: "text", text: "Consigne" },
        { type: "text", text: "Pièces", cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: "Question" }],
      output_config: { format: zodOutputFormat(schema) },
    });
    const [theirUrl, theirs] = mocks.fetch.mock.calls[1] as [string, RequestInit];

    expect(ourUrl).toBe(theirUrl);
    expect(ours.method).toBe(theirs.method);
    expect(ours.body).toBe(theirs.body);
    const headers = (init: RequestInit) =>
      Object.fromEntries(
        [...new Headers(init.headers).entries()].filter(([name]) => name !== "user-agent"),
      );
    expect(headers(ours)).toEqual(headers(theirs));
    expect(JSON.parse(String(ours.body))).toMatchObject({
      model: DOSSIER_AI_DEFAULT_MODEL,
      system: [{ text: "Consigne" }, { text: "Pièces", cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: "Question" }],
      output_config: { format: { type: "json_schema" } },
    });
  });

  it("names the workspace in a header when one is configured", async () => {
    mocks.fetch.mockImplementation(async () => message("end_turn", text('{"found":true}')));
    useKey({ workspaceId: " wrkspc_01 " });
    await ask();
    expect(new Headers(mocks.fetch.mock.lastCall?.[1]?.headers).get("anthropic-workspace-id")).toBe(
      "wrkspc_01",
    );

    useKey();
    await ask();
    expect(new Headers(mocks.fetch.mock.lastCall?.[1]?.headers).has("anthropic-workspace-id")).toBe(
      false,
    );
  });

  it("never retries, and gives up after 45 s: a second attempt would outlast the route", async () => {
    mocks.fetch.mockImplementation(async () =>
      providerError(529, "overloaded_error", "Overloaded"),
    );
    await failure(ask());
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(new Headers(mocks.fetch.mock.lastCall?.[1]?.headers).get("x-stainless-timeout")).toBe(
      "45",
    );
  });

  it("uses the configured model when there is one", () => {
    useKey({ model: " claude-haiku-5-5 " });
    expect(dossierAiModel()).toBe("claude-haiku-5-5");
  });

  it("ranks a cut answer and a refusal under their own cause", async () => {
    mocks.fetch.mockImplementation(async () => message("max_tokens", text('{"found": tr')));
    expect(await failure(ask())).toEqual({ aiFailure: "unreadable", aiUnreadable: "max_tokens" });
    mocks.fetch.mockImplementation(async () =>
      message("refusal", text("Je ne peux pas répondre.")),
    );
    expect(await failure(ask())).toEqual({ aiFailure: "unreadable", aiUnreadable: "refusal" });
  });

  it("ranks an empty answer and an answer out of format, without keeping their text", async () => {
    mocks.fetch.mockImplementation(async () => message("end_turn", []));
    expect(await failure(ask())).toEqual({ aiFailure: "unreadable", aiUnreadable: "empty" });

    mocks.fetch.mockImplementation(async () =>
      message("end_turn", text("Le bien appartient à M. Jean Dupont, 3 rue des Lilas.")),
    );
    const notJson = await caught(ask());
    expect((notJson as DossierAiUnavailableError).logFields).toEqual({
      aiFailure: "unreadable",
      aiUnreadable: "parse",
    });
    expect((notJson as Error).message).not.toContain("Dupont");

    mocks.fetch.mockImplementation(async () => message("end_turn", text('{"found":"Dupont"}')));
    expect(await failure(ask())).toEqual({ aiFailure: "unreadable", aiUnreadable: "parse" });
  });

  it("ranks our timeout, and the provider's 408, 504 and timeout_error, as a timeout", async () => {
    mocks.fetch.mockImplementation(async () => {
      throw new DOMException("This operation was aborted", "AbortError");
    });
    expect(await failure(ask())).toEqual({ aiFailure: "timeout" });

    mocks.fetch.mockImplementation(
      async () =>
        new Response("<html>Gateway Timeout</html>", {
          status: 504,
          headers: { "content-type": "text/html" },
        }),
    );
    expect(await failure(ask())).toEqual({ aiFailure: "timeout", providerStatus: 504 });

    mocks.fetch.mockImplementation(async () =>
      providerError(408, "timeout_error", "Request timed out"),
    );
    expect(await failure(ask())).toEqual({
      aiFailure: "timeout",
      providerStatus: 408,
      aiErrorType: "timeout_error",
    });
  });

  it("ranks the provider's limit apart from its other errors", async () => {
    mocks.fetch.mockImplementation(async () => providerError(429, "rate_limit_error", "slow down"));
    expect(await failure(ask())).toEqual({
      aiFailure: "rate_limited",
      providerStatus: 429,
      aiErrorType: "rate_limit_error",
    });

    mocks.fetch.mockImplementation(async () =>
      providerError(529, "overloaded_error", "Overloaded"),
    );
    expect(await failure(ask())).toEqual({
      aiFailure: "provider_error",
      providerStatus: 529,
      aiErrorType: "overloaded_error",
    });
  });

  it("keeps the provider's request id and a known error code, never its message", async () => {
    mocks.fetch.mockImplementation(async () =>
      providerError(
        400,
        "invalid_request_error",
        "Your credit balance is too low",
        { "request-id": "req_011ABC" },
        { error_code: "credit_balance_too_low" },
      ),
    );
    const unknownCode = await caught(ask());
    expect((unknownCode as DossierAiUnavailableError).logFields).toEqual({
      aiFailure: "provider_error",
      providerStatus: 400,
      aiErrorType: "invalid_request_error",
      providerRequestId: "req_011ABC",
    });
    expect(JSON.stringify((unknownCode as DossierAiUnavailableError).logFields)).not.toContain(
      "credit",
    );

    mocks.fetch.mockImplementation(async () =>
      providerError(
        400,
        "invalid_request_error",
        "Spend limit reached",
        { "request-id": "req abc / Jean Dupont" },
        { error_code: "enforced_spend_limit_reached" },
      ),
    );
    expect(await failure(ask())).toEqual({
      aiFailure: "provider_error",
      providerStatus: 400,
      aiErrorType: "invalid_request_error",
      providerErrorCode: "enforced_spend_limit_reached",
    });
  });

  it("writes « other » for an error type outside the provider's list", async () => {
    mocks.fetch.mockImplementation(async () => providerError(400, "jean.dupont", "x"));
    expect(await failure(ask())).toEqual({
      aiFailure: "provider_error",
      providerStatus: 400,
      aiErrorType: "other",
    });
  });

  it("ranks a refused connection as a provider error", async () => {
    mocks.fetch.mockImplementation(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await failure(ask())).toEqual({ aiFailure: "provider_error" });
  });

  it("lets an error of our own through, as a bug and not as a provider failure", async () => {
    const error = await caught(
      askDossierAi({
        operation: "dossier_question",
        instructions: "Consigne",
        stable: "Pièces",
        question: "Question",
        schema: z.object({ when: z.date() }),
      }),
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(DossierAiUnavailableError);
    expect(mocks.fetch).not.toHaveBeenCalled();

    expect(dossierAiFailure(new Anthropic.AnthropicError("Could not derive a JSON Schema"))).toBe(
      null,
    );
    expect(dossierAiFailure(new TypeError("bug"))).toBe(null);
    expect(dossierAiFailure(new Anthropic.CredentialsError("no key"))?.logFields).toEqual({
      aiFailure: "not_configured",
    });
  });
});

describe("chargedDossierAiCall", () => {
  const charge: DailyOperationCharge = {
    windowStartedAt: "2026-12-10T00:00:00.000Z",
    user: { userId: "user-1", bucketKey: "daily.listingGaps" },
    buckets: [],
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.refund.mockResolvedValue(undefined);
  });

  it("gives the daily count back when nothing left, or the provider refused it on its side", async () => {
    const refunded = [
      new DossierAiUnavailableError("not_configured"),
      new DossierAiUnavailableError("rate_limited", { status: 429 }),
      ...[401, 403, 500, 503, 529].map(
        (status) => new DossierAiUnavailableError("provider_error", { status }),
      ),
    ];
    for (const error of refunded) {
      mocks.refund.mockClear();
      await expect(chargedDossierAiCall(charge, () => Promise.reject(error))).rejects.toBe(error);
      expect(mocks.refund).toHaveBeenCalledWith(charge);
    }
  });

  it("keeps the count of what the question can provoke, and of a cut connection", async () => {
    const counted = [
      // Le contenu envoyé est refusé : une question trop longue ou mal formée peut le provoquer.
      new DossierAiUnavailableError("provider_error", {
        status: 400,
        type: "invalid_request_error",
      }),
      new DossierAiUnavailableError("provider_error", { status: 413, type: "request_too_large" }),
      new DossierAiUnavailableError("provider_error", { status: 404, type: "not_found_error" }),
      // Pas de statut HTTP : la requête a pu partir, et être facturée.
      new DossierAiUnavailableError("provider_error"),
      new DossierAiUnavailableError("rate_limited"),
    ];
    for (const error of counted) {
      await expect(chargedDossierAiCall(charge, () => Promise.reject(error))).rejects.toBe(error);
    }
    expect(mocks.refund).not.toHaveBeenCalled();
  });

  it("decides from the provider's real answer: 529 given back, 400 and a cut connection counted", async () => {
    vi.stubGlobal("fetch", mocks.fetch);
    useKey();
    const charged = () => chargedDossierAiCall(charge, ask).catch(() => undefined);

    mocks.fetch.mockImplementation(async () =>
      providerError(529, "overloaded_error", "Overloaded"),
    );
    await charged();
    expect(mocks.refund).toHaveBeenCalledTimes(1);

    mocks.refund.mockClear();
    mocks.fetch.mockImplementation(async () =>
      providerError(400, "invalid_request_error", "prompt is too long"),
    );
    await charged();
    mocks.fetch.mockImplementation(async () =>
      providerError(413, "request_too_large", "too large"),
    );
    await charged();
    mocks.fetch.mockImplementation(async () => {
      throw new TypeError("fetch failed");
    });
    await charged();
    expect(mocks.refund).not.toHaveBeenCalled();
  });

  it("keeps the count of a call that succeeded, timed out or was answered unreadably", async () => {
    expect(await chargedDossierAiCall(charge, async () => "réponse")).toBe("réponse");
    for (const reason of ["timeout", "unreadable"] as const) {
      const error = new DossierAiUnavailableError(reason);
      await expect(chargedDossierAiCall(charge, () => Promise.reject(error))).rejects.toBe(error);
    }
    await expect(
      chargedDossierAiCall(charge, () => Promise.reject(new Error("database down"))),
    ).rejects.toThrow("database down");
    expect(mocks.refund).not.toHaveBeenCalled();
  });
});

describe("journal d'un échec", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("fetch", mocks.fetch);
    useKey();
  });

  it("writes one structured line, without the provider's text or the listing's", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const listing = "Appartement libre, propriété de Mme Claire Martin, 12 rue des Lilas";
    mocks.fetch.mockImplementation(async () =>
      providerError(400, "invalid_request_error", `messages.0: bad text « ${listing} »`, {
        "request-id": "req_011XYZ",
      }),
    );
    const api = createApiRequestContext(
      new Request("https://example.test/api", { headers: { "x-request-id": "client-12345678" } }),
      "listing-gaps",
    );
    const error = await caught(
      askDossierAi({
        operation: "listing_gaps",
        instructions: "Consigne",
        stable: listing,
        question: "Question",
        schema,
      }),
    );
    const response = apiError(error, api, { fallbackMessage: "Comparaison indisponible." });

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "Comparaison indisponible." });
    expect(logged).toHaveBeenCalledTimes(1);
    const line = String(logged.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({
      scope: "listing-gaps",
      requestId: "client-12345678",
      status: 503,
      durationMs: expect.any(Number),
      aiFailure: "provider_error",
      providerStatus: 400,
      aiErrorType: "invalid_request_error",
      providerRequestId: "req_011XYZ",
    });
    expect(line).not.toContain("Martin");
    expect(line).not.toContain("Lilas");
    expect(line).not.toContain("bad text");
  });
});

describe("issue de chaque appel, pour l'alerte d'exploitation", () => {
  /** Lance les rappels reçus par `after()`, comme une fois la réponse envoyée au compte. */
  const sentResponse = async () => {
    for (const [callback] of mocks.after.mock.calls) await (callback as () => Promise<void>)();
  };
  /** La seule ligne écrite dans `dossier_ai_call_outcomes` depuis le dernier `mockClear`. */
  const written = () => {
    expect(mocks.from).toHaveBeenCalledWith("dossier_ai_call_outcomes");
    expect(mocks.insert).toHaveBeenCalledTimes(1);
    return mocks.insert.mock.calls[0]?.[0] as Record<string, unknown>;
  };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal("fetch", mocks.fetch);
    useKey();
    mocks.insert.mockResolvedValue({ error: null });
  });

  it("writes a success once the response is sent, never before", async () => {
    mocks.fetch.mockImplementation(async () => message("end_turn", text('{"found":true}')));
    expect(await ask()).toEqual({ found: true });
    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(mocks.insert).not.toHaveBeenCalled();

    await sentResponse();
    expect(written()).toEqual({
      operation: "dossier_question",
      outcome: "succeeded",
      provider_status: null,
    });
  });

  it("writes the failure category and the provider's status, never the request or the answer", async () => {
    const cases: [() => Promise<Response>, Record<string, unknown>][] = [
      [
        async () => providerError(529, "overloaded_error", "Overloaded: Jean Dupont"),
        { outcome: "provider_error", provider_status: 529 },
      ],
      [
        async () => providerError(429, "rate_limit_error", "slow down"),
        { outcome: "rate_limited", provider_status: 429 },
      ],
      [
        async () => {
          throw new DOMException("This operation was aborted", "AbortError");
        },
        { outcome: "timeout", provider_status: null },
      ],
      [
        async () => message("end_turn", text("Le bien appartient à M. Jean Dupont.")),
        { outcome: "unreadable", provider_status: null },
      ],
    ];
    for (const [answer, outcome] of cases) {
      mocks.after.mockClear();
      mocks.from.mockClear();
      mocks.insert.mockClear();
      mocks.fetch.mockImplementation(answer);
      expect(await caught(ask())).toBeInstanceOf(DossierAiUnavailableError);
      await sentResponse();
      const row = written();
      expect(row).toEqual({ operation: "dossier_question", ...outcome });
      expect(JSON.stringify(row)).not.toMatch(/Dupont|Pièces|Question|Consigne/);
    }
  });

  it("writes a missing key as not_configured", async () => {
    mocks.env.mockReturnValue({ dossierAi: { apiKey: " ", model: undefined } });
    await caught(ask());
    await sentResponse();
    expect(written()).toEqual({
      operation: "dossier_question",
      outcome: "not_configured",
      provider_status: null,
    });
  });

  it("writes nothing for an error of our own: it is not an outcome of the call", async () => {
    await caught(
      askDossierAi({
        operation: "listing_gaps",
        instructions: "Consigne",
        stable: "Pièces",
        question: "Question",
        schema: z.object({ when: z.date() }),
      }),
    );
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("keeps the answer when the write is refused, and logs the database code only", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.insert.mockResolvedValue({
      error: {
        code: "23514",
        message: 'new row for relation "dossier_ai_call_outcomes" violates check constraint',
        details: "Failing row contains (Jean Dupont).",
      },
    });
    mocks.fetch.mockImplementation(async () => message("end_turn", text('{"found":true}')));
    expect(await ask()).toEqual({ found: true });

    await expect(sentResponse()).resolves.toBeUndefined();
    expect(warned).toHaveBeenCalledTimes(1);
    const line = String(warned.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toEqual({
      scope: "dossier-ai",
      event: "call_outcome_write_failed",
      operation: "dossier_question",
      outcome: "succeeded",
      reason: "insert_error",
      code: "23514",
    });
    expect(line).not.toMatch(/Dupont|violates/);
  });

  it("keeps the answer when the write throws, without its message in the log", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.insert.mockRejectedValue(new Error("fetch failed for Jean Dupont"));
    mocks.fetch.mockImplementation(async () =>
      providerError(529, "overloaded_error", "Overloaded"),
    );
    expect(await failure(ask())).toMatchObject({ aiFailure: "provider_error" });

    await expect(sentResponse()).resolves.toBeUndefined();
    const line = String(warned.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toEqual({
      scope: "dossier-ai",
      event: "call_outcome_write_failed",
      operation: "dossier_question",
      outcome: "provider_error",
      reason: "exception",
      code: null,
    });
    expect(line).not.toContain("Dupont");
  });

  it("writes at once outside a request, still without making the call wait", async () => {
    mocks.after.mockImplementation(() => {
      throw new Error("`after` was called outside a request scope.");
    });
    let finishWrite: (value: { error: null }) => void = () => undefined;
    mocks.insert.mockReturnValue(new Promise((resolve) => (finishWrite = resolve)));
    mocks.fetch.mockImplementation(async () => message("end_turn", text('{"found":true}')));

    // L'écriture reste en suspens : la réponse arrive quand même.
    expect(await ask()).toEqual({ found: true });
    expect(written()).toEqual({
      operation: "dossier_question",
      outcome: "succeeded",
      provider_status: null,
    });
    finishWrite({ error: null });
  });
});

describe("listes fermées de dossier_ai_call_outcomes dans la base", () => {
  /** Toutes les issues et opérations que le code peut écrire : un oubli ici ne compile pas. */
  const OUTCOMES = {
    succeeded: true,
    not_configured: true,
    timeout: true,
    rate_limited: true,
    provider_error: true,
    unreadable: true,
  } satisfies Record<"succeeded" | DossierAiFailure, true>;
  const OPERATIONS = {
    listing_gaps: true,
    dossier_question: true,
  } satisfies Record<DossierAiOperation, true>;

  const sql = readFileSync(
    "supabase/migrations/20261213100200_dossier_ai_call_outcomes.sql",
    "utf8",
  ).replace(/--.*$/gm, "");
  /** Les valeurs de la contrainte `<colonne> in (…)` de la table. */
  const constraintValues = (column: string) => {
    const list = new RegExp(`\\b${column} in \\(([^)]*)\\)`).exec(sql)?.[1];
    expect(list, `contrainte ${column} in (…)`).toBeDefined();
    return [...(list ?? "").matchAll(/'([^']*)'/g)].map(([, value]) => value).sort();
  };

  it("lists exactly the outcomes the code can record (migration 20261213100200)", () => {
    expect(constraintValues("outcome")).toEqual(Object.keys(OUTCOMES).sort());
  });

  it("lists exactly the operations the code can record (migration 20261213100200)", () => {
    expect(constraintValues("operation")).toEqual(Object.keys(OPERATIONS).sort());
  });
});
