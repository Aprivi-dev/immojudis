import { describe, expect, it } from "vitest";
import { savedCheckpointLabel } from "@/lib/valuation-checkpoint-label";

describe("savedCheckpointLabel", () => {
  it("garde le libellé enregistré des autres contrôles, le courant pour celui de l'écart", () => {
    expect(savedCheckpointLabel({ key: "deviation", label: "Décote vs marché" })).toBe(
      "Mise à prix vs médiane DVF",
    );
    expect(savedCheckpointLabel({ key: "deviation" })).toBe("Mise à prix vs médiane DVF");
    expect(savedCheckpointLabel({ key: "radius", label: "Rayon de marché" })).toBe(
      "Rayon de marché",
    );
    expect(savedCheckpointLabel({ key: "radius" })).toBe("");
  });

  it("reconnaît l'ancien libellé du contrôle d'écart sans sa clé (points à risque)", () => {
    expect(savedCheckpointLabel({ label: "Décote vs marché" })).toBe("Mise à prix vs médiane DVF");
    expect(savedCheckpointLabel({ label: "Rayon de marché" })).toBe("Rayon de marché");
  });
});
