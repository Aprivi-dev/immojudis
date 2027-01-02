import { fetchLandPlanning } from "./land-planning-provider";
import { fetchLandRisks } from "./land-risks-provider";
import { fetchLandRules } from "./land-rule-extraction";
import { buildLandProjectAnalyses } from "./land-project-analysis";
import { interiorPoint } from "./land-planning/interior-point";
import type {
  LandCoordinates,
  LandLocationInput,
  LandPlanningResult,
  LandProviderOptions,
  LandReport,
  LandRisksResult,
  LandRulesResult,
  LandSourceCheck,
} from "./land-report-types";

/** À changer avec la forme ou le sens du dossier : ceux d'une autre version sont refaits, jamais montrés. */
export const LAND_REPORT_VERSION: LandReport["version"] = "land-report-v1.1";

type LandReportDependencies = {
  planning: typeof fetchLandPlanning;
  risks: typeof fetchLandRisks;
  rules: typeof fetchLandRules;
};
const defaultDependencies: LandReportDependencies = {
  planning: fetchLandPlanning,
  risks: fetchLandRisks,
  rules: fetchLandRules,
};

export async function buildLandReport(
  input: LandLocationInput,
  options: LandProviderOptions = {},
  replaced: Partial<LandReportDependencies> = {},
): Promise<LandReport> {
  const dependencies = { ...defaultDependencies, ...replaced };
  const generatedAt = (options.now?.() ?? new Date()).toISOString();
  let planning: LandPlanningResult;
  try {
    planning = await dependencies.planning(input, options);
  } catch {
    planning = {
      locationStatus: "unresolved",
      coordinates: null,
      codeInsee: null,
      references: { cited: input.references?.length ?? 0, found: 0 },
      parcels: [],
      zones: [],
      documents: [],
      constraints: [],
      checks: [failedCheck("planning", "Urbanisme officiel", generatedAt)],
      warnings: [
        "Le rattachement cadastral et les sources d’urbanisme n’ont pas pu être vérifiés.",
      ],
      completeCoverage: false,
    };
  }
  const results = await Promise.allSettled([
    dependencies.risks(
      {
        parcels: planning.parcels,
        coordinates: riskPoint(planning),
        codeInsee: planning.codeInsee,
      },
      options,
    ),
    dependencies.rules(planning, options),
  ]);
  const risks: LandRisksResult =
    results[0].status === "fulfilled"
      ? results[0].value
      : {
          findings: [],
          checks: [{ ...failedCheck("risks", "Géorisques", generatedAt), retriable: true }],
          warnings: ["La source de risques est temporairement indisponible."],
        };
  const rules: LandRulesResult =
    results[1].status === "fulfilled"
      ? results[1].value
      : {
          rules: [],
          checks: [failedCheck("rules", "Règlement écrit", generatedAt)],
          warnings: [
            "La lecture du règlement n’a pas pu aboutir. Consultez les pièces officielles.",
          ],
          completeCoverage: false,
        };
  return {
    version: LAND_REPORT_VERSION,
    generatedAt,
    planning,
    risks,
    rules,
    projects: buildLandProjectAnalyses({ planning, risks, rules }),
  };
}

/**
 * Les risques se lisent dans la parcelle citée par la vente quand elle est retrouvée (la plus grande s'il
 * y en a plusieurs), plutôt qu'au point de l'adresse, qui peut tomber à côté.
 */
function riskPoint(planning: LandPlanningResult): LandCoordinates | null {
  const [largest] = planning.parcels
    .filter((parcel) => parcel.match !== "address_point")
    .sort((left, right) => (right.surfaceM2 ?? 0) - (left.surfaceM2 ?? 0));
  return (largest && interiorPoint(largest.geometry)) ?? planning.coordinates;
}

function failedCheck(key: string, label: string, checkedAt: string): LandSourceCheck {
  return {
    key,
    label,
    checkedAt,
    status: "unavailable",
    scope: "document",
    sourceUrl:
      key === "risks"
        ? "https://www.georisques.gouv.fr/"
        : "https://www.geoportail-urbanisme.gouv.fr/",
    message:
      "La source n’a pas pu être vérifiée. Aucune absence de risque ou de règle n’est déduite.",
  };
}

const running = new Map<string, Promise<LandReport>>();

/** Le dossier de cette entrée ; deux demandes simultanées partagent la même lecture des sources. */
export function buildLandReportOnce(input: LandLocationInput): Promise<LandReport> {
  const key = JSON.stringify(input);
  const current = running.get(key);
  if (current) return current;
  const task = buildLandReport(input, { timeoutMs: 8_000 }).finally(() => running.delete(key));
  running.set(key, task);
  return task;
}
