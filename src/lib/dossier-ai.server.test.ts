import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted(() => ({ parse: vi.fn(), options: vi.fn(), env: vi.fn() }));

vi.mock("@anthropic-ai/sdk", async (importOriginal) => {
  const original = await importOriginal<typeof import("@anthropic-ai/sdk")>();
  class FakeClient {
    messages = { parse: mocks.parse };
    constructor(options: unknown) {
      mocks.options(options);
    }
  }
  return {
    ...original,
    default: Object.assign(FakeClient, {
      AnthropicError: original.default.AnthropicError,
      APIError: original.default.APIError,
      APIConnectionTimeoutError: original.default.APIConnectionTimeoutError,
      CredentialsError: original.default.CredentialsError,
      RateLimitError: original.default.RateLimitError,
    }),
  };
});
vi.mock("@/lib/env", () => ({ serverEnv: mocks.env }));

import Anthropic from "@anthropic-ai/sdk";
import { apiError, createApiRequestContext } from "@/lib/api-observability";
import {
  askDossierAi,
  dossierAiConfigured,
  dossierAiFailure,
  dossierAiModel,
  DOSSIER_AI_DEFAULT_MODEL,
  DossierAiUnavailableError,
  noteDossierAiFailure,
} from "./dossier-ai.server";

const schema = z.object({ found: z.boolean() });
const ask = () =>
  askDossierAi({ instructions: "Consigne", stable: "Pièces", question: "Question", schema });
/** Les champs que l'échec ajoute à la ligne de journal de la requête. */
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof DossierAiUnavailableError ? error.logFields : null),
  );
const providerError = (status: number, type: string, message: string) =>
  new Anthropic.APIError(
    status,
    { type: "error", error: { type, message } },
    undefined,
    new Headers(),
  );

