import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  administrators: vi.fn(),
  readUserEmail: vi.fn(),
  send: vi.fn(),
  markSent: vi.fn(),
  markFailed: vi.fn(),
  released: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: mocks.rpc,
    from: () => ({
      select: () => ({ eq: () => mocks.administrators() }),
      delete: () => ({
        in: (_id: string, ids: string[]) => ({
          eq: async (column: string, status: string) => {
            mocks.released(ids, { [column]: status });
            return { error: null };
          },
        }),
      }),
    }),
  },
}));
vi.mock("@/lib/email-alerts", () => ({
  readUserEmail: mocks.readUserEmail,
  resolveNoReplyEmailConfig: () => config,
}));
vi.mock("@/lib/sale-reminders-store", () => ({
  dispatchOutcomeMarks: () => ({ markSent: mocks.markSent, markFailed: mocks.markFailed }),
}));
vi.mock("@/lib/send-tracked-email", () => ({ sendTrackedEmail: mocks.send }));

import { assertSaleCompletionsComplete, runSaleCompletions } from "./sale-completions";
import { ResendRejectedError } from "@/lib/resend-limits";

const config = {
  configured: true,
  apiKey: "re_test",
  from: "Immojudis <ne-pas-repondre@immojudis.test>",
  appUrl: "https://immojudis.test",
  missing: [],
};
const now = new Date("2027-01-03T10:30:00Z");
const A = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

function row(id: string, sale: string, kind: string) {
  return {
    id,
    sale_id: sale,
    kind,
    property_type: "house",
    city: sale === "s1" ? "Lens" : "Arras",
    tribunal_name: null,
    tribunal_city: null,
  };
}

/** La base : les comptes de la file, et ce que chaque réservation rend (une seule fois, comme elle). */
function base(claims: Record<string, ReturnType<typeof row>[]>) {
  const left = new Map(Object.entries(claims));
  mocks.rpc.mockImplementation(async (name: string, args: { p_user_id?: string }) => {
    if (name === "observe_sale_completions") return { data: 4, error: null };
    if (name === "get_sale_completion_queue")
      return { data: { recipients: [...left.keys()], needs_review: 0 }, error: null };
    const rows = left.get(args.p_user_id!) ?? [];
    left.delete(args.p_user_id!);
    return { data: rows, error: null };
  });
}

/** Un compte de plus qu'un lot du passage (`EMAIL_PASS_USER_CONCURRENCY`) : le cinquième attend l'issue des quatre. */
const fiveAccounts = Object.fromEntries(
  [1, 2, 3, 4, 5].map((n) => [`compte-${n}`, [row(`n-compte-${n}`, "s1", "surface")]]),
);

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-test-key");
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mocks.readUserEmail.mockResolvedValue("claire@example.test");
  mocks.send.mockResolvedValue({ id: "msg-1" });
});

const run = (overrides: Parameters<typeof runSaleCompletions>[0] = {}) =>
  runSaleCompletions({ mode: "on", now, config, ...overrides });

