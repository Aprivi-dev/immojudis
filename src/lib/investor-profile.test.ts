import { describe, expect, it } from "vitest";
import { lastConstraintDefinition } from "@/test/migrations";
import { EXCLUDED_POINTS } from "./excluded-points-list";
import {
  INVESTOR_HYPOTHESES,
  investorProfileFinancingDraft,
  investorProfileIsEmpty,
  investorProfileToChoices,
  parseProfileNumber,
  toInvestorProfile,
  type InvestorProfile,
} from "./investor-profile";
import { excludedPointsInputSchema, investorProfileInputSchema } from "./investor-profile-input";

const full: InvestorProfile = {
  downPaymentEur: 40_000,
  targetMarginPct: 15,
  worksPerM2Eur: 800,
  strategy: "revendre",
  excludedPoints: [],
};

const noHypothesis = {
  downPaymentEur: null,
  targetMarginPct: null,
  worksPerM2Eur: null,
  strategy: null,
};

describe("toInvestorProfile", () => {
  it("garde les valeurs absentes comme absentes et écarte ce qui est invalide", () => {
    expect(
      toInvestorProfile({
        down_payment_eur: null,
        target_margin_pct: -3,
        works_per_m2_eur: 800,
        strategy: "habiter",
        excluded_points: null,
      }),
    ).toEqual({
      downPaymentEur: null,
      targetMarginPct: null,
      worksPerM2Eur: 800,
      strategy: null,
      excludedPoints: [],
    });
  });

  it("lit les points à écarter dans l'ordre de la liste fermée, sans clé inconnue ni doublon", () => {
    expect(
      toInvestorProfile({
        down_payment_eur: null,
        target_margin_pct: null,
        works_per_m2_eur: null,
        strategy: null,
        excluded_points: ["asbestos", "piscine", "occupied", "asbestos"],
      }).excludedPoints,
    ).toEqual(["occupied", "asbestos"]);
  });
});

describe("points à écarter et contrainte de la base", () => {
  it("garde les mêmes clés que la contrainte, chacune comptée une fois au plus", () => {
    const sql = lastConstraintDefinition("user_investor_profiles_excluded_points_check") ?? "";
    const keys = /excluded_points <@ array\[([^\]]*)\]/.exec(sql)?.[1];
    expect(keys?.split(",").map((key) => key.trim().replace(/^'|'$/g, ""))).toEqual([
      ...EXCLUDED_POINTS,
    ]);
    const counted = [...sql.matchAll(/array_positions\(excluded_points, '([a-z_]+)'\)\) <= 1/g)];
    expect(counted.map((match) => match[1])).toEqual([...EXCLUDED_POINTS]);
  });

  it("suit la contrainte de profil vide : une hypothèse ou des points à écarter", () => {
    const sql = (lastConstraintDefinition("user_investor_profiles_not_empty_check") ?? "").replace(
      /\s+/g,
      " ",
    );
    const columns = [...INVESTOR_HYPOTHESES.map(([, column]) => column), "excluded_points"];
    expect(sql).toContain(
      `check ( ${columns.map((column) => `${column} is not null`).join(" or ")} )`,
    );
  });
});

describe("investorProfileToChoices", () => {
  it("transforme la stratégie, la marge et les travaux au m² avec la surface de la vente", () => {
    expect(investorProfileToChoices(full, { surfaceM2: 50 })).toEqual({
      project: "revendre",
      customMarginPct: 15,
      works: { key: "devis", amount: 40_000 },
    });
  });

  it("ne multiplie jamais par une surface inconnue ou nulle", () => {
    for (const surfaceM2 of [null, undefined, 0, -5, Number.NaN]) {
      expect(investorProfileToChoices(full, { surfaceM2 }).works).toBeUndefined();
    }
    expect(investorProfileToChoices(full, { surfaceM2: null })).toEqual({
      project: "revendre",
      customMarginPct: 15,
    });
  });

  it("traduit des travaux à 0 €/m² en « aucun travaux »", () => {
    expect(
      investorProfileToChoices({ ...full, worksPerM2Eur: 0 }, { surfaceM2: 50 }).works,
    ).toEqual({ key: "aucun", amount: 0 });
  });

  it("n'écrit que ce que le profil contient, et rien sans profil", () => {
    expect(
      investorProfileToChoices(
        { ...noHypothesis, downPaymentEur: 10_000, strategy: "louer", excludedPoints: ["rented"] },
        { surfaceM2: 50 },
      ),
    ).toEqual({ project: "louer" });
    expect(investorProfileToChoices(null, { surfaceM2: 50 })).toEqual({});
  });
});