describe("askDossierAi", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.env.mockReturnValue({ dossierAi: { apiKey: "sk-test", model: undefined } });
  });

  it("is off without a key, and never builds a client", async () => {
    mocks.env.mockReturnValue({ dossierAi: { apiKey: " ", model: undefined } });
    expect(dossierAiConfigured()).toBe(false);
    expect(await failure(ask())).toEqual({ aiFailure: "not_configured" });
    expect(mocks.parse).not.toHaveBeenCalled();
  });

  it("names the workspace in a header when one is configured", async () => {
    mocks.parse.mockResolvedValue({ stop_reason: "end_turn", parsed_output: { found: true } });
    mocks.env.mockReturnValue({
      dossierAi: { apiKey: "sk-test", model: undefined, workspaceId: " wrkspc_01 " },
    });
    await ask();
    expect(mocks.options).toHaveBeenLastCalledWith(
      expect.objectContaining({ defaultHeaders: { "anthropic-workspace-id": "wrkspc_01" } }),
    );

    mocks.env.mockReturnValue({ dossierAi: { apiKey: "sk-test", model: undefined } });
    await ask();
    expect(mocks.options.mock.lastCall?.[0]).not.toHaveProperty("defaultHeaders");
  });

  it("sends the instructions, then the documents as a cached block, then the question", async () => {
    mocks.parse.mockResolvedValue({ stop_reason: "end_turn", parsed_output: { found: true } });

    expect(await ask()).toEqual({ found: true });
    const request = mocks.parse.mock.calls[0][0];
    expect(request.model).toBe(DOSSIER_AI_DEFAULT_MODEL);
    expect(request.system).toEqual([
      { type: "text", text: "Consigne" },
      { type: "text", text: "Pièces", cache_control: { type: "ephemeral" } },
    ]);
    expect(request.messages).toEqual([{ role: "user", content: "Question" }]);
  });

  it("never retries: a second attempt after a timeout would outlast the route", async () => {
    mocks.env.mockReturnValue({ dossierAi: { apiKey: "sk-other", model: undefined } });
    mocks.parse.mockResolvedValue({ stop_reason: "end_turn", parsed_output: { found: true } });
    await ask();
    expect(mocks.options).toHaveBeenCalledWith(
      expect.objectContaining({ maxRetries: 0, timeout: 45_000 }),
    );
  });

  it("uses the configured model when there is one", () => {
    mocks.env.mockReturnValue({ dossierAi: { apiKey: "sk-test", model: " claude-haiku-5-5 " } });
    expect(dossierAiModel()).toBe("claude-haiku-5-5");
  });

  it("ranks a refusal, a cut answer and an empty output as an unreadable answer", async () => {
    mocks.parse.mockResolvedValue({ stop_reason: "refusal", parsed_output: null });
    expect(await failure(ask())).toEqual({ aiFailure: "unreadable", aiErrorType: "refusal" });
    mocks.parse.mockResolvedValue({ stop_reason: "max_tokens", parsed_output: null });
    expect(await failure(ask())).toEqual({
      aiFailure: "unreadable",
      aiErrorType: "max_tokens",
    });
    mocks.parse.mockResolvedValue({ stop_reason: "end_turn", parsed_output: null });
    expect(await failure(ask())).toEqual({ aiFailure: "unreadable", aiErrorType: "empty" });
  });

  it("ranks an output the SDK could not parse as unreadable, without keeping its text", async () => {
    mocks.parse.mockRejectedValue(
      new Anthropic.AnthropicError(
        "Failed to parse structured output: « Appartement de M. Jean Dupont, 3 rue des Lilas »",
      ),
    );
    const error = await ask().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DossierAiUnavailableError);
    expect((error as DossierAiUnavailableError).logFields).toEqual({
      aiFailure: "unreadable",
      aiErrorType: "parse",
    });
    expect((error as Error).message).not.toContain("Dupont");
  });

  it("ranks a timeout, ours or the provider's, apart from the other errors", async () => {
    mocks.parse.mockRejectedValue(new Anthropic.APIConnectionTimeoutError());
    expect(await failure(ask())).toEqual({ aiFailure: "timeout" });
    mocks.parse.mockRejectedValue(providerError(504, "timeout_error", "Request timed out"));
    expect(await failure(ask())).toEqual({
      aiFailure: "timeout",
      providerStatus: 504,
      aiErrorType: "timeout_error",
    });
  });

  it("ranks the provider's limit apart from its other errors", async () => {
    mocks.parse.mockRejectedValue(
      new Anthropic.RateLimitError(
        429,
        { type: "error", error: { type: "rate_limit_error", message: "slow down" } },
        undefined,
        new Headers(),
      ),
    );
    expect(await failure(ask())).toEqual({
      aiFailure: "rate_limited",
      providerStatus: 429,
      aiErrorType: "rate_limit_error",
    });
    mocks.parse.mockRejectedValue(providerError(529, "overloaded_error", "Overloaded"));
    expect(await failure(ask())).toEqual({
      aiFailure: "provider_error",
      providerStatus: 529,
      aiErrorType: "overloaded_error",
    });
    mocks.parse.mockRejectedValue(new Anthropic.APIError(500, undefined, "boom", new Headers()));
    expect(await failure(ask())).toEqual({ aiFailure: "provider_error", providerStatus: 500 });
  });

  it("ranks missing credentials as a missing configuration", () => {
    expect(dossierAiFailure(new Anthropic.CredentialsError("no key"))?.logFields).toEqual({
      aiFailure: "not_configured",
    });
  });

  it("keeps the provider's error type only when it reads as a code, never a sentence", async () => {
    mocks.parse.mockRejectedValue(providerError(400, "invalid request: Jean Dupont", "x"));
    expect(await failure(ask())).toEqual({ aiFailure: "provider_error", providerStatus: 400 });
    mocks.parse.mockRejectedValue(providerError(400, "x".repeat(41), "x"));
    expect(await failure(ask())).toEqual({ aiFailure: "provider_error", providerStatus: 400 });
  });

  it("lets an unknown error through", async () => {
    mocks.parse.mockRejectedValue(new TypeError("bug"));
    const error = await ask().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TypeError);
    expect(dossierAiFailure(error)).toBeNull();
  });
});

describe("noteDossierAiFailure", () => {
  const request = () =>
    new Request("https://example.test/api", { headers: { "x-request-id": "client-12345678" } });

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.env.mockReturnValue({ dossierAi: { apiKey: "sk-test", model: undefined } });
  });

  it("writes one structured line per failure, without the provider's text or the listing's", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const listing = "Appartement libre, propriété de Mme Claire Martin, 12 rue des Lilas";
    mocks.parse.mockRejectedValue(
      providerError(400, "invalid_request_error", `messages.0: bad text « ${listing} »`),
    );
    const api = createApiRequestContext(request(), "listing-gaps");
    const caught = await askDossierAi({
      instructions: "Consigne",
      stable: listing,
      question: "Question",
      schema,
    }).catch((error: unknown) => noteDossierAiFailure(api, error));
    const response = apiError(caught, api, { fallbackMessage: "Comparaison indisponible." });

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
    });
    expect(line).not.toContain("Martin");
    expect(line).not.toContain("Lilas");
    expect(line).not.toContain("bad text");
  });

  it("leaves an error that does not come from the model untouched", () => {
    const api = createApiRequestContext(request(), "listing-gaps");
    const error = new Error("database down");
    expect(noteDossierAiFailure(api, error)).toBe(error);
    expect(api.logFields).toBeUndefined();
  });
});
