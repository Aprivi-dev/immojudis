import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: mocks.from },
}));

import {
  buildOutcomeGraphRefusal,
  decodeStoredOutcomeGraphForecast,
  getOutcomeGraphForecastForSale,
  OUTCOME_SHADOW_EVALUATION_THRESHOLDS,
  type StoredOutcomeGraphRecord,
} from "@/lib/outcome-graph-repository";

const saleId = "11111111-1111-4111-8111-111111111111";

type ShadowEvaluation = NonNullable<StoredOutcomeGraphRecord["shadowEvaluation"]>;

function passedEvaluation(
  overrides: Partial<ShadowEvaluation> = {},
  report: {
    expectedCalibrationError?: unknown;
    intervalCoverage80?: unknown;
    evaluationMode?: unknown;
  } = {},
): ShadowEvaluation {
  return {
    model_version_id: "66666666-6666-4666-8666-666666666666",
    evaluation_status: "passed",
    scored_observation_count: 300,
    report: {
      schemaVersion: "outcome_model_evaluation_report_v1",
      aggregateOnly: true,
      containsPersonalData: false,
      thresholdVersion: "outcome-commercial-v1",
      evaluationMode: "evaluationMode" in report ? report.evaluationMode : "prospective_shadow",
      metrics: {
        brierScore: 0.18,
        logLoss: 0.52,
        meanAbsoluteError: 9_000,
        intervalCoverage80: "intervalCoverage80" in report ? report.intervalCoverage80 : 0.8,
      },
      calibration: {
        expectedCalibrationError:
          "expectedCalibrationError" in report ? report.expectedCalibrationError : 0.05,
        maximumCalibrationError: 0.11,
        binCount: 10,
      },
      gates: {
        inputContractPassed: true,
        temporalLeakageCheckPassed: true,
        performanceThresholdPassed: true,
        calibrationThresholdPassed: true,
      },
    },
    ...overrides,
  };
}

function storedRecord(overrides: Partial<StoredOutcomeGraphRecord> = {}): StoredOutcomeGraphRecord {
  return {
    lot: {
      id: "22222222-2222-4222-8222-222222222222",
      active: true,
      initial_starting_price_eur: "90000.00",
    },
    round: {
      id: "33333333-3333-4333-8333-333333333333",
      lot_id: "22222222-2222-4222-8222-222222222222",
      sequence_number: 1,
      scheduled_at: "2026-08-01T09:00:00.000Z",
      current_status: "confirmed",
      initial_starting_price_eur: "90000.00",
      effective_starting_price_eur: "90000.00",
    },
    prediction: {
      id: "44444444-4444-4444-8444-444444444444",
      round_id: "33333333-3333-4333-8333-333333333333",
      snapshot_id: "55555555-5555-4555-8555-555555555555",
      model_version_id: "66666666-6666-4666-8666-666666666666",
      cohort_statistics_id: "77777777-7777-4777-8777-777777777777",
      prediction_status: "ready",
      generated_at: "2026-07-25T12:00:00.000Z",
      created_at: "2026-07-25T12:01:00.000Z",
      horizon: "T-7",
      probabilities: {
        held_probability: 0.88,
        postponed_probability: 0.08,
        cancelled_or_not_requested_probability: 0.04,
        adjudicated_if_held_probability: 0.91,
        no_bid_if_held_probability: 0.09,
        surenchere_probability: 0.1,
        competitive_pressure: { score: 76, coverage: 0.7, components: [] },
      },
      quantiles: {
        initial_price_eur: { p10: "123000.10", p50: "146000.20", p90: "179000.30" },
        final_price_eur: { p10: "126000.15", p50: "151000.25", p90: "188000.35" },
      },
      confidence_level: "0.66",
      confidence_label: "moyen",
      sample_size: 47,
      explanation_factors: [{ label: "Cohorte", detail: "47 résultats A/B", direction: "neutral" }],
      limitations: ["Résultat statistique."],
      refusal_reason: null,
    },
    snapshot: {
      id: "55555555-5555-4555-8555-555555555555",
      lot_id: "22222222-2222-4222-8222-222222222222",
      round_id: "33333333-3333-4333-8333-333333333333",
      prediction_horizon: "T-7",
      feature_cutoff_at: "2026-07-24T09:00:00.000Z",
      built_at: "2026-07-24T10:00:00.000Z",
      feature_schema_version: "outcome-v1",
      leakage_check_status: "passed",
      retrospective: false,
      features: { market_value_eur: "172000.40" },
    },
    model: {
      id: "66666666-6666-4666-8666-666666666666",
      model_key: "outcome_cohort",
      version: "1.0.0",
      status: "active",
      feature_schema_version: "outcome-v1",
      training_cutoff_at: "2026-06-30T23:59:59.000Z",
      approved_at: "2026-07-20T09:00:00.000Z",
      created_at: "2026-07-19T09:00:00.000Z",
    },
    shadowEvaluation: passedEvaluation(),
    cohortStatistics: {
      id: "77777777-7777-4777-8777-777777777777",
      cohort_definition_id: "88888888-8888-4888-8888-888888888888",
      prediction_horizon: "T-7",
      period_start: "2024-01-01",
      period_end: "2026-06-30",
      sample_size: 47,
      tribunal_sample_size: 19,
      training_eligible: true,
      has_blocking_conflict: false,
      created_at: "2026-07-23T09:00:00.000Z",
    },
    cohortDefinition: {
      id: "88888888-8888-4888-8888-888888888888",
      cohort_level: "national_property_type",
      label: "National · appartement",
    },
    ...overrides,
  };
}

