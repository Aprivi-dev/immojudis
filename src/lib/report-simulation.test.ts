import { describe, expect, it } from "vitest";
import {
  buildCeilingHypotheses,
  limitCeilingChoices,
  type CeilingUserChoices,
} from "@/lib/bid-ceiling-defaults";
import type { RentReference } from "@/lib/rent-reference";
import { EXAMPLE_SALE, EXAMPLE_SALE_RECORDS } from "@/lib/example-sale";
import { DEFAULT_OPEN_FEE_REGIMES } from "@/lib/fee-regime-open";
import {
  buildCeilingSnapshot,
  NO_CEILING_REGIME_REASON,
} from "@/lib/property-report/ceiling-snapshot";
import {
  buildReportRentalScenario,
  computeReportRentalScenario,
  computeReportSimulation,
  publicReportSimulation,
  reportSimulationSchema,
  type ReportRentalScenario,
} from "./report-simulation";

const ALL_OPEN = [...DEFAULT_OPEN_FEE_REGIMES];

describe("report simulation", () => {
  const sale = {
    ...EXAMPLE_SALE,
    property_type: "apartment" as const,
    app_surface_m2: 50,
    app_surface_kind: "habitable" as const,
  };
  const input = {
    version: 2 as const,
    choices: {
      works: { key: "devis" as const, amount: 20000 },
      fpt: 5000,
      customMarginPct: 20,
      manualPricePerM2: 4000,
    },
    expectedMaxBid: 0,
  };

  it("rejects an obsolete or forged ceiling instead of exporting a different result", () => {
    expect(() => computeReportSimulation(sale, null, input, ALL_OPEN)).toThrow(/ont changé/);
    // Scénario périmé : la fiche a changé depuis le calcul du navigateur (409), ce n'est pas une
    // requête mal formée.
    expect(() => computeReportSimulation(sale, null, input, ALL_OPEN)).toThrow(
      expect.objectContaining({ name: "PublicApiError", status: 409 }),
    );
  });

  it("refuse un scénario locatif incalculable comme une requête invalide (400)", () => {
    const scenario: ReportRentalScenario = {
      acquisitionCost: 100_000,
      monthlyRent: 800,
      vacancyRatePct: 150,
      annualNonRecoverableCharges: 0,
      annualPropertyTax: 0,
      annualLandlordInsurance: 0,
      monthlyDebtService: null,
      missingExpenseFields: [],
    };
    expect(() => computeReportRentalScenario(scenario)).toThrow(
      expect.objectContaining({ name: "PublicApiError", status: 400 }),
    );
  });

  it("validates finite nonnegative financial inputs", () => {
    expect(
      reportSimulationSchema.safeParse({ ...input, choices: { ...input.choices, fpt: -1 } })
        .success,
    ).toBe(false);
    expect(reportSimulationSchema.safeParse({ ...input, expectedMaxBid: Infinity }).success).toBe(
      false,
    );
  });

  it("rejects a contradictory property classification on the server", () => {
    expect(() =>
      computeReportSimulation(
        { ...sale, property_type: "land", source_blocks: { titre_detail: "Appartement T5" } },
        null,
        input,
        ALL_OPEN,
      ),
    ).toThrow(
      expect.objectContaining({ status: 400, message: expect.stringMatching(/contradictoire/) }),
    );
  });

  it("refuses to save a ceiling for a sale without an open fee regime (server control)", () => {
    // Domanial sale, or a regime switched off on the server: no ceiling, whatever the browser sent.
    expect(() =>
      computeReportSimulation(
        { ...sale, sale_venue_type: "state", sale_procedure: null, source_blocks: null },
        null,
        input,
        ALL_OPEN,
      ),
    ).toThrow(NO_CEILING_REGIME_REASON);
    expect(() =>
      computeReportSimulation(
        {
          ...sale,
          sale_venue_type: "notary",
          sale_legal_framework: "voluntary_notarial",
          sale_procedure: null,
          source_blocks: null,
          sale_conditions: { procedure: "online_tender" },
        },
        null,
        input,
        ["tribunal"],
      ),
    ).toThrow(expect.objectContaining({ status: 400, message: NO_CEILING_REGIME_REASON }));
  });

  it("accepts the notarial fields of the personal choices", () => {
    const notarial = {
      ...input,
      choices: { negotiationFeeRatePct: 4.5, advertisingFees: 1200, consignation: 12_000 },
    };
    expect(reportSimulationSchema.safeParse(notarial).success).toBe(true);
    expect(
      reportSimulationSchema.safeParse({
        ...notarial,
        choices: { negotiationFeeRatePct: 80 },
      }).success,
    ).toBe(false);
  });
});

const { sale, marketEstimate } = EXAMPLE_SALE_RECORDS.bordeaux;

