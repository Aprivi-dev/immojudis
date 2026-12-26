import { AdminRequiredError, ServiceUnavailableError } from "@/lib/api-errors";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MASKED_COUNT, PILOTAGE_MASK_BELOW, maskLinkedCounts } from "@/lib/pilotage-masking";
import { leaks, random, smallCount } from "@/test/pilotage-reconstruction";

const mocks = vi.hoisted(() => ({ requireAuth: vi.fn(), rpc: vi.fn() }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  requireSupabaseAuthContext: mocks.requireAuth,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: mocks.rpc },
}));

import { DOSSIER_AI_REQUEST_OUTCOMES } from "@/lib/dossier-ai-request-outcomes.server";
import {
  getAdminDossierAiPilotage,
  getAdminDossierAiTokens,
  parseDossierAiPilotage,
  unavailableDossierAiPilotage,
} from "./admin-dossier-ai-pilotage";

type Operation = keyof typeof DOSSIER_AI_REQUEST_OUTCOMES;
type Row = { operation: string; outcome: string; count: number };

/** La réponse SQL : une ligne par opération et issue comptées, les autres absentes. */
const raw = (rows: Row[]) => ({ last_30_days: rows });

const rows: Row[] = [
  { operation: "dossier_question", outcome: "served", count: 40 },
  { operation: "dossier_question", outcome: "no_access", count: 9 },
  { operation: "dossier_question", outcome: "quota_reached", count: 6 },
  { operation: "listing_gaps", outcome: "served", count: 30 },
  { operation: "listing_gaps", outcome: "served_cached", count: 120 },
  { operation: "listing_gaps", outcome: "withheld", count: 2 },
];

/** Les lignes SQL d'une opération à partir de ses comptes (les zéros n'ont pas de ligne). */
const rowsOf = (operation: Operation, counts: Record<string, number>): Row[] =>
  Object.entries(counts)
    .filter(([outcome, count]) => outcome !== "total" && count > 0)
    .map(([outcome, count]) => ({ operation, outcome, count }));

/** Le groupe de chaque opération : le total est la somme exacte de ses issues. */
const group = (operation: Operation) => [
  { total: "total", parts: DOSSIER_AI_REQUEST_OUTCOMES[operation], exact: true },
];

beforeEach(() => {
  vi.resetAllMocks();
});

describe("parseDossierAiPilotage", () => {
  it("returns, for each operation, the total and every outcome its route writes, masked", () => {
    const { last30Days } = parseDossierAiPilotage(raw(rows));
    // Les issues à zéro sont masquées : le total, qui n'en cache que 0, l'est aussi.
    expect(last30Days.dossier_question).toEqual({
      total: MASKED_COUNT,
      served: 40,
      no_documents: MASKED_COUNT,
      invalid_question: MASKED_COUNT,
      no_access: 9,
      quota_reached: 6,
      not_configured: MASKED_COUNT,
      failed: MASKED_COUNT,
    });
    // 2 retenues masquées, et le total le serait aussi s'il ne cachait que 2 : 152 - 150 = 2.
    expect(last30Days.listing_gaps).toMatchObject({
      total: MASKED_COUNT,
      served: 30,
      served_cached: 120,
      withheld: MASKED_COUNT,
    });
    expect(Object.keys(last30Days.listing_gaps).sort()).toEqual(
      ["total", ...DOSSIER_AI_REQUEST_OUTCOMES.listing_gaps].sort(),
    );
    expect(Object.keys(last30Days)).toEqual(["dossier_question", "listing_gaps"]);
  });

  it("never returns a value from 0 to 4", () => {
    const small = Object.entries(DOSSIER_AI_REQUEST_OUTCOMES).flatMap(([operation, outcomes]) =>
      outcomes.map((outcome, index) => ({ operation, outcome, count: 1 + (index % 4) })),
    );
    const parsed = parseDossierAiPilotage(raw(small));
    const values = Object.values(parsed.last30Days).flatMap((counts) => Object.values(counts));
    expect(values.some((value) => typeof value === "number" && value < PILOTAGE_MASK_BELOW)).toBe(
      false,
    );
  });

  it("masks the total or a second outcome where a masked one would come back by difference", () => {
    // 20 questions = 17 servies + 3 échecs : 3 se lirait par différence, le total est masqué.
    const total = parseDossierAiPilotage(
      raw([
        { operation: "dossier_question", outcome: "served", count: 17 },
        { operation: "dossier_question", outcome: "failed", count: 3 },
      ]),
    ).last30Days.dossier_question;
    expect(total).toMatchObject({ total: MASKED_COUNT, served: 17, failed: MASKED_COUNT });
    expect(leaks(group("dossier_question"), total, null)).toEqual([]);

    // 30 = 10 servies + 8 plafonds + 7 sans accès + 3 échecs + 2 questions invalides : les issues masquées
    // (3, 2 et des zéros) font 5 ensemble, aucune ne se lit, le total reste visible.
    const visible = parseDossierAiPilotage(
      raw([
        { operation: "dossier_question", outcome: "served", count: 10 },
        { operation: "dossier_question", outcome: "quota_reached", count: 8 },
        { operation: "dossier_question", outcome: "no_access", count: 7 },
        { operation: "dossier_question", outcome: "failed", count: 3 },
        { operation: "dossier_question", outcome: "invalid_question", count: 2 },
      ]),
    ).last30Days.dossier_question;
    expect(visible).toMatchObject({
      total: 30,
      served: 10,
      quota_reached: 8,
      no_access: 7,
      failed: MASKED_COUNT,
      invalid_question: MASKED_COUNT,
    });
    expect(leaks(group("dossier_question"), visible, null)).toEqual([]);
  });

  it("rejects an outcome the operation never writes, an unknown operation or a malformed count", () => {
    expect(() =>
      parseDossierAiPilotage(
        raw([{ operation: "dossier_question", outcome: "served_cached", count: 7 }]),
      ),
    ).toThrow();
    expect(() =>
      parseDossierAiPilotage(raw([{ operation: "visit_checks", outcome: "served", count: 7 }])),
    ).toThrow();
    for (const count of [0, -1, 2.5]) {
      expect(() =>
        parseDossierAiPilotage(raw([{ operation: "listing_gaps", outcome: "served", count }])),
      ).toThrow();
    }
    expect(() => parseDossierAiPilotage({ last_7_days: [] })).toThrow(ServiceUnavailableError);
  });

  it("returns zero, masked, for every outcome of an empty window", () => {
    const { last30Days } = parseDossierAiPilotage(raw([]));
    expect(new Set(Object.values(last30Days.listing_gaps))).toEqual(new Set([MASKED_COUNT]));
  });
});

