/**
 * Ce qu'un dossier du terrain gardé a pu lire, ce qu'une panne laisse de l'ancien, et quand recommencer. MODULE PUR.
 */
import type { StoredLandReport } from "@/lib/land-report-compact";
import type { LandPlanningResult, LandSourceCheck } from "@/lib/land-report-types";

const DAY_MS = 86_400_000;
/** Un dossier lu en entier est refait au bout de trente jours. */
const REFRESH_DAYS = 30;
/** Une lecture incomplète est reprise après 1, 2, 4, puis 7 jours. */
const RETRY_DAYS = [1, 2, 4, 7] as const;

/** Chaque partie a-t-elle pu être lue ? Une source vide ou non interrogée n'est pas une panne. */
export type LandReportCoverage = { planning: boolean; risks: boolean; rules: boolean };

export function landReportCoverage(
  report: Pick<StoredLandReport, "planning" | "risks" | "rules">,
): LandReportCoverage {
  return {
    planning: planningRead(report.planning),
    risks: !report.risks.checks.some(isOutage),
    // Un règlement trop lourd ou sans texte lisible le restera : seule une panne passagère compte.
    rules: !report.rules.checks.some((check) => check.retriable),
  };
}

function isOutage(check: LandSourceCheck): boolean {
  return check.status === "unavailable" || check.retriable === true;
}

function planningRead({ parcels, checks }: LandPlanningResult): boolean {
  // Une parcelle trouvée par sa référence ne doit rien au géocodage de l'adresse.
  const byReference = parcels.some((parcel) => parcel.match !== "address_point");
  return !checks.some(
    (check) => isOutage(check) && !(byReference && check.key === "geocode.address"),
  );
}

/**
 * Le dossier à garder après une nouvelle lecture de la même vente, à la même adresse : ce qu'une panne empêche de relire
 * reste celui d'avant, avec ses dates. Les risques ne sont repris que lus au même endroit.
 */
export function mergeLandReport(
  previous: StoredLandReport,
  next: StoredLandReport,
): StoredLandReport {
  const planningSource =
    planningRank(previous.planning) > planningRank(next.planning) ? previous : next;
  const { planning } = planningSource;
  const readings = [next, previous].filter((report) => sameRiskPlace(report.planning, planning));
  const risksSource = readings.find((report) => landReportCoverage(report).risks) ?? readings[0];
  const sameZones =
    planningSource === next && zonesKey(previous.planning) === zonesKey(next.planning);
  const rulesSource =
    sameZones && !landReportCoverage(next).rules && previous.rules.rules.length
      ? previous
      : planningSource;
  const keptPrevious = [planningSource, risksSource, rulesSource].includes(previous);
  return {
    version: next.version,
    // La date affichée est celle de la partie la plus ancienne.
    generatedAt: keptPrevious ? previous.generatedAt : next.generatedAt,
    planning,
    risks: risksSource.risks,
    rules: rulesSource.rules,
  };
}

/** Lu en entier, puis avec une parcelle, puis sans rien. */
function planningRank(planning: LandPlanningResult): number {
  return planningRead(planning) ? 2 : planning.parcels.length ? 1 : 0;
}

function sameRiskPlace(left: LandPlanningResult, right: LandPlanningResult): boolean {
  return riskPlaceKey(left) === riskPlaceKey(right);
}

function riskPlaceKey({ parcels, coordinates, codeInsee }: LandPlanningResult): string {
  return JSON.stringify([
    parcels.map((parcel) => parcel.id).sort(),
    coordinates?.longitude,
    coordinates?.latitude,
    codeInsee,
  ]);
}

function zonesKey({ zones }: LandPlanningResult): string {
  return JSON.stringify(zones.map((zone) => [zone.label, zone.documentId]).sort());
}

/** `failureCount` : lectures incomplètes de suite, celle-ci comprise ; 0 : le dossier a été lu en entier. */
export function nextLandReportCheck(now: Date, failureCount: number): Date {
  const days = failureCount
    ? RETRY_DAYS[Math.min(failureCount, RETRY_DAYS.length) - 1]
    : REFRESH_DAYS;
  return new Date(now.getTime() + days * DAY_MS);
}