describe("report rental scenario payload", () => {
  it("normalizes the visible draft without inventing non-zero expenses", () => {
    expect(
      buildReportRentalScenario({
        draft: {
          monthlyRent: " 700,50 ",
          vacancyRatePct: "5",
          annualNonRecoverableCharges: "",
          annualPropertyTax: " 1 200 ",
          annualLandlordInsurance: "240",
        },
        acquisitionCost: 77_720,
        monthlyDebtService: 430,
      }),
    ).toEqual({
      acquisitionCost: 77_720,
      monthlyRent: 700.5,
      vacancyRatePct: 5,
      annualNonRecoverableCharges: 0,
      annualPropertyTax: 1200,
      annualLandlordInsurance: 240,
      monthlyDebtService: 430,
      missingExpenseFields: ["annualNonRecoverableCharges"],
    });
  });

  it("keeps the exact personal rental result on the simulation sent to the report saver", () => {
    const rentalScenario: ReportRentalScenario = {
      acquisitionCost: 77_720,
      monthlyRent: 700,
      vacancyRatePct: 5,
      annualNonRecoverableCharges: 1200,
      annualPropertyTax: 1800,
      annualLandlordInsurance: 240,
      monthlyDebtService: 430,
      missingExpenseFields: [],
    };
    const choices = { works: { key: "devis" as const, amount: 20_000 }, fpt: 5_000 };
    const expectedCeiling = buildCeilingSnapshot(sale, marketEstimate, choices, ALL_OPEN);
    expect(expectedCeiling.available).toBe(true);

    const computed = computeReportSimulation(
      sale,
      marketEstimate,
      {
        version: 2,
        choices,
        expectedMaxBid: expectedCeiling.maxBid!,
        rentalScenario,
      },
      ALL_OPEN,
    );

    expect(computed.personalRentalScenario?.inputs).toEqual(rentalScenario);
    expect(computed.personalRentalScenario?.result).toMatchObject({
      annualOperatingIncome: 4_740,
      grossYieldPct: expect.closeTo(10.808, 3),
      netOperatingYieldPct: expect.closeTo(6.0988, 3),
      monthlyCashFlow: -35,
    });
  });

  it("does not turn an incomplete visible draft into a report scenario", () => {
    expect(
      buildReportRentalScenario({
        draft: { monthlyRent: "700", vacancyRatePct: "" },
        acquisitionCost: 77_720,
        monthlyDebtService: 430,
      }),
    ).toBeNull();
  });
});

describe("champs du scénario envoyés par la fiche", () => {
  // Le type oblige à compléter cette liste quand un choix s'ajoute à la fiche.
  const sent: Required<Omit<CeilingUserChoices, "worksBreakdown" | "replacedWorks">> = {
    project: "louer",
    profile: "prudent",
    customMarginPct: 10,
    manualPricePerM2: 3_000,
    works: { key: "devis", amount: 5_000, months: 2 },
    occupation: "libre",
    releaseMonths: 6,
    releaseCost: 2_000,
    rentedDiscountPct: 10,
    fpt: 4_000,
    lawyerFees: 1_500,
    consignation: 5_000,
    negotiationFeeRatePct: 3,
    advertisingFees: 500,
    registrationRatePct: 5.8,
    taxRegime: "registration",
    monthlyCharges: 80,
    annualPropertyTax: 900,
    financingRatePct: 4,
    monthlyRent: 700,
    recoverableCharges: 60,
    targetNetYieldPct: 7,
    sellingCostsPct: 5,
  };

  it("sont tous acceptés par le serveur, qui n'en écarte aucun", () => {
    const simulation = { version: 2, choices: sent, expectedMaxBid: 100_000 };
    expect(reportSimulationSchema.parse(simulation).choices).toEqual(sent);
  });

  it("donnent au serveur le même plafond avec des charges récupérables, sans les partager", () => {
    const flat = {
      ...EXAMPLE_SALE,
      property_type: "apartment" as const,
      app_surface_m2: 50,
      app_surface_kind: "habitable" as const,
    };
    const rent: RentReference = {
      rentPerM2: 14,
      source: "anil_commune",
      reliability: "reliable",
      segment: "apt_all",
      communeCode: "33063",
      lowPerM2: null,
      highPerM2: null,
      observations: 500,
      vintage: 2025,
      sourceUpdatedOn: "2025-12-11",
    };
    const ceilingFor = (choices: CeilingUserChoices) =>
      buildCeilingSnapshot(flat, null, choices, ALL_OPEN, rent).maxBid;
    const base = { project: "louer" as const, manualPricePerM2: 9_000 };
    const choices = { ...base, recoverableCharges: 100 };
    const expectedMaxBid = ceilingFor(choices);
    expect(expectedMaxBid).not.toBe(ceilingFor(base));

    const received = reportSimulationSchema.parse({ version: 2, choices, expectedMaxBid });
    expect(computeReportSimulation(flat, null, received, ALL_OPEN, rent).maxBid).toBe(
      expectedMaxBid,
    );
    expect(publicReportSimulation(received)?.choices).not.toHaveProperty("recoverableCharges");
  });

  it("passent la limite que le calcul retient pour une valeur enregistrée au-delà", () => {
    const stored = { ...sent, releaseMonths: 130, sellingCostsPct: 40 };
    const choices = limitCeilingChoices(stored);
    expect(choices).toEqual({ ...sent, releaseMonths: 120, sellingCostsPct: 15 });
    const simulation = { version: 2, choices, expectedMaxBid: 0 };
    expect(reportSimulationSchema.safeParse(simulation).success).toBe(true);
    const hypotheses = buildCeilingHypotheses(EXAMPLE_SALE, null, stored);
    expect(hypotheses.occupation.releaseMonths).toBe(120);
  });

  it("gardent une libération de 72 mois : la borner ferait monter le plafond", () => {
    const choices = limitCeilingChoices({ ...sent, releaseMonths: 72 });
    expect(choices.releaseMonths).toBe(72);
    const simulation = { version: 2, choices, expectedMaxBid: 0 };
    expect(reportSimulationSchema.safeParse(simulation).success).toBe(true);
  });

  it("lit les loyers saisis comme le formulaire", () => {
    const scenario = buildReportRentalScenario({
      draft: { monthlyRent: "1.200 €", vacancyRatePct: "7,5", annualPropertyTax: "1 100" },
      acquisitionCost: 100_000,
    });
    expect(scenario).toMatchObject({
      monthlyRent: 1_200,
      vacancyRatePct: 7.5,
      annualPropertyTax: 1_100,
    });
  });
});
