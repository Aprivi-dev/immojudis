import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FEE_REGIMES } from "@/lib/fee-regime";
import { FEE_REGIME_KEYS } from "@/lib/fee-regime-open";
import {
  BUDGET_STEP_LABEL,
  feesStepLabelFor,
  SAFETY_MARGIN_STEP_LABEL,
  VALUE_STEP_LABEL,
} from "./ceiling-step-labels";

describe("libellés des lignes du calcul, partagés par le moteur et la fiche publique", () => {
  it("donne pour chaque régime le libellé des frais de ses textes", () => {
    for (const key of FEE_REGIME_KEYS) {
      expect(feesStepLabelFor([key])).toBe(FEE_REGIMES[key]?.labels.feesStepLabel ?? null);
    }
  });

  it("réunit les libellés des régimes possibles d'une vente notariale au mode inconnu", () => {
    expect(feesStepLabelFor(["notary_auction", "notary_online"])).toBe(
      "Frais de la vente ou de l’opération",
    );
    expect(feesStepLabelFor(["notary_online"])).toBe("Frais de l’opération");
    expect(feesStepLabelFor(["tribunal"])).toBe("Frais de la vente");
    expect(feesStepLabelFor([])).toBeNull();
  });

  it("le moteur et la cascade de la fiche publique les importent, sans les recopier", () => {
    const engine = readFileSync("src/lib/bid-ceiling-engine.ts", "utf8");
    const cascade = readFileSync("src/components/SalePublicCeilingCascade.tsx", "utf8");
    for (const label of [VALUE_STEP_LABEL, SAFETY_MARGIN_STEP_LABEL, BUDGET_STEP_LABEL]) {
      expect(engine).not.toContain(`"${label}"`);
      expect(cascade).not.toContain(`"${label}"`);
    }
    // La cascade est lue par le navigateur : elle n'embarque pas le moteur.
    expect(cascade).not.toMatch(/from "@\/lib\/bid-ceiling-engine"/);
  });
});