describe("investorProfileFinancingDraft", () => {
  it("préremplit seulement l'apport, quand il existe", () => {
    expect(investorProfileFinancingDraft(full)).toEqual({ downPayment: 40_000 });
    expect(investorProfileFinancingDraft({ ...full, downPaymentEur: null })).toBeNull();
    expect(investorProfileFinancingDraft({ ...full, downPaymentEur: 0 })).toBeNull();
    expect(investorProfileFinancingDraft(null)).toBeNull();
  });
});

describe("investorProfileIsEmpty", () => {
  it("est vrai sans profil, ou sans aucune hypothèse ni aucun point à écarter", () => {
    expect(investorProfileIsEmpty(null)).toBe(true);
    expect(investorProfileIsEmpty({ ...noHypothesis, excludedPoints: [] })).toBe(true);
    expect(investorProfileIsEmpty(full)).toBe(false);
    expect(investorProfileIsEmpty({ ...noHypothesis, excludedPoints: ["no_visit"] })).toBe(false);
  });

  it("compte chaque hypothèse, seule, comme un profil enregistrable", () => {
    for (const hypothesis of [
      { downPaymentEur: 1 },
      { targetMarginPct: 1 },
      { worksPerM2Eur: 1 },
      { strategy: "louer" as const },
    ]) {
      expect(investorProfileIsEmpty({ ...noHypothesis, ...hypothesis, excludedPoints: [] })).toBe(
        false,
      );
      expect(investorProfileInputSchema.safeParse(hypothesis).success).toBe(true);
    }
  });
});

describe("parseProfileNumber", () => {
  const money = { max: 1_000_000, label: "Apport", decimals: false };
  const percent = { max: 50, label: "Marge cible", decimals: true };

  it("lit les séparateurs français et traite un champ vide comme une valeur absente", () => {
    expect(parseProfileNumber("40 000 €", money)).toEqual({ ok: true, value: 40_000 });
    expect(parseProfileNumber("12,5 %", percent)).toEqual({ ok: true, value: 12.5 });
    expect(parseProfileNumber("   ", money)).toEqual({ ok: true, value: null });
  });

  it("refuse le texte, les décimales d'un montant entier et le dépassement du maximum", () => {
    for (const raw of ["abc", "-4", "12,5"]) {
      expect(parseProfileNumber(raw, money).ok).toBe(false);
    }
    expect(parseProfileNumber("51", percent)).toEqual({
      ok: false,
      message: "Marge cible : le maximum est 50.",
    });
    expect(parseProfileNumber("185.000", percent).ok).toBe(false);
  });
});

describe("investorProfileInputSchema", () => {
  it("arrondit les montants et accepte des valeurs absentes", () => {
    expect(
      investorProfileInputSchema.parse({
        downPaymentEur: 40_000.4,
        targetMarginPct: 12.456,
        worksPerM2Eur: null,
        strategy: "louer",
      }),
    ).toEqual({
      downPaymentEur: 40_000,
      targetMarginPct: 12.46,
      worksPerM2Eur: null,
      strategy: "louer",
    });
  });

  it("refuse un profil vide, une stratégie inconnue, des bornes dépassées et des champs en trop", () => {
    for (const body of [
      {},
      { strategy: null, downPaymentEur: null },
      { strategy: "habiter" },
      { targetMarginPct: 51 },
      { targetMarginPct: -1 },
      { worksPerM2Eur: 10_001 },
      { downPaymentEur: -1 },
      { downPaymentEur: "40000" },
      { strategy: "louer", userId: "autre" },
    ]) {
      expect(investorProfileInputSchema.safeParse(body).success).toBe(false);
    }
  });
});

describe("excludedPointsInputSchema", () => {
  it("rend les points dans l'ordre de la liste fermée, sans doublon ; une liste vide les efface", () => {
    expect(
      excludedPointsInputSchema.parse({ excludedPoints: ["easement", "occupied", "easement"] }),
    ).toEqual({ excludedPoints: ["occupied", "easement"] });
    expect(excludedPointsInputSchema.parse({ excludedPoints: [] })).toEqual({ excludedPoints: [] });
  });

  it("refuse une clé inconnue, une valeur qui n'est pas une liste, une liste trop longue et des champs en trop", () => {
    for (const body of [
      {},
      { excludedPoints: null },
      { excludedPoints: "occupied" },
      { excludedPoints: ["occupied", "piscine"] },
      { excludedPoints: [...EXCLUDED_POINTS, "occupied"] },
      { excludedPoints: ["occupied"], strategy: "louer" },
    ]) {
      expect(excludedPointsInputSchema.safeParse(body).success).toBe(false);
    }
  });
});