/**
 * Tentative de reconstitution (modèle de l'attaquant : `src/test/pilotage-reconstruction.ts`). Chaque
 * opération est une somme exacte : total = ses issues. Une issue qu'une route n'écrit jamais n'est pas
 * renvoyée : nulle à coup sûr, elle dirait que le masque d'une autre issue n'est pas secondaire.
 */
describe("reconstruction attempt on the AI card", () => {
  it("finds no number from 1 to 4 on 5 000 data sets of both operations", () => {
    const next = random(683);
    let maskedSeen = 0;
    for (let run = 0; run < 5_000; run += 1) {
      const drawn: Row[] = Object.entries(DOSSIER_AI_REQUEST_OUTCOMES).flatMap(
        ([operation, outcomes]) =>
          outcomes
            .map((outcome) => ({ operation, outcome, count: smallCount(next) }))
            .filter((row) => row.count > 0),
      );
      const { last30Days } = parseDossierAiPilotage(raw(drawn));
      for (const operation of Object.keys(DOSSIER_AI_REQUEST_OUTCOMES) as Operation[]) {
        const returned = last30Days[operation];
        expect(leaks(group(operation), returned, null), JSON.stringify(drawn)).toEqual([]);
        for (const [key, value] of Object.entries(returned)) {
          if (value === MASKED_COUNT) maskedSeen += 1;
          else expect(value, key).toBeGreaterThanOrEqual(PILOTAGE_MASK_BELOW);
        }
      }
    }
    expect(maskedSeen).toBeGreaterThan(20_000);
  });

  it("does find a number from 1 to 4 when only the values from 0 to 4 are masked: the attack is not blind", () => {
    // 45 = 17 + 5 × 5 + 3 : seul l'échec est masqué, il se lit par différence.
    const counts = {
      total: 45,
      served: 17,
      no_documents: 5,
      invalid_question: 5,
      no_access: 5,
      quota_reached: 5,
      not_configured: 5,
      failed: 3,
    };
    expect(leaks(group("dossier_question"), maskLinkedCounts(counts, []), null)).toEqual([
      "failed",
    ]);
    // Le serveur masque une deuxième issue : plus rien ne se lit.
    const masked = parseDossierAiPilotage(raw(rowsOf("dossier_question", counts))).last30Days
      .dossier_question;
    expect(Object.values(masked).filter((value) => value === MASKED_COUNT)).toHaveLength(2);
    expect(leaks(group("dossier_question"), masked, null)).toEqual([]);
  });
});

