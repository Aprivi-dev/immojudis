import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigurationError, PublicApiError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  reconcile: vi.fn(),
  rpc: vi.fn(),
  after: vi.fn(),
  tasks: [] as Array<() => Promise<void>>,
}));

vi.mock("@/lib/billing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing")>()),
  handleStripeWebhook: mocks.handle,
}));
vi.mock("@/lib/billing-reconciliation", () => ({ runBillingReconciliationJob: mocks.reconcile }));
// `after()` n'existe que dans une requête : le test garde les tâches et les lance à la main.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: mocks.after,
}));
// Compteur des refus (`billing-webhook-rejections.ts`) gardé réel : seule la base est simulée.
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));

import { StripeEventModeMismatchError } from "@/lib/billing";
import { maxDuration, POST } from "./route";

function post(headers: Record<string, string> = { "stripe-signature": "t=1,v1=abc" }) {
  return POST(
    new Request("https://immojudis.test/api/stripe/webhook", {
      method: "POST",
      body: '{"id":"evt_1"}',
      headers,
    }),
  );
}

async function runAfterTasks() {
  await Promise.all(mocks.tasks.splice(0).map((task) => task()));
}

const recordedReasons = () =>
  mocks.rpc.mock.calls
    .filter(([name]) => name === "record_stripe_webhook_rejection")
    .map(([, args]) => (args as { p_reason: string }).p_reason);

const signatureError = () =>
  Object.assign(new Error("No signatures found matching the expected signature"), {
    type: "StripeSignatureVerificationError",
  });

const loggedFailures = () =>
  vi
    .mocked(console.warn)
    .mock.calls.map(([line]) => String(line))
    .filter((line) => line.includes("rejection_record_failed"))
    .map((line) => JSON.parse(line));

// L'échantillonnage de `signature_missing` garde l'instant de sa dernière écriture d'un test à
// l'autre : chaque test part une heure plus tard que le précédent.
let clock = Date.parse("2026-12-20T10:00:00Z");
vi.useFakeTimers({ toFake: ["Date"] });
afterAll(() => vi.useRealTimers());

describe("POST /api/stripe/webhook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.tasks.length = 0;
    clock += 60 * 60_000;
    vi.setSystemTime(clock);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    mocks.after.mockImplementation((task: () => Promise<void>) => {
      mocks.tasks.push(task);
    });
    mocks.handle.mockResolvedValue({ eventId: "evt_1", type: "x", handled: true });
    mocks.rpc.mockResolvedValue({ data: null, error: null });
  });

  it("acknowledges a handled event", async () => {
    const response = await post();
    await runAfterTasks();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ received: true, eventId: "evt_1" });
    expect(mocks.handle).toHaveBeenCalledWith({
      payload: '{"id":"evt_1"}',
      signature: "t=1,v1=abc",
      reportFailedRefund: expect.any(Function),
    });
    expect(recordedReasons()).toEqual([]);
  });

  it("answers 400 when the signature header is missing, and counts the rejection after the response", async () => {
    const response = await post({});

    expect(response.status).toBe(400);
    expect(mocks.handle).not.toHaveBeenCalled();
    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).not.toHaveBeenCalled();

    await runAfterTasks();
    expect(recordedReasons()).toEqual(["signature_missing"]);
  });

  it("writes at most one missing-signature rejection per minute", async () => {
    await post({});
    vi.setSystemTime(clock + 59_999);
    await post({});
    await runAfterTasks();
    expect(recordedReasons()).toEqual(["signature_missing"]);

    vi.setSystemTime(clock + 60_000);
    const response = await post({});
    await runAfterTasks();

    expect(response.status).toBe(400);
    expect(recordedReasons()).toEqual(["signature_missing", "signature_missing"]);
  });

  it("answers 400 when Stripe rejects the signature, and counts every rejection", async () => {
    mocks.handle.mockRejectedValue(signatureError());

    const first = await post();
    await post();
    await runAfterTasks();

    expect(first.status).toBe(400);
    await expect(first.json()).resolves.toMatchObject({ code: "INVALID_REQUEST" });
    expect(recordedReasons()).toEqual(["signature_invalid", "signature_invalid"]);
  });

  it("answers 400 with its message when the event mode differs from the secret key mode, and counts every rejection", async () => {
    mocks.handle.mockRejectedValue(new StripeEventModeMismatchError());

    const first = await post();
    await post();
    await runAfterTasks();

    expect(first.status).toBe(400);
    await expect(first.json()).resolves.toMatchObject({
      code: "INVALID_REQUEST",
      error: "Mode de l’événement Stripe différent de celui de la clé secrète : événement refusé.",
    });
    expect(recordedReasons()).toEqual(["mode_mismatch", "mode_mismatch"]);
  });

  it("answers without waiting for a rejection write that never ends", async () => {
    mocks.after.mockImplementation((task: () => Promise<void>) => void task());
    mocks.rpc.mockReturnValue(new Promise(() => {}));

    const response = await post({});

    expect(response.status).toBe(400);
    expect(recordedReasons()).toEqual(["signature_missing"]);
  });

  it.each([
    ["a database code", "57014", "57014"],
    ["a code with spaces or special characters", 'bad code"; <x>', "unknown"],
  ])(
    "keeps the 400 when the rejection cannot be written, and logs %s without the detail",
    async (_label, code, logged) => {
      mocks.rpc.mockResolvedValue({
        data: null,
        error: { code, message: "canceling statement", details: "row (secret)" },
      });

      const response = await post({});
      await runAfterTasks();

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ code: "INVALID_REQUEST" });
      expect(loggedFailures()).toEqual([
        {
          scope: "stripe-webhook",
          event: "rejection_record_failed",
          rejection: "signature_missing",
          failure: "rpc_error",
          code: logged,
        },
      ]);
    },
  );

  it("keeps the 400 when the database call throws, and logs the error name", async () => {
    mocks.handle.mockRejectedValue(signatureError());
    mocks.rpc.mockImplementation(() => {
      throw new TypeError("fetch failed");
    });

    const response = await post();
    await runAfterTasks();

    expect(response.status).toBe(400);
    expect(loggedFailures()).toEqual([
      {
        scope: "stripe-webhook",
        event: "rejection_record_failed",
        rejection: "signature_invalid",
        failure: "exception",
        code: "TypeError",
      },
    ]);
  });

  it("laisse au rapprochement le même temps que la tâche planifiée", () => {
    expect(maxDuration).toBe(300);
  });

  it("relance le rapprochement pour un remboursement échoué", async () => {
    await post();
    await mocks.handle.mock.calls[0]![0].reportFailedRefund("re_1");
    expect(mocks.reconcile).toHaveBeenCalledWith({ failedRefundId: "re_1" });
  });

  it("answers 500 on an internal failure so that Stripe retries", async () => {
    mocks.handle.mockRejectedValue(new Error("connection terminated unexpectedly"));

    const response = await post();
    await runAfterTasks();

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
    await runAfterTasks();

    expect(response.status).toBe(503);
    expect(recordedReasons()).toEqual([]);
  });

  it("keeps the retryable status of an event still being processed, without counting it", async () => {
    mocks.handle.mockRejectedValue(new PublicApiError("Événement en cours de traitement.", 503));

    const response = await post();
    await runAfterTasks();

    expect(response.status).toBe(503);
    expect(recordedReasons()).toEqual([]);
  });
});
