import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { RateLimitError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), tasks: [] as Array<() => Promise<void>> }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));
// Les écritures « après la réponse » sont gardées ici, lancées quand le test le décide.
vi.mock("@/lib/after-response.server", () => ({
  runAfterResponse: (task: () => Promise<void>) => mocks.tasks.push(task),
}));

import { DossierAiUnavailableError } from "@/lib/dossier-ai.server";
import {
  DOSSIER_AI_REQUEST_OUTCOMES,
  countDossierAiRequest,
  recordDossierQuestionRefusal,
} from "./dossier-ai-request-outcomes.server";

const account = { userId: "user-1", isAdmin: false } as SupabaseAuthContext;
const admin = { userId: "admin-1", isAdmin: true } as SupabaseAuthContext;

/** Lance les écritures gardées, puis rend les arguments de chaque écriture depuis le dernier appel. */
async function written() {
  const tasks = mocks.tasks.splice(0);
  await Promise.all(tasks.map((task) => task()));
  const calls = mocks.rpc.mock.calls.map(([name, args]) => {
    expect(name).toBe("record_dossier_ai_request_outcome");
    return args;
  });
  mocks.rpc.mockClear();
  return calls;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.tasks.length = 0;
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("countDossierAiRequest", () => {
  it("counts the outcome the request returns, with the access kind of the door, after the response", async () => {
    const read = await countDossierAiRequest(account, "listing_gaps", "plan", async () => ({
      outcome: "served_cached",
      value: "réponse",
    }));
    expect(read).toEqual({ outcome: "served_cached", value: "réponse" });
    // Rien n'est écrit avant que la réponse soit partie.
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(await written()).toEqual([
      { p_operation: "listing_gaps", p_outcome: "served_cached", p_access_kind: "analyse" },
    ]);

    await countDossierAiRequest(account, "dossier_question", "unlock", async () => ({
      outcome: "served",
      value: null,
    }));
    expect(await written()).toEqual([
      { p_operation: "dossier_question", p_outcome: "served", p_access_kind: "unlocked_sale" },
    ]);
  });

  it("counts the outcome of an error once, and lets the same error through", async () => {
    const cases: Array<[Error, string]> = [
      [new RateLimitError("Limite quotidienne atteinte."), "quota_reached"],
      [new DossierAiUnavailableError("not_configured"), "not_configured"],
      [new DossierAiUnavailableError("provider_error", { status: 529 }), "failed"],
      [new DossierAiUnavailableError("timeout"), "failed"],
      [new Error("Connection terminated unexpectedly"), "failed"],
    ];
    for (const [error, outcome] of cases) {
      await expect(
        countDossierAiRequest(account, "dossier_question", "plan", () => Promise.reject(error)),
      ).rejects.toBe(error);
      expect(await written()).toEqual([
        { p_operation: "dossier_question", p_outcome: outcome, p_access_kind: "analyse" },
      ]);
    }
  });

  it("counts nothing for an administrator, whatever the outcome", async () => {
    await countDossierAiRequest(admin, "listing_gaps", "plan", async () => ({
      outcome: "served",
      value: 1,
    }));
    await expect(
      countDossierAiRequest(admin, "listing_gaps", "plan", () =>
        Promise.reject(new RateLimitError()),
      ),
    ).rejects.toBeInstanceOf(RateLimitError);
    recordDossierQuestionRefusal(admin, "no_access");
    expect(mocks.tasks).toHaveLength(0);
    expect(await written()).toEqual([]);
  });
});

describe("recordDossierQuestionRefusal", () => {
  it("counts a question refused before the right is read, without an access kind", async () => {
    recordDossierQuestionRefusal(account, "invalid_question");
    recordDossierQuestionRefusal(account, "no_access");
    expect(await written()).toEqual([
      { p_operation: "dossier_question", p_outcome: "invalid_question", p_access_kind: null },
      { p_operation: "dossier_question", p_outcome: "no_access", p_access_kind: null },
    ]);
  });
});

describe("a failed write", () => {
  const warnings = () => vi.mocked(console.warn).mock.calls.map(([line]) => String(line));

  it("never changes the answer and logs fixed fields only: no outcome, access kind, account or sale", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "42883", message: "user-1 vente" } });
    const read = await countDossierAiRequest(account, "listing_gaps", "unlock", async () => ({
      outcome: "withheld",
      value: "réponse",
    }));
    expect(read).toEqual({ outcome: "withheld", value: "réponse" });
    await written();

    mocks.rpc.mockRejectedValue(new Error("fetch failed for user-1"));
    recordDossierQuestionRefusal(account, "no_access");
    await written();

    expect(warnings().map((line) => JSON.parse(line))).toEqual([
      {
        scope: "dossier-ai",
        event: "request_outcome_write_failed",
        reason: "rpc_error",
        code: "42883",
      },
      {
        scope: "dossier-ai",
        event: "request_outcome_write_failed",
        reason: "exception",
        code: null,
      },
    ]);
    const logged = warnings().join("\n");
    for (const absent of ["withheld", "no_access", "unlocked_sale", "user-1", "vente", "listing"]) {
      expect(logged).not.toContain(absent);
    }
  });
});

describe("DOSSIER_AI_REQUEST_OUTCOMES", () => {
  it("is, merged, the closed list of the table constraint (migration 20261223100000)", () => {
    const migration = readFileSync(
      resolve("supabase/migrations/20261223100000_dossier_ai_request_outcomes.sql"),
      "utf8",
    );
    const check =
      /dossier_ai_request_outcomes_outcome_check\s+check \(\s*outcome in \(([^)]*)\)/.exec(
        migration,
      )?.[1];
    expect(check).toBeDefined();
    const allowed = [...check!.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort();
    const written = [...new Set(Object.values(DOSSIER_AI_REQUEST_OUTCOMES).flat())].sort();
    expect(written).toEqual(allowed);
    expect(Object.keys(DOSSIER_AI_REQUEST_OUTCOMES).sort()).toEqual([
      "dossier_question",
      "listing_gaps",
    ]);
  });
});
