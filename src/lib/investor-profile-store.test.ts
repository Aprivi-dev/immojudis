import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import {
  deleteInvestorProfile,
  getInvestorProfile,
  saveExcludedPoints,
  saveInvestorProfile,
} from "./investor-profile-store";

const row = {
  down_payment_eur: 40_000,
  target_margin_pct: 15,
  works_per_m2_eur: 800,
  strategy: "revendre",
  excluded_points: ["occupied", "asbestos"],
};

let calls: Array<[string, unknown[]]> = [];
let results: Array<{ data: unknown; error: unknown }> = [];
const plan = vi.hoisted(() => ({ resolve: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/entitlements.server", () => ({ resolvePlanEntitlements: plan.resolve }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => {
      calls.push(["from", args]);
      return builder();
    },
  },
}));

function builder() {
  const builder: Record<string, unknown> = {};
  for (const name of ["select", "update", "insert", "delete", "eq", "or", "is"]) {
    builder[name] = (...args: unknown[]) => {
      calls.push([name, args]);
      return builder;
    };
  }
  const next = () => Promise.resolve(results.shift() ?? { data: null, error: null });
  builder.maybeSingle = next;
  builder.single = next;
  // Une requête sans `maybeSingle` (suppression sans lecture) s'attend directement.
  builder.then = (resolve: (value: unknown) => unknown) => next().then(resolve);
  return builder;
}

function auth(): SupabaseAuthContext {
  return { userId: "user-1" } as unknown as SupabaseAuthContext;
}

beforeEach(() => {
  calls = [];
  results = [];
  plan.resolve.mockReset();
});

describe("getInvestorProfile", () => {
  it("lit le profil du compte seulement, avec le rôle de service filtré sur son identifiant", async () => {
    results = [{ data: row, error: null }];
    const response = await getInvestorProfile({ auth: auth() });
    expect(response.profile).toEqual({
      downPaymentEur: 40_000,
      targetMarginPct: 15,
      worksPerM2Eur: 800,
      strategy: "revendre",
      excludedPoints: ["occupied", "asbestos"],
    });
    expect(calls).toContainEqual(["from", ["user_investor_profiles"]]);
    expect(calls).toContainEqual(["eq", ["user_id", "user-1"]]);
  });

  it("rend null sans profil, et remonte une erreur de la base", async () => {
    results = [{ data: null, error: null }];
    expect((await getInvestorProfile({ auth: auth() })).profile).toBeNull();
    results = [{ data: null, error: new Error("boom") }];
    await expect(getInvestorProfile({ auth: auth() })).rejects.toThrow("boom");
  });
});

describe("saveInvestorProfile", () => {
  const input = {
    downPaymentEur: 40_000,
    targetMarginPct: 15,
    worksPerM2Eur: null,
    strategy: "revendre" as const,
  };

  it("met à jour la ligne du compte quand elle existe, sans jamais réécrire user_id", async () => {
    results = [{ data: row, error: null }];
    const response = await saveInvestorProfile({ auth: auth(), input });
    expect(response.profile?.strategy).toBe("revendre");
    const update = calls.find(([name]) => name === "update");
    expect(update?.[1]).toEqual([
      {
        down_payment_eur: 40_000,
        target_margin_pct: 15,
        works_per_m2_eur: null,
        strategy: "revendre",
      },
    ]);
    expect(calls.some(([name]) => name === "insert")).toBe(false);
  });

  it("crée la ligne du compte quand elle n'existe pas encore", async () => {
    results = [
      { data: null, error: null },
      { data: row, error: null },
    ];
    await saveInvestorProfile({ auth: auth(), input });
    const insert = calls.find(([name]) => name === "insert");
    expect(insert?.[1][0]).toMatchObject({ user_id: "user-1", strategy: "revendre" });
  });

  it("reprend la mise à jour quand un enregistrement simultané a créé la ligne entre-temps", async () => {
    results = [
      { data: null, error: null },
      { data: null, error: { code: "23505", message: "duplicate" } },
      { data: row, error: null },
    ];
    const response = await saveInvestorProfile({ auth: auth(), input });
    expect(response.profile?.downPaymentEur).toBe(40_000);
  });

  it("remonte toute autre erreur", async () => {
    results = [
      { data: null, error: null },
      { data: null, error: { code: "42501", message: "denied" } },
    ];
    await expect(saveInvestorProfile({ auth: auth(), input })).rejects.toMatchObject({
      code: "42501",
    });
  });
});