describe("buildOutcomeGraphRefusal", () => {
  it("n’invente aucune provenance lorsqu’un refus n’en possède pas", () => {
    const forecast = buildOutcomeGraphRefusal(
      { saleId, startingPriceCents: 9_000_000, marketValueCents: 17_200_000 },
      "Échantillon vérifié insuffisant.",
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.generatedAt).toBeNull();
    expect(forecast.horizon).toBeNull();
    expect(forecast.modelVersion).toBeNull();
    expect(forecast.flow.heldProbability).toBeNull();
    expect(forecast.finalPrice).toBeNull();
  });
});

describe("decodeStoredOutcomeGraphForecast", () => {
  it("publie une projection traçable en centimes entiers et sépare les états", () => {
    const forecast = decodeStoredOutcomeGraphForecast(saleId, storedRecord());

    expect(forecast.status).toBe("ready");
    expect(forecast.startingPriceCents).toBe(9_000_000);
    expect(forecast.marketValueCents).toBe(17_200_040);
    expect(forecast.finalPrice).toEqual({
      p10Cents: 12_600_015,
      p50Cents: 15_100_025,
      p90Cents: 18_800_035,
    });
    expect(forecast.flow.postponedProbability).toBe(0.08);
    expect(forecast.flow.cancelledOrNotRequestedProbability).toBe(0.04);
    expect(forecast.confidence).toMatchObject({ label: "moyen", sampleSize: 47 });
    expect(forecast.ceiling).toBeNull();
    expect(JSON.stringify(forecast)).not.toMatch(/probabilit. de gagner/i);
  });

  it("refuse un snapshot rétrospectif même si une prédiction existe", () => {
    const base = storedRecord();
    const forecast = decodeStoredOutcomeGraphForecast(
      saleId,
      storedRecord({ snapshot: { ...base.snapshot!, retrospective: true } }),
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.refusalReason).toContain("anti-fuite");
    expect(forecast.flow.heldProbability).toBeNull();
    expect(forecast.marketValueCents).toBeNull();
  });

  it("cesse de publier dès que l’audience sort de la phase prévisionnelle", () => {
    const base = storedRecord();
    const forecast = decodeStoredOutcomeGraphForecast(
      saleId,
      storedRecord({ round: { ...base.round, current_status: "cancelled" } }),
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.refusalReason).toContain("phase prévisionnelle");
    expect(forecast.finalPrice).toBeNull();
  });

  it("cesse de publier lorsque le lot est désactivé", () => {
    const base = storedRecord();
    const forecast = decodeStoredOutcomeGraphForecast(
      saleId,
      storedRecord({ lot: { ...base.lot, active: false } }),
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.refusalReason).toContain("Audience non active");
  });

  it("refuse une prévision ou un cutoff postérieurs à l’audience", () => {
    const base = storedRecord();
    const forecast = decodeStoredOutcomeGraphForecast(
      saleId,
      storedRecord({
        prediction: {
          ...base.prediction!,
          generated_at: "2026-08-01T10:00:00.000Z",
          created_at: "2026-08-01T10:01:00.000Z",
        },
      }),
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.refusalReason).toContain("postérieure");
  });

  it("refuse une prédiction antérieure à la construction de son snapshot", () => {
    const base = storedRecord();
    const forecast = decodeStoredOutcomeGraphForecast(
      saleId,
      storedRecord({
        snapshot: { ...base.snapshot!, built_at: "2026-07-25T13:00:00.000Z" },
      }),
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.refusalReason).toContain("Chronologie");
  });

  it("refuse une cohorte calculée après le cutoff du snapshot", () => {
    const base = storedRecord();
    const forecast = decodeStoredOutcomeGraphForecast(
      saleId,
      storedRecord({
        cohortStatistics: {
          ...base.cohortStatistics!,
          created_at: "2026-07-24T10:00:00.000Z",
        },
      }),
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.refusalReason).toContain("postérieures au cutoff");
  });

  it("refuse une prévision ready sans date d’audience vérifiable", () => {
    const base = storedRecord();
    const forecast = decodeStoredOutcomeGraphForecast(
      saleId,
      storedRecord({ round: { ...base.round, scheduled_at: null } }),
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.refusalReason).toContain("Date d’audience requise");
  });

  it.each([
    [
      "un conflit de données bloquant",
      { has_blocking_conflict: true },
      "Conflit de données bloquant à résoudre.",
    ],
    [
      "une cohorte non éligible",
      { training_eligible: false },
      "Cohorte non éligible à la prévision.",
    ],
  ])("refuse %s", (_label, cohortOverride, reason) => {
    const base = storedRecord();
    const forecast = decodeStoredOutcomeGraphForecast(
      saleId,
      storedRecord({ cohortStatistics: { ...base.cohortStatistics!, ...cohortOverride } }),
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.refusalReason).toBe(reason);
    expect(forecast.flow.heldProbability).toBeNull();
  });

  describe("probabilités stockées", () => {
    const withProbabilities = (changes: Record<string, unknown>, removed?: string) => {
      const base = storedRecord();
      const probabilities = {
        ...(base.prediction!.probabilities as Record<string, unknown>),
        ...changes,
      };
      if (removed) delete probabilities[removed];
      return decodeStoredOutcomeGraphForecast(
        saleId,
        storedRecord({ prediction: { ...base.prediction!, probabilities } }),
      );
    };

    it("refuse une probabilité supérieure à 1", () => {
      const forecast = withProbabilities({ adjudicated_if_held_probability: 1.2 });
      expect(forecast.status).toBe("insufficient_data");
      expect(forecast.refusalReason).toBe("Probabilités de prévision absentes ou invalides.");
    });

    it("refuse une probabilité de surenchère absente", () => {
      const forecast = withProbabilities({}, "surenchere_probability");
      expect(forecast.status).toBe("insufficient_data");
      expect(forecast.refusalReason).toBe("Probabilités de prévision absentes ou invalides.");
    });

    it("refuse un déroulement dont la somme vaut 1,3", () => {
      const forecast = withProbabilities({ cancelled_or_not_requested_probability: 0.34 });
      expect(forecast.status).toBe("insufficient_data");
      expect(forecast.refusalReason).toBe("Probabilités conditionnelles incohérentes.");
    });
  });

  it("refuse un modèle validé mais pas activé pour la restitution client", () => {
    const base = storedRecord();
    const forecast = decodeStoredOutcomeGraphForecast(
      saleId,
      storedRecord({ model: { ...base.model!, status: "validated" } }),
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.refusalReason).toContain("non active");
  });

  describe("calibration vérifiée sur des résultats réels (n° 58)", () => {
    const refusal = "Calibration du modèle non vérifiée.";
    const withEvaluation = (shadowEvaluation: ShadowEvaluation | null) =>
      decodeStoredOutcomeGraphForecast(saleId, storedRecord({ shadowEvaluation }));

    it("publie quand la dernière évaluation prospective passe les seuils, bornes comprises", () => {
      expect(withEvaluation(passedEvaluation()).status).toBe("ready");
      expect(withEvaluation(passedEvaluation({}, { intervalCoverage80: 0.75 })).status).toBe(
        "ready",
      );
      expect(withEvaluation(passedEvaluation({}, { intervalCoverage80: 0.85 })).status).toBe(
        "ready",
      );
    });

    it("refuse sans modèle", () => {
      const forecast = decodeStoredOutcomeGraphForecast(saleId, storedRecord({ model: null }));
      expect(forecast.status).toBe("insufficient_data");
      expect(forecast.refusalReason).toBe("Traçabilité de la prévision incomplète.");
      expect(forecast.finalPrice).toBeNull();
    });

    it("refuse un modèle actif sans évaluation prospective", () => {
      const forecast = withEvaluation(null);
      expect(forecast.status).toBe("insufficient_data");
      expect(forecast.refusalReason).toBe(refusal);
      expect(forecast.flow.heldProbability).toBeNull();
      expect(forecast.finalPrice).toBeNull();
    });

    it.each(["failed", "insufficient_data", "invalid_input"])(
      "refuse une évaluation « %s », même avec une cohorte de 47 résultats",
      (evaluation_status) => {
        const forecast = withEvaluation(passedEvaluation({ evaluation_status }));
        expect(forecast.status).toBe("insufficient_data");
        expect(forecast.refusalReason).toBe(refusal);
      },
    );

    it.each([
      [
        "une erreur de calibration de 0,06",
        passedEvaluation({}, { expectedCalibrationError: 0.06 }),
      ],
      ["une couverture à 80 % de 0,70", passedEvaluation({}, { intervalCoverage80: 0.7 })],
      ["une couverture à 80 % de 0,86", passedEvaluation({}, { intervalCoverage80: 0.86 })],
      ["299 observations notées", passedEvaluation({ scored_observation_count: 299 })],
      [
        "une erreur de calibration négative",
        passedEvaluation({}, { expectedCalibrationError: -0.01 }),
      ],
      [
        "un rapport de rejeu historique",
        passedEvaluation({}, { evaluationMode: "historical_replay" }),
      ],
    ])("refuse une évaluation « passed » avec %s", (_label, evaluation) => {
      const forecast = withEvaluation(evaluation);
      expect(forecast.status).toBe("insufficient_data");
      expect(forecast.refusalReason).toBe(refusal);
    });

    it.each([
      ["sans erreur de calibration", passedEvaluation({}, { expectedCalibrationError: null })],
      ["sans couverture à 80 %", passedEvaluation({}, { intervalCoverage80: undefined })],
      ["avec une couverture en texte", passedEvaluation({}, { intervalCoverage80: "0.8" })],
      ["sans rapport", passedEvaluation({ report: null })],
      [
        "d’un autre modèle",
        passedEvaluation({ model_version_id: "99999999-9999-4999-8999-999999999990" }),
      ],
    ])("refuse une évaluation %s", (_label, evaluation) => {
      const forecast = withEvaluation(evaluation);
      expect(forecast.status).toBe("insufficient_data");
      expect(forecast.refusalReason).toBe(refusal);
    });
  });

  describe("taille de cohorte (n° 58)", () => {
    const withSample = (sampleSize: number) => {
      const base = storedRecord();
      return decodeStoredOutcomeGraphForecast(
        saleId,
        storedRecord({
          prediction: { ...base.prediction!, sample_size: sampleSize },
          cohortStatistics: { ...base.cohortStatistics!, sample_size: sampleSize },
        }),
      );
    };

    it("refuse une cohorte de 29 résultats", () => {
      const forecast = withSample(29);
      expect(forecast.status).toBe("insufficient_data");
      expect(forecast.refusalReason).toBe(
        "Échantillon vérifié insuffisant : au moins 30 résultats A/B sont requis.",
      );
    });

    it("publie une cohorte de 30 résultats", () => {
      expect(withSample(30)).toMatchObject({ status: "ready", confidence: { sampleSize: 30 } });
    });

    it("publie une cohorte de 120 résultats sans probabilité sous un plafond", () => {
      const forecast = withSample(120);
      expect(forecast).toMatchObject({ status: "ready", confidence: { label: "élevé" } });
      expect(forecast.ceiling).toBeNull();
    });
  });

  it("refuse une taille d’échantillon différente de la cohorte versionnée", () => {
    const base = storedRecord();
    const forecast = decodeStoredOutcomeGraphForecast(
      saleId,
      storedRecord({ prediction: { ...base.prediction!, sample_size: 48 } }),
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.refusalReason).toContain("échantillon incohérente");
  });

  it("refuse des quantiles non monotones sans fabriquer de distribution", () => {
    const base = storedRecord();
    const forecast = decodeStoredOutcomeGraphForecast(
      saleId,
      storedRecord({
        prediction: {
          ...base.prediction!,
          quantiles: {
            initial_price_eur: { p10: "120000", p50: "140000", p90: "180000" },
            final_price_eur: { p10: "190000", p50: "150000", p90: "180000" },
          },
        },
      }),
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.finalPrice).toBeNull();
    expect(forecast.refusalReason).toContain("non monotones");
  });

  it("conserve le motif explicite d’une prédiction insuffisante", () => {
    const base = storedRecord();
    const forecast = decodeStoredOutcomeGraphForecast(
      saleId,
      storedRecord({
        prediction: {
          ...base.prediction!,
          prediction_status: "insufficient_data",
          refusal_reason: "Seulement 7 résultats A/B vérifiés.",
          sample_size: 7,
        },
      }),
    );

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.refusalReason).toBe("Seulement 7 résultats A/B vérifiés.");
    expect(forecast.ceiling).toBeNull();
  });
});