describe("unavailableDossierAiPilotage", () => {
  it("says « non mesuré » for every figure, never zero, with the same keys as a reading", () => {
    const unavailable = unavailableDossierAiPilotage();
    const parsed = parseDossierAiPilotage(raw(rows));
    for (const operation of Object.keys(DOSSIER_AI_REQUEST_OUTCOMES) as Operation[]) {
      expect(new Set(Object.values(unavailable.last30Days[operation]))).toEqual(new Set([null]));
      expect(Object.keys(unavailable.last30Days[operation]).sort()).toEqual(
        Object.keys(parsed.last30Days[operation]).sort(),
      );
    }
  });
});

describe("getAdminDossierAiPilotage", () => {
  it("refuses a non-administrator without reading anything", async () => {
    mocks.requireAuth.mockResolvedValue({ isAdmin: false });
    await expect(getAdminDossierAiPilotage("token")).rejects.toThrow(AdminRequiredError);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("reads the counts with the service client and masks them", async () => {
    mocks.requireAuth.mockResolvedValue({ isAdmin: true });
    mocks.rpc.mockResolvedValue({ data: raw(rows), error: null });
    const now = new Date("2026-12-13T12:00:00Z");
    const read = await getAdminDossierAiPilotage("token", now);
    expect(mocks.rpc).toHaveBeenCalledWith("admin_pilotage_dossier_ai_requests", {
      p_now: now.toISOString(),
    });
    expect(read.last30Days.dossier_question.served).toBe(40);
    expect(read.last30Days.listing_gaps.withheld).toBe(MASKED_COUNT);
  });

  it("rethrows a missing function or a failed read: the route says « non mesuré »", async () => {
    mocks.requireAuth.mockResolvedValue({ isAdmin: true });
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
    await expect(getAdminDossierAiPilotage("token")).rejects.toMatchObject({ code: "PGRST202" });
  });
});

describe("getAdminDossierAiTokens", () => {
  const visible = {
    operation: "dossier_question",
    model: "model-a",
    masked: false,
    input_tokens: 1200,
    output_tokens: 340,
    cache_read_tokens: 0,
    cache_write_tokens: 56_000,
  };
  const masked = { operation: "listing_gaps", model: "model-b", masked: true };
  const returns = (rows: unknown[]) => {
    mocks.requireAuth.mockResolvedValue({ isAdmin: true });
    mocks.rpc.mockResolvedValue({ data: { last_30_days: rows }, error: null });
  };

  it("refuses a non-administrator without reading anything", async () => {
    mocks.requireAuth.mockResolvedValue({ isAdmin: false });
    await expect(getAdminDossierAiTokens("token")).rejects.toThrow(AdminRequiredError);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("returns the sums by operation and model, masked by the database below the shared threshold", async () => {
    returns([visible, masked]);
    const now = new Date("2026-12-13T12:00:00Z");
    expect(await getAdminDossierAiTokens("token", now)).toEqual({
      dossier_question: [
        {
          model: "model-a",
          input: 1200,
          output: 340,
          cacheRead: 0,
          cacheWrite: 56_000,
          costUsd: null,
        },
      ],
      listing_gaps: MASKED_COUNT,
    });
    expect(mocks.rpc).toHaveBeenCalledWith("admin_pilotage_dossier_ai_tokens", {
      p_mask_below: PILOTAGE_MASK_BELOW,
      p_now: now.toISOString(),
    });
  });

  it("prices each kind of token of a model whose price is known", async () => {
    returns([
      {
        ...visible,
        model: "claude-opus-5-5",
        input_tokens: 1_000_000,
        output_tokens: 100_000,
        cache_read_tokens: 5_000_000,
        cache_write_tokens: 200_000,
      },
    ]);
    const { dossier_question } = await getAdminDossierAiTokens("token");
    // 1 M à 4 $, 0,1 M à 20 $, 5 M à 0,20 $ et 0,2 M à 5 $.
    expect(dossier_question).toEqual([
      expect.objectContaining({ model: "claude-opus-5-5", costUsd: 4 + 2 + 1 + 1 }),
    ]);
  });

  it("answers the same for no call and for a masked model, alone or next to a visible one", async () => {
    returns([visible]);
    const withoutCall = await getAdminDossierAiTokens("token");
    returns([visible, masked, { ...masked, operation: "dossier_question" }]);
    expect(await getAdminDossierAiTokens("token")).toEqual(withoutCall);
  });

  it("refuses an unreadable answer, or tokens on a masked row, as our own failure", async () => {
    for (const row of [
      { ...visible, input_tokens: -1 },
      { ...visible, masked: true },
    ]) {
      returns([row]);
      await expect(getAdminDossierAiTokens("token")).rejects.toThrow(ServiceUnavailableError);
    }
  });
});
