import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { RateLimitError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  runAfterResponse: vi.fn(),
  tasks: [] as Array<() => Promise<void>>,
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));
vi.mock("@/lib/after-response.server", () => ({ runAfterResponse: mocks.runAfterResponse }));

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
  // Les écritures « après la réponse » sont gardées ici, lancées quand le test le décide.
  mocks.runAfterResponse.mockImplementation((task: () => Promise<void>) => mocks.tasks.push(task));
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("countDossierAiRequest", () => {
  it("counts the outcome the request returns, after the response", async () => {
    const read = await countDossierAiRequest(account, "listing_gaps", async () => ({
      outcome: "served_cached",
      value: "réponse",
    }));
    expect(read).toEqual({ outcome: "served_cached", value: "réponse" });
    // Rien n'est écrit avant que la réponse soit partie.
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(await written()).toEqual([{ p_operation: "listing_gaps", p_outcome: "served_cached" }]);

    await countDossierAiRequest(account, "dossier_question", async () => ({
      outcome: "served",
      value: null,
    }));
    expect(await written()).toEqual([{ p_operation: "dossier_question", p_outcome: "served" }]);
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
        countDossierAiRequest(account, "dossier_question", () => Promise.reject(error)),
      ).rejects.toBe(error);
      expect(await written()).toEqual([{ p_operation: "dossier_question", p_outcome: outcome }]);
    }
  });

  it("counts nothing for an administrator, whatever the outcome", async () => {
    await countDossierAiRequest(admin, "listing_gaps", async () => ({
      outcome: "served",
      value: 1,
    }));
    await expect(
      countDossierAiRequest(admin, "listing_gaps", () => Promise.reject(new RateLimitError())),
    ).rejects.toBeInstanceOf(RateLimitError);
    recordDossierQuestionRefusal(admin, "no_access");
    expect(mocks.tasks).toHaveLength(0);
    expect(await written()).toEqual([]);
  });
});

describe("recordDossierQuestionRefusal", () => {
  it("counts a question refused before the right is read", async () => {
    recordDossierQuestionRefusal(account, "invalid_question");
    recordDossierQuestionRefusal(account, "no_access");
    expect(await written()).toEqual([
      { p_operation: "dossier_question", p_outcome: "invalid_question" },
      { p_operation: "dossier_question", p_outcome: "no_access" },
    ]);
  });
});

describe("a failed write", () => {
  const warnings = () => vi.mocked(console.warn).mock.calls.map(([line]) => String(line));

  it("never changes the answer and logs fixed fields only: no outcome, account or sale", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "42883", message: "user-1 vente" } });
    const read = await countDossierAiRequest(account, "listing_gaps", async () => ({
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
        code: "Error",
      },
    ]);
    const logged = warnings().join("\n");
    for (const absent of ["withheld", "no_access", "user-1", "vente", "listing"]) {
      expect(logged).not.toContain(absent);
    }
  });

  it("logs a bounded code only, never a long or free-text one", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "user-1 vente 12 rue X", message: "" },
    });
    recordDossierQuestionRefusal(account, "no_access");
    await written();
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "x".repeat(41), message: "" } });
    recordDossierQuestionRefusal(account, "no_access");
    await written();
    expect(warnings().map((line) => JSON.parse(line).code)).toEqual(["unknown", "unknown"]);
  });

  it("keeps the answer when the write cannot even be scheduled, and counts one outcome only", async () => {
    mocks.runAfterResponse.mockImplementationOnce(() => {
      throw new TypeError("after() unavailable for user-1");
    });
    const read = await countDossierAiRequest(account, "listing_gaps", async () => ({
      outcome: "served",
      value: "réponse",
    }));
    expect(read).toEqual({ outcome: "served", value: "réponse" });
    expect(mocks.runAfterResponse).toHaveBeenCalledTimes(1);
    expect(await written()).toEqual([]);
    expect(warnings().map((line) => JSON.parse(line))).toEqual([
      {
        scope: "dossier-ai",
        event: "request_outcome_write_failed",
        reason: "exception",
        code: "TypeError",
      },
    ]);
  });
});

describe("DOSSIER_AI_REQUEST_OUTCOMES", () => {
  const migrations = resolve("supabase/migrations");
  const migration = readFileSync(
    resolve(migrations, "20261223100000_dossier_ai_request_outcomes.sql"),
    "utf8",
  );
  /** Les valeurs de la liste fermée `column in (…)` de la contrainte `name`. */
  const closedList = (name: string, column: string) => {
    const list = new RegExp(`${name}\\s+check \\(\\s*${column} in \\(([^)]*)\\)`).exec(
      migration,
    )?.[1];
    expect(list, name).toBeDefined();
    return [...list!.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort();
  };

  it("has, merged, the closed list of outcomes of the table constraint (migration 20261223100000)", () => {
    const written = [...new Set(Object.values(DOSSIER_AI_REQUEST_OUTCOMES).flat())].sort();
    expect(written).toEqual(closedList("dossier_ai_request_outcomes_outcome_check", "outcome"));
  });

  it("has the operations of the table constraint", () => {
    expect(Object.keys(DOSSIER_AI_REQUEST_OUTCOMES).sort()).toEqual(
      closedList("dossier_ai_request_outcomes_operation_check", "operation"),
    );
  });

  it("is read against the last definition: no later migration redefines a constraint of the table", () => {
    const later = readdirSync(migrations)
      .filter((file) => file.endsWith(".sql") && file > "20261223100000_")
      .filter((file) => !file.startsWith("20261223100000_"))
      .filter((file) =>
        /dossier_ai_request_outcomes_\w+_check/.test(
          readFileSync(resolve(migrations, file), "utf8"),
        ),
      );
    expect(later).toEqual([]);
  });
});
