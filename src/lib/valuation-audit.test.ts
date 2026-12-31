import { describe, expect, it } from "vitest";
import { EXAMPLE_MARKET_ESTIMATE, EXAMPLE_SALE } from "@/lib/example-sale";
import { describeMarketGap } from "@/lib/market-gap";
import { marketGapWithheldReason } from "@/lib/market-gap-band";
import { buildValuationAudit } from "@/lib/valuation-audit";

describe("valuation audit", () => {
  it.each([6, 7])("does not call a short sample of %s robust", (sampleSize) => {
    const audit = buildValuationAudit({
      sale: EXAMPLE_SALE,
      surfaceM2: EXAMPLE_SALE.app_surface_m2,
      marketEstimate: { ...EXAMPLE_MARKET_ESTIMATE, sampleSize, qualityScore: 95 },
    });
    expect(audit.status).toBe("usable");
    expect(audit.checkpoints).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: "sample_size", status: "watch" })]),
    );
  });
  it("marks a well-sampled DVF estimate as robust", () => {
    const audit = buildValuationAudit({
      sale: EXAMPLE_SALE,
      surfaceM2: EXAMPLE_SALE.app_surface_m2,
      marketEstimate: EXAMPLE_MARKET_ESTIMATE,
    });

    expect(audit).toMatchObject({
      available: true,
      status: "robust",
      confidenceLabel: "Estimation robuste pour cadrer le plafond",
    });
    expect(audit.score).toBeGreaterThanOrEqual(82);
    expect(audit.checkpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "sample_size", status: "ok" }),
        expect.objectContaining({ key: "comparable_mode", status: "ok" }),
        expect.objectContaining({ key: "deviation", status: "ok" }),
      ]),
    );
  });

  it("downgrades an address-history fallback with warnings and wide radius", () => {
    const audit = buildValuationAudit({
      sale: {
        ...EXAMPLE_SALE,
        starting_price_eur: 250_000,
      },
      surfaceM2: 42,
      marketEstimate: {
        ...EXAMPLE_MARKET_ESTIMATE,
        radiusM: 2200,
        sampleSize: 2,
        parcelSampleSize: 0,
        totalNearbySampleSize: 2,
        outliersRemoved: 3,
        qualityScore: 42,
        qualityLabel: "fragile",
        qualityWarnings: ["historique adresse exact utilisé", "rayon élargi"],
        comparableMode: "address_history",
        medianPricePerM2: 4_000,
        surfaceMinM2: 70,
        surfaceMaxM2: 120,
      },
    });

    expect(audit).toMatchObject({
      available: true,
      status: "fragile",
      confidenceLabel: "Estimation fragile à recouper",
    });
    expect(audit.riskFlags).toEqual(
      expect.arrayContaining(["Score qualité DVF", "Mode de comparaison", "Rayon de marché"]),
    );
    expect(audit.nextActions[0]).toContain("comparables complémentaires");
  });

  /** Repli départemental vérifié en relecture : 2 250 €/m², 50 m², mise à prix 60 000 €. */
  const fallbackSale = { ...EXAMPLE_SALE, starting_price_eur: 60_000, occupancy_status: "vacant" };
  const fallback = {
    ...EXAMPLE_MARKET_ESTIMATE,
    source: "Statistiques DVF data.gouv" as const,
    comparableMode: "geographic_aggregate" as const,
    geographyLevel: "commune" as const,
    actionable: false,
    radiusM: 2_000,
    sampleSize: 40,
    medianPricePerM2: 2_250,
    deviationPct: null,
  };

  it("ne tire aucun écart d'un repli agrégé, ni de rayon", () => {
    const audit = buildValuationAudit({
      sale: fallbackSale,
      surfaceM2: 50,
      marketEstimate: fallback,
    });
    const deviation = audit.checkpoints.find((checkpoint) => checkpoint.key === "deviation")!;
    expect(deviation.status).toBe("missing");
    expect(deviation.detail).toBe(
      "Écart non calculé : médiane de repli, pas de ventes comparables.",
    );
    expect(deviation.detail).not.toContain("%");
    const radius = audit.checkpoints.find((checkpoint) => checkpoint.key === "radius")!;
    expect(radius).toMatchObject({ label: "Échelle de marché", status: "risk" });
    expect(radius.detail).toBe(
      "Médiane des ventes de la commune, sans ventes comparables autour du bien.",
    );
    expect(JSON.stringify(audit.checkpoints)).not.toMatch(/Rayon \d/);
  });

  it("ne tire aucun écart d'une estimation par ventes comparables non fiable", () => {
    const audit = buildValuationAudit({
      sale: fallbackSale,
      surfaceM2: 50,
      marketEstimate: {
        ...EXAMPLE_MARKET_ESTIMATE,
        actionable: false,
        medianPricePerM2: 2_250,
        deviationPct: null,
      },
    });
    const deviation = audit.checkpoints.find((checkpoint) => checkpoint.key === "deviation")!;
    expect(deviation.status).toBe("missing");
    expect(deviation.detail).toBe(
      "Écart non calculé : estimation par ventes comparables non fiable.",
    );
  });

  it("ne donne pas de pourcentage hors des bornes du garde-fou", () => {
    // 10 000 € pour 50 m² face à 2 250 €/m² : mise à prix à 9 % de la valeur, au-delà de 70 %.
    const audit = buildValuationAudit({
      sale: { ...fallbackSale, starting_price_eur: 10_000 },
      surfaceM2: 50,
      marketEstimate: { ...EXAMPLE_MARKET_ESTIMATE, medianPricePerM2: 2_250, deviationPct: null },
    });
    const deviation = audit.checkpoints.find((checkpoint) => checkpoint.key === "deviation")!;
    expect(deviation).toMatchObject({ status: "risk", detail: "Écart non significatif." });
  });

  it("nomme le contrôle d'après ce qu'il compare : la mise à prix au m² et la médiane DVF", () => {
    const audit = buildValuationAudit({
      sale: fallbackSale,
      surfaceM2: 50,
      marketEstimate: { ...EXAMPLE_MARKET_ESTIMATE, deviationPct: 30 },
    });
    const deviation = audit.checkpoints.find((checkpoint) => checkpoint.key === "deviation")!;
    expect(deviation).toEqual({
      key: "deviation",
      label: "Mise à prix vs médiane DVF",
      status: "risk",
      detail: "30 % au-dessus de la médiane DVF.",
      action: "Revoir le scénario : la mise à prix dépasse déjà la médiane DVF.",
    });
    expect(audit.riskFlags).toContain("Mise à prix vs médiane DVF");
  });

  it("asks for the missing data in the words of the gap check", () => {
    const audit = buildValuationAudit({
      sale: EXAMPLE_SALE,
      surfaceM2: null,
      marketEstimate: { ...EXAMPLE_MARKET_ESTIMATE, deviationPct: null },
    });
    const deviation = audit.checkpoints.find((checkpoint) => checkpoint.key === "deviation")!;
    expect(deviation).toMatchObject({
      label: "Mise à prix vs médiane DVF",
      status: "missing",
      action: "Compléter ces données avant de comparer la mise à prix à la médiane DVF.",
    });
  });

  it("keeps missing valuation explicit", () => {
    const audit = buildValuationAudit({
      sale: EXAMPLE_SALE,
      surfaceM2: EXAMPLE_SALE.app_surface_m2,
      marketEstimate: null,
    });

    expect(audit).toMatchObject({
      available: false,
      status: "missing",
      score: 0,
      confidenceLabel: "Estimation à construire",
    });
    expect(audit.summary).toContain("Audit impossible");
  });
});

