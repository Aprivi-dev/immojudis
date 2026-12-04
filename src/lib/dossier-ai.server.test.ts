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
      RateLimitError: original.default.RateLimitError,
    }),
  };
});
vi.mock("@/lib/env", () => ({ serverEnv: mocks.env }));

import Anthropic from "@anthropic-ai/sdk";
import {
  askDossierAi,
  dossierAiConfigured,
  dossierAiModel,
  DOSSIER_AI_DEFAULT_MODEL,
  DossierAiUnavailableError,
} from "./dossier-ai.server";

const schema = z.object({ found: z.boolean() });
const ask = () =>
  askDossierAi({ instructions: "Consigne", stable: "Pièces", question: "Question", schema });
const reason = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (error: { reason?: string }) => error.reason ?? "other",
  );

describe("askDossierAi", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.env.mockReturnValue({ dossierAi: { apiKey: "sk-test", model: undefined } });
  });

  it("is off without a key, and never builds a client", async () => {
    mocks.env.mockReturnValue({ dossierAi: { apiKey: " ", model: undefined } });
    expect(dossierAiConfigured()).toBe(false);
    expect(await reason(ask())).toBe("not_configured");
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

  it("turns a refusal, a cut answer and an empty output into « unavailable »", async () => {
    mocks.parse.mockResolvedValue({ stop_reason: "refusal", parsed_output: null });
    expect(await reason(ask())).toBe("refused");
    mocks.parse.mockResolvedValue({ stop_reason: "max_tokens", parsed_output: null });
    expect(await reason(ask())).toBe("truncated");
    mocks.parse.mockResolvedValue({ stop_reason: "end_turn", parsed_output: null });
    expect(await reason(ask())).toBe("unparsed");
  });

  it("turns the errors of the SDK into « unavailable », including an output it could not parse", async () => {
    mocks.parse.mockRejectedValue(
      new Anthropic.AnthropicError("Failed to parse structured output"),
    );
    expect(await reason(ask())).toBe("unparsed");
    mocks.parse.mockRejectedValue(new Anthropic.APIError(500, undefined, "boom", new Headers()));
    expect(await reason(ask())).toBe("provider_error");
    mocks.parse.mockRejectedValue(
      new Anthropic.RateLimitError(429, undefined, "slow", new Headers()),
    );
    expect(await reason(ask())).toBe("rate_limited");
  });

  it("keeps the provider's status and error type for the server log", async () => {
    mocks.parse.mockRejectedValue(
      new Anthropic.APIError(
        404,
        { type: "error", error: { type: "not_found_error", message: "model: inconnu" } },
        undefined,
        new Headers(),
      ),
    );
    const error = await ask().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DossierAiUnavailableError);
    expect((error as DossierAiUnavailableError).logLine).toBe(
      "provider_error status=404 type=not_found_error message=model: inconnu",
    );
    expect(new DossierAiUnavailableError("refused").logLine).toBe("refused");
  });

  it("lets an unknown error through", async () => {
    mocks.parse.mockRejectedValue(new TypeError("bug"));
    expect(await reason(ask())).toBe("other");
  });
});