describe("getOutcomeGraphForecastForSale (n° 58)", () => {
  type Call = { table: string; steps: Array<[string, ...unknown[]]> };

  function registry(
    evaluation: ShadowEvaluation | null,
    errors: Record<string, { message: string }> = {},
  ) {
    const record = storedRecord();
    const rows: Record<string, unknown> = {
      auction_sales: { id: saleId, status: "scheduled", raw_payload: {} },
      auction_lots: record.lot,
      auction_rounds: record.round,
      auction_predictions: record.prediction,
      auction_feature_snapshots: record.snapshot,
      model_versions: record.model,
      outcome_model_evaluations: evaluation,
      cohort_statistics: record.cohortStatistics,
      cohort_definitions: record.cohortDefinition,
    };
    const calls: Call[] = [];
    mocks.from.mockImplementation((table: string) => {
      const call: Call = { table, steps: [] };
      calls.push(call);
      const query = {} as Record<string, unknown>;
      for (const step of ["select", "eq", "order", "limit"]) {
        query[step] = (...args: unknown[]) => {
          call.steps.push([step, ...args]);
          return query;
        };
      }
      query.maybeSingle = async () =>
        errors[table]
          ? { data: null, error: errors[table] }
          : { data: rows[table] ?? null, error: null };
      return query;
    });
    return calls;
  }

  it("lit la dernière évaluation prospective du modèle de la prédiction", async () => {
    const calls = registry(passedEvaluation());

    const forecast = await getOutcomeGraphForecastForSale(saleId);

    expect(forecast.status).toBe("ready");
    const evaluationRead = calls.find((call) => call.table === "outcome_model_evaluations");
    expect(evaluationRead?.steps).toEqual([
      ["select", "model_version_id, evaluation_status, scored_observation_count, report"],
      ["eq", "model_version_id", "66666666-6666-4666-8666-666666666666"],
      ["eq", "evaluation_mode", "prospective_shadow"],
      ["order", "created_at", { ascending: false }],
      ["order", "id", { ascending: false }],
      ["limit", 1],
    ]);
  });

  it("refuse quand le registre ne contient aucune évaluation du modèle", async () => {
    registry(null);

    const forecast = await getOutcomeGraphForecastForSale(saleId);

    expect(forecast.status).toBe("insufficient_data");
    expect(forecast.refusalReason).toBe("Calibration du modèle non vérifiée.");
  });

  it("échoue, sans prévision ni refus, si la lecture des évaluations échoue", async () => {
    registry(passedEvaluation(), {
      outcome_model_evaluations: { message: "connexion interrompue" },
    });

    await expect(getOutcomeGraphForecastForSale(saleId)).rejects.toThrow(
      "lecture de l’évaluation du modèle Outcome Graph impossible: connexion interrompue",
    );
  });
});