describe("runSaleCompletions", () => {
  it("éteint par défaut : ne lit, ne relève et n'envoie rien", async () => {
    vi.stubEnv("SALE_COMPLETION_EMAIL_MODE", "");
    expect(await runSaleCompletions({ now, config })).toMatchObject({ mode: "off", sent: 0 });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.administrators).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("internal : un exemple fictif par administrateur et par jour, sans relevé ni donnée réelle", async () => {
    mocks.administrators.mockResolvedValue({ data: [{ user_id: A }], error: null });
    expect(await run({ mode: "internal" })).toMatchObject({ due: 1, sent: 1 });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.send.mock.calls[0][0]).toMatchObject({
      mode: "internal",
      idempotencyKey: `immojudis-sale-completion-internal-${A}-2027-01-03`,
    });
    const { subject, text } = mocks.send.mock.calls[0][0].message;
    expect(subject).toContain("[Test interne]");
    expect(text).toContain("https://immojudis.test/annonce-exemple");
  });

  it("deux ventes le même jour : un seul email, noté au journal pour toutes ses lignes", async () => {
    base({ [A]: [row("n2", "s2", "piece"), row("n1", "s1", "surface")] });
    expect(await run()).toMatchObject({ observed: 4, due: 1, sent: 1, failed: 0 });
    expect(mocks.send).toHaveBeenCalledTimes(1);
    const { message, category, templateKey, userId } = mocks.send.mock.calls[0][0];
    expect({ category, templateKey, userId }).toEqual({
      category: "completion",
      templateKey: "sale_completion",
      userId: A,
    });
    expect(message.text).toContain("https://immojudis.test/sales/s1");
    expect(message.text).toContain("https://immojudis.test/sales/s2");
    expect(mocks.markSent).toHaveBeenCalledWith(["n2", "n1"], { messageId: "msg-1", at: now });
  });

  it("deux passages de suite : le second n'envoie rien", async () => {
    base({ [A]: [row("n1", "s1", "surface")] });
    await run();
    expect(await run()).toMatchObject({ due: 0, sent: 0 });
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it("une reprise du même jour garde sa clé d'idempotence, et son contenu à lignes égales", async () => {
    const send = async (at: Date, ...ids: string[]) => {
      base({ [A]: ids.map((id) => row(id, "s1", "surface")) });
      await run({ now: at });
      return mocks.send.mock.lastCall![0] as { idempotencyKey: string; message: unknown };
    };
    const first = await send(now, "n1", "n2");
    const retry = new Date("2027-01-03T12:30:00Z");
    // Une ligne de moins à la reprise : toujours le même email du jour pour Resend.
    expect((await send(retry, "n1")).idempotencyKey).toBe(first.idempotencyKey);
    expect((await send(retry, "n1", "n2")).message).toEqual(first.message);
    const nextDay = await send(new Date("2027-01-04T10:30:00Z"), "n3");
    expect(nextDay.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it("vente masquée ou opposition entre la file et la réservation : rien ne part", async () => {
    base({ [A]: [] });
    expect(await run()).toMatchObject({ due: 1, sent: 0, skipped: 1, failed: 0 });
    expect(mocks.readUserEmail).not.toHaveBeenCalled();
  });

  it("compte supprimé entre-temps : aucune adresse, aucun envoi, échec noté", async () => {
    base({ [A]: [row("n1", "s1", "surface")] });
    mocks.readUserEmail.mockResolvedValue(null);
    expect(await run()).toMatchObject({ sent: 0, failed: 1 });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.markFailed).toHaveBeenCalledWith(["n1"], { error: "email_unavailable" });
  });

  it("limite du jour refusée par Resend : lignes effacées, donc dues de nouveau, comptes reportés, passage réussi", async () => {
    base(fiveAccounts);
    mocks.send.mockRejectedValue(new ResendRejectedError(429, undefined, "daily_quota_exceeded"));
    const summary = await run();
    expect(summary).toMatchObject({ sent: 0, failed: 0, deferredAccountCount: 5 });
    expect(mocks.send).toHaveBeenCalledTimes(4);
    expect(mocks.released).toHaveBeenCalledWith(["n-compte-1"], { status: "pending" });
    expect(mocks.markFailed).not.toHaveBeenCalled();
    expect(() => assertSaleCompletionsComplete(summary)).not.toThrow();
  });

  it("réserve de 85 envois atteinte : les comptes suivants attendent, sans réservation", async () => {
    base(fiveAccounts);
    mocks.send.mockResolvedValue({ id: "msg-1", dailySendCount: 85 });
    expect(await run()).toMatchObject({ sent: 4, deferredAccountCount: 1 });
    expect(mocks.rpc).not.toHaveBeenCalledWith(
      "claim_sale_completion_email",
      expect.objectContaining({ p_user_id: "compte-5" }),
    );
  });

  it("un envoi en échec est noté, sans l'adresse dans les traces, et fait échouer le passage", async () => {
    base({ [A]: [row("n1", "s1", "surface")] });
    mocks.send.mockRejectedValue(new Error("claire@example.test refusé"));
    const summary = await run();
    expect(mocks.markFailed).toHaveBeenCalledWith(["n1"], { error: "send_failed" });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("claire");
    expect(() => assertSaleCompletionsComplete(summary)).toThrow("1 of 1");
  });

  it("email dû sans configuration d'envoi : rien n'est réservé et le passage échoue", async () => {
    base({ [A]: [row("n1", "s1", "surface")] });
    const summary = await run({ config: { ...config, configured: false } });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalledWith("claim_sale_completion_email", expect.anything());
    expect(() => assertSaleCompletionsComplete(summary)).toThrow("RESEND_API_KEY");
  });
});
