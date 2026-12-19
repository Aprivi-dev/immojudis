import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigurationError, PublicApiError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({ handle: vi.fn(), rpc: vi.fn() }));

vi.mock("@/lib/billing", () => ({ handleStripeWebhook: mocks.handle }));
// Compteur des refus (`billing-webhook-rejections.ts`) gardé réel : seule la base est simulée.
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));

import { POST } from "./route";

function post(headers: Record<string, string> = { "stripe-signature": "t=1,v1=abc" }) {
  return POST(
    new Request("https://immojudis.test/api/stripe/webhook", {
      method: "POST",
      body: '{"id":"evt_1"}',
      headers,
    }),
  );
}

describe("POST /api/stripe/webhook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    mocks.handle.mockResolvedValue({ eventId: "evt_1", type: "x", handled: true });
    mocks.rpc.mockResolvedValue({ data: null, error: null });
  });

  const recordedReasons = () =>
    mocks.rpc.mock.calls
      .filter(([name]) => name === "record_stripe_webhook_rejection")
      .map(([, args]) => (args as { p_reason: string }).p_reason);

  const signatureError = () =>
    Object.assign(new Error("No signatures found matching the expected signature"), {
      type: "StripeSignatureVerificationError",
    });

  it("acknowledges a handled event", async () => {
    const response = await post();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ received: true, eventId: "evt_1" });
    expect(mocks.handle).toHaveBeenCalledWith({
      payload: '{"id":"evt_1"}',
      signature: "t=1,v1=abc",
    });
    expect(recordedReasons()).toEqual([]);
  });

  it("answers 400 when the signature header is missing, and counts the rejection", async () => {
    const response = await post({});

    expect(response.status).toBe(400);
    expect(mocks.handle).not.toHaveBeenCalled();
    expect(recordedReasons()).toEqual(["signature_missing"]);
  });

  it("answers 400 when Stripe rejects the signature, and counts the rejection", async () => {
    mocks.handle.mockRejectedValue(signatureError());

    const response = await post();

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "INVALID_REQUEST" });
    expect(recordedReasons()).toEqual(["signature_invalid"]);
  });

  it("keeps the 400 when the rejection cannot be written, and logs the code without the detail", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "57014", message: "canceling statement", details: "row (secret)" },
    });

    const response = await post({});

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "INVALID_REQUEST" });
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
    const logged = vi.mocked(console.warn).mock.calls.map(([line]) => String(line));
    const failure = logged.find((line) => line.includes("rejection_record_failed"));
    expect(JSON.parse(failure ?? "{}")).toEqual({
      scope: "stripe-webhook",
      event: "rejection_record_failed",
      rejection: "signature_missing",
      failure: "rpc_error",
      code: "57014",
    });
  });

  it("keeps the 400 when the database call throws", async () => {
    mocks.handle.mockRejectedValue(signatureError());
    mocks.rpc.mockImplementation(() => {
      throw new Error("fetch failed");
    });

    const response = await post();

    expect(response.status).toBe(400);
    await vi.waitFor(() =>
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('"failure":"exception"')),
    );
  });

  // Le refus de mode est compté par `handleStripeWebhook` (billing.subscription-sync.test.ts).
  it("answers 400 when the event mode differs from the secret key mode (C3)", async () => {
    mocks.handle.mockRejectedValue(
      new PublicApiError(
        "Mode de l’événement Stripe différent de celui de la clé secrète : événement refusé.",
        400,
      ),
    );

    const response = await post();

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "INVALID_REQUEST" });
    expect(recordedReasons()).toEqual([]);
  });

  it("answers 500 on an internal failure so that Stripe retries", async () => {
    mocks.handle.mockRejectedValue(new Error("connection terminated unexpectedly"));

    const response = await post();

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({ code: "INTERNAL_ERROR" });
    expect(recordedReasons()).toEqual([]);
  });

  it("answers 500 even when the failure message looks like a business message", async () => {
    mocks.handle.mockRejectedValue(new Error("Impossible d'enregistrer l'événement."));

    const response = await post();

    expect(response.status).toBe(500);
  });

  it("answers 503 when the webhook is not configured", async () => {
    mocks.handle.mockRejectedValue(new ConfigurationError("Stripe webhook non configuré."));

    const response = await post();

    expect(response.status).toBe(503);
    expect(recordedReasons()).toEqual([]);
  });

  it("keeps the retryable status of an event still being processed", async () => {
    mocks.handle.mockRejectedValue(new PublicApiError("Événement en cours de traitement.", 503));

    const response = await post();

    expect(response.status).toBe(503);
  });
});