describe("seuils de l’évaluation prospective (n° 58)", () => {
  const migration = readFileSync(
    join(process.cwd(), "supabase/migrations/20260801133817_outcome_evaluation_gate.sql"),
    "utf8",
  ).replace(/--[^\n]*/g, "");
  const literal = (value: number) => String(value).replace(".", "\\.");
  const {
    minScoredObservations,
    maxExpectedCalibrationError,
    minIntervalCoverage80,
    maxIntervalCoverage80,
  } = OUTCOME_SHADOW_EVALUATION_THRESHOLDS;

  it("reprend la couverture à 80 % exigée par la migration", () => {
    expect(migration).toMatch(
      new RegExp(
        `'intervalCoverage80'\\]\\)::numeric\\s+not between ${literal(minIntervalCoverage80)} ` +
          `and ${literal(maxIntervalCoverage80)}\\s`,
      ),
    );
  });

  it("reprend l’erreur de calibration maximale exigée par la migration", () => {
    expect(migration).toMatch(
      new RegExp(
        `'expectedCalibrationError'\\s*\\]\\s*\\)::numeric > ${literal(maxExpectedCalibrationError)}\\s`,
      ),
    );
  });

  it("reprend le nombre d’observations prospectives exigé pour l’activation", () => {
    expect(migration).toMatch(
      new RegExp(
        `latest_evaluation\\.scored_observation_count < ${literal(minScoredObservations)}\\s`,
      ),
    );
    expect(migration).toMatch(
      new RegExp(
        `evaluation_mode = 'prospective_shadow'\\s+and required_observation_count = ` +
          `${literal(minScoredObservations)}\\)`,
      ),
    );
  });
});

describe("contrat public v1 (openapi.yaml)", () => {
  // `surenchereProbability` et `ceiling` ne sont plus lus par l'écran : ce test empêche de les
  // retirer de la réponse tant que le contrat les déclare requis.
  const contract = readFileSync(join(process.cwd(), "openapi.yaml"), "utf8");
  const schema = contract.slice(contract.indexOf("\n    OutcomeGraphForecast:"));
  const required = [
    ...(/^ {6}required:\n((?: {8}- .+\n)+)/m.exec(schema)?.[1] ?? "").matchAll(/- (\S+)/g),
  ].map((match) => match[1]);

  it.each([
    ["prête", decodeStoredOutcomeGraphForecast(saleId, storedRecord())],
    [
      "refusée",
      buildOutcomeGraphRefusal(
        { saleId, startingPriceCents: null, marketValueCents: null },
        "Échantillon vérifié insuffisant.",
      ),
    ],
  ])("sert chaque champ requis sur une prévision %s", (_label, forecast) => {
    expect(required).toContain("saleId");
    expect(Object.keys(forecast)).toEqual(expect.arrayContaining(required));
  });
});