describe("nombres accordés", () => {
  const auditOf = (sampleSize: number, outliersRemoved: number) =>
    buildValuationAudit({
      sale: EXAMPLE_SALE,
      surfaceM2: EXAMPLE_SALE.app_surface_m2,
      marketEstimate: { ...EXAMPLE_MARKET_ESTIMATE, sampleSize, outliersRemoved },
    });
  const detail = (audit: ReturnType<typeof auditOf>, key: string) =>
    audit.checkpoints.find((checkpoint) => checkpoint.key === key)?.detail;

  it.each([
    [1, "1 vente retenue, référence fragile."],
    [2, "2 ventes retenues, référence fragile."],
    [3, "3 ventes retenues, échantillon court."],
    [8, "8 ventes retenues."],
  ])("échantillon de %i", (sampleSize, text) => {
    expect(detail(auditOf(sampleSize, 0), "sample_size")).toBe(text);
  });

  it.each([
    [0, "0 valeur écartée."],
    [1, "1 valeur écartée."],
    [2, "2 valeurs écartées."],
  ])("%i valeur écartée", (outliers, text) => {
    expect(detail(auditOf(12, outliers), "outliers")).toBe(text);
  });

  it("accorde les points du résumé", () => {
    expect(auditOf(12, 0).summary).toMatch(/· [01] point à surveiller\.$/);
    expect(auditOf(1, 5).summary).toMatch(/· [2-9] points à surveiller\.$/);
  });
});

describe("écart au marché volontairement non indiqué", () => {
  const auditFor = (occupancy_status: string | null, starting_price_eur: number) =>
    buildValuationAudit({
      sale: { ...EXAMPLE_SALE, occupancy_status, starting_price_eur },
      surfaceM2: 68,
      marketEstimate: EXAMPLE_MARKET_ESTIMATE,
    });

  it.each([
    ["occupied", 95_000],
    ["occupied", 230_000],
    ["occupied", 300_000],
    [null, 95_000],
    ["unknown", 10_000],
  ])(
    "occupation %s, mise à prix %s : le motif, sans pourcentage, au même score",
    (status, price) => {
      const free = auditFor("vacant", price);
      const withheld = auditFor(status, price);
      const deviation = withheld.checkpoints.find(({ key }) => key === "deviation");
      expect(deviation?.detail).toBe(
        describeMarketGap({ discountPct: null, gapWithheld: marketGapWithheldReason(status) }),
      );
      expect(`${deviation?.detail} ${withheld.nextActions.join(" ")}`).not.toMatch(/%|dépasse/);
      expect(withheld.score).toBe(free.score);
      expect(withheld.status).toBe(free.status);
      expect(withheld.riskFlags).toEqual(free.riskFlags);
      expect(deviation?.withheld).toBe(true);
      expect(deviation?.status).toBe(
        free.checkpoints.find(({ key }) => key === "deviation")?.status,
      );
    },
  );
});