describe("saveExcludedPoints", () => {
  const points = { excludedPoints: ["occupied" as const, "asbestos" as const] };

  it("avec l'offre Analyse, écrit les seuls points sur la ligne du compte, sans toucher aux hypothèses", async () => {
    plan.resolve.mockResolvedValue({ hasAnalysisAccess: true });
    results = [{ data: row, error: null }];
    const response = await saveExcludedPoints({ auth: auth(), input: points });
    expect(response.profile?.excludedPoints).toEqual(["occupied", "asbestos"]);
    expect(calls.find(([name]) => name === "update")?.[1]).toEqual([
      { excluded_points: ["occupied", "asbestos"] },
    ]);
    expect(calls).toContainEqual(["eq", ["user_id", "user-1"]]);
  });

  it("crée la ligne du compte avec ses seuls points quand il n'a pas encore de profil", async () => {
    plan.resolve.mockResolvedValue({ hasAnalysisAccess: true });
    results = [
      { data: null, error: null },
      { data: { ...row, down_payment_eur: null }, error: null },
    ];
    await saveExcludedPoints({ auth: auth(), input: points });
    expect(calls.find(([name]) => name === "insert")?.[1]).toEqual([
      { user_id: "user-1", excluded_points: ["occupied", "asbestos"] },
    ]);
  });

  it("refuse de cocher sans l'offre Analyse, avant toute écriture", async () => {
    plan.resolve.mockResolvedValue({ hasAnalysisAccess: false });
    await expect(saveExcludedPoints({ auth: auth(), input: points })).rejects.toMatchObject({
      status: 403,
      message: "Mes points à écarter sont réservés à l’offre Analyse.",
    });
    expect(calls).toEqual([]);
  });

  it("efface les points sans demander l'offre, et garde la ligne qui a des hypothèses", async () => {
    results = [{ data: { ...row, excluded_points: null }, error: null }];
    const response = await saveExcludedPoints({ auth: auth(), input: { excludedPoints: [] } });
    expect(plan.resolve).not.toHaveBeenCalled();
    expect(response.profile).toMatchObject({ strategy: "revendre", excludedPoints: [] });
    expect(calls.find(([name]) => name === "update")?.[1]).toEqual([{ excluded_points: null }]);
    expect(calls.some(([name]) => name === "delete")).toBe(false);
  });

  it("supprime la ligne qui n'avait que des points, filtrée sur le compte et sans hypothèse", async () => {
    results = [
      { data: null, error: null },
      { data: { user_id: "user-1" }, error: null },
    ];
    const response = await saveExcludedPoints({ auth: auth(), input: { excludedPoints: [] } });
    expect(response).toEqual({ profile: null });
    const afterDelete = calls.slice(calls.findIndex(([name]) => name === "delete"));
    expect(afterDelete).toContainEqual(["eq", ["user_id", "user-1"]]);
    for (const column of [
      "down_payment_eur",
      "target_margin_pct",
      "works_per_m2_eur",
      "strategy",
    ]) {
      expect(afterDelete).toContainEqual(["is", [column, null]]);
    }
    expect(afterDelete).toContainEqual(["select", ["user_id"]]);
  });

  it("reprend l'effacement quand une hypothèse arrive entre la mise à jour et la suppression", async () => {
    const withHypothesis = { ...row, down_payment_eur: null, target_margin_pct: null };
    results = [
      // Mise à jour : la ligne n'a encore que des points.
      { data: null, error: null },
      // Un enregistrement des hypothèses passe ici : la suppression ne trouve plus la ligne.
      { data: null, error: null },
      // Relecture : la ligne a maintenant une hypothèse et garde ses points.
      { data: withHypothesis, error: null },
      // Second tour : la mise à jour efface les points.
      { data: { ...withHypothesis, excluded_points: null }, error: null },
    ];
    const response = await saveExcludedPoints({ auth: auth(), input: { excludedPoints: [] } });
    expect(response.profile).toMatchObject({ strategy: "revendre", excludedPoints: [] });
    expect(calls.filter(([name]) => name === "update")).toHaveLength(2);
    expect(results).toEqual([]);
  });

  it("rend l'état relu quand il n'y a plus de ligne ou plus de points", async () => {
    results = [
      { data: null, error: null },
      { data: null, error: null },
      { data: null, error: null },
    ];
    const none = await saveExcludedPoints({ auth: auth(), input: { excludedPoints: [] } });
    expect(none).toEqual({ profile: null });

    results = [
      { data: null, error: null },
      { data: null, error: null },
      { data: { ...row, excluded_points: null }, error: null },
    ];
    const cleared = await saveExcludedPoints({ auth: auth(), input: { excludedPoints: [] } });
    expect(cleared.profile).toMatchObject({ strategy: "revendre", excludedPoints: [] });
    expect(results).toEqual([]);
  });

  it("renvoie une erreur quand la ligne garde ses points après deux tours", async () => {
    results = [
      { data: null, error: null },
      { data: null, error: null },
      { data: row, error: null },
      { data: null, error: null },
      { data: null, error: null },
      { data: row, error: null },
    ];
    await expect(
      saveExcludedPoints({ auth: auth(), input: { excludedPoints: [] } }),
    ).rejects.toThrow("Excluded points not cleared");
    expect(calls.filter(([name]) => name === "update")).toHaveLength(2);
  });
});

describe("deleteInvestorProfile", () => {
  it("efface le profil du compte et dit s'il y en avait un", async () => {
    results = [{ data: { user_id: "user-1" }, error: null }];
    expect(await deleteInvestorProfile({ auth: auth() })).toEqual({ ok: true, removed: true });
    expect(calls).toContainEqual(["eq", ["user_id", "user-1"]]);
    results = [{ data: null, error: null }];
    expect(await deleteInvestorProfile({ auth: auth() })).toEqual({ ok: true, removed: false });
  });
});
