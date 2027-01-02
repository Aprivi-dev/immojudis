/**
 * Ce qu'un dossier du terrain gardé a pu lire, ce qu'une panne laisse de l'ancien, et quand recommencer. MODULE PUR.
 */
import { currentBuildings } from "@/lib/land-planning/buildings";
import type { StoredLandReport } from "@/lib/land-report-compact";
import type {
  LandConstraint,
  LandParcel,
  LandPlanningResult,
  LandRiskFinding,
  LandRisksResult,
  LandRulesResult,
  LandSourceCheck,
} from "@/lib/land-report-types";
import { NO_RISK_FINDING_WARNING } from "@/lib/land-risks/helpers";

const DAY_MS = 86_400_000;
/** Un dossier lu en entier est refait au bout de trente jours. */
const REFRESH_DAYS = 30;
/** Une lecture incomplète est reprise après 1, 2, 4, puis 7 jours. */
const RETRY_DAYS = [1, 2, 4, 7] as const;

/** Fiches des documents d'urbanisme : le résumé ne s'en sert pas, leur panne ne fait pas relire le dossier. */
const DOCUMENT_DETAILS = "gpu.document-details";
const LOCATION_KEYS: readonly string[] = ["geocode.address", "cadastre.parcels"];

/** Aucune panne passagère dans cette partie ? Une erreur définitive reste « non vérifiée » : relire n'y changerait rien. */
export type LandReportCoverage = { planning: boolean; risks: boolean; rules: boolean };

export function landReportCoverage(
  report: Pick<StoredLandReport, "planning" | "risks" | "rules">,
): LandReportCoverage {
  return {
    planning: !planningChecks(report.planning).some(
      (check) => check.retriable && check.key !== DOCUMENT_DETAILS,
    ),
    risks: !report.risks.checks.some((check) => check.retriable),
    rules: !report.rules.checks.some((check) => check.retriable),
  };
}

/** Parcelles trouvées par leur référence : le géocodage ne compte que s'il a manqué pour en chercher une autre. */
function planningChecks({ parcels, references, checks }: LandPlanningResult): LandSourceCheck[] {
  const addressMissed = references.notFound?.some(
    ({ outcome }) => outcome === "address_unavailable",
  );
  return byReference(parcels) && !addressMissed
    ? checks.filter(({ key }) => key !== "geocode.address")
    : checks;
}

function byReference(parcels: LandParcel[]): boolean {
  return parcels.some((parcel) => parcel.match !== "address_point");
}

/**
 * Le dossier à garder après une nouvelle lecture de la même vente, à la même adresse : source par source, ce qu'une panne
 * empêche de relire reste celui d'avant. Rien n'est repris d'un autre endroit.
 */
export function mergeLandReport(
  previous: StoredLandReport,
  next: StoredLandReport,
): StoredLandReport {
  const planning = mergePlanning(previous.planning, next.planning);
  const risks = mergeRisks(previous, next, planning);
  const rules = mergeRules(previous, next, planning);
  const buildings =
    currentBuildings(next.buildings, planning) ?? currentBuildings(previous.buildings, planning);
  const keptPrevious = planning !== next.planning || risks !== next.risks || rules !== next.rules;
  return {
    version: next.version,
    // La date affichée est celle de la partie la plus ancienne.
    generatedAt: keptPrevious ? previous.generatedAt : next.generatedAt,
    planning,
    risks,
    rules,
    ...(buildings ? { buildings } : {}),
  };
}

/** `next` tel quel si rien n'est repris de `previous`. */
function mergePlanning(previous: LandPlanningResult, next: LandPlanningResult): LandPlanningResult {
  if (!next.parcels.length || parcelsKey(previous) !== parcelsKey(next)) {
    const more = previous.parcels.length - next.parcels.length;
    return !isLocated(next) && (more > 0 || (more === 0 && isLocated(previous))) ? previous : next;
  }
  const reading = ({ checks, constraints, zones }: LandPlanningResult): Reading => ({
    checks,
    isUnread,
    hasFindings: (key) =>
      key === "gpu.zone-urba"
        ? zones.length > 0
        : constraints.some(({ layer }) => `gpu.${layer}` === key),
  });
  const kept = keptSources(reading(previous), reading(next));
  if (!kept.size) return next;
  const keepsReferences = kept.has("cadastre.parcels") || (!isLocated(next) && isLocated(previous));
  const from = (key: string) => (kept.has(key) ? previous : next);
  const isKept = ({ layer }: LandConstraint) => kept.has(`gpu.${layer}`);
  return {
    ...next,
    coordinates: from("geocode.address").coordinates,
    codeInsee: from("geocode.address").codeInsee,
    references: (keepsReferences ? previous : next).references,
    zones: kept.has("gpu.zone-urba") ? union(previous.zones, next.zones) : next.zones,
    documents:
      kept.has("gpu.document") || kept.has(DOCUMENT_DETAILS)
        ? union(previous.documents, next.documents)
        : next.documents,
    constraints: union(previous.constraints.filter(isKept), next.constraints),
    checks: mergeChecks(previous.checks, next.checks, kept),
    warnings: from(DOCUMENT_DETAILS).warnings,
    completeCoverage: previous.completeCoverage,
  };
}

function mergeRisks(
  previous: StoredLandReport,
  next: StoredLandReport,
  planning: LandPlanningResult,
): LandRisksResult {
  const reading = ({ checks, findings }: LandRisksResult): Reading => {
    const hasFindings = (key: string) => findings.some((finding) => isFromSource(finding, key));
    return {
      checks,
      // « Partielle » sans constat : la réponse n'a pas pu être interprétée.
      isUnread: (check) =>
        isUnread(check) || (check.status === "partial" && !hasFindings(check.key)),
      hasFindings,
    };
  };
  const [before, after] = [reading(previous.risks), reading(next.risks)];
  const place = riskPlaceKey(planning);
  if (riskPlaceKey(next.planning) !== place) {
    // Un autre point de la même parcelle vaut mieux que rien ; une autre parcelle, jamais.
    const sameParcels =
      planning.parcels.length > 0 && parcelsKey(next.planning) === parcelsKey(planning);
    return sameParcels && !hasRead(before) ? next.risks : previous.risks;
  }
  if (riskPlaceKey(previous.planning) !== place) return next.risks;
  // Rien de lu (une seule vérification quand tout le service manque) : l'ancienne lecture reste entière.
  if (!hasRead(after)) return hasRead(before) ? previous.risks : next.risks;
  const kept = keptSources(before, after);
  if (!kept.size) return next.risks;
  const isKept = (finding: LandRiskFinding) => [...kept].some((key) => isFromSource(finding, key));
  const merged = [
    ...previous.risks.findings.filter(isKept),
    ...next.risks.findings.filter((finding) => !isKept(finding)),
  ];
  // Un avertissement n'a que son texte, qui commence par le libellé de sa source.
  const labels = [...before.checks, ...after.checks].flatMap(({ key, label }) =>
    kept.has(key) ? [label] : [],
  );
  const isAboutKept = (warning: string) => labels.some((label) => warning.startsWith(label));
  return {
    findings: merged,
    checks: mergeChecks(previous.risks.checks, next.risks.checks, kept),
    warnings: [
      ...next.risks.warnings.filter(
        (warning) =>
          !isAboutKept(warning) && !(merged.length && warning === NO_RISK_FINDING_WARNING),
      ),
      ...previous.risks.warnings.filter(isAboutKept),
    ],
  };
}

/** Le règlement suit les zones gardées ; à zones égales, une panne laisse l'ancien. */
function mergeRules(
  previous: StoredLandReport,
  next: StoredLandReport,
  planning: LandPlanningResult,
): LandRulesResult {
  const zones = zonesKey(planning);
  if (zonesKey(previous.planning) !== zones) return next.rules;
  if (zonesKey(next.planning) !== zones) return previous.rules;
  const unread =
    !landReportCoverage(next).rules ||
    next.planning.checks.some((check) => check.key === DOCUMENT_DETAILS && isUnread(check));
  return unread && previous.rules.rules.length ? previous.rules : next.rules;
}

type Reading = {
  checks: LandSourceCheck[];
  isUnread: (check: LandSourceCheck) => boolean;
  hasFindings: (key: string) => boolean;
};

/** L'identifiant d'un constat commence par la clé de sa source (`tri-1`) ; son libellé, affiché, peut changer. */
function isFromSource({ id }: LandRiskFinding, key: string): boolean {
  return id.startsWith(`${key}-`);
}

function hasRead({ checks, isUnread, hasFindings }: Reading): boolean {
  return checks.some((check) => !isUnread(check) || hasFindings(check.key));
}

/** Les sources que la nouvelle lecture n'a pas pu lire, et dont l'ancienne avait une réponse ou des constats. */
function keptSources(previous: Reading, next: Reading): Set<string> {
  const before = new Map(previous.checks.map((check) => [check.key, check]));
  return new Set(
    next.checks.flatMap((check) => {
      const old = before.get(check.key);
      if (!old || !next.isUnread(check)) return [];
      return previous.hasFindings(check.key) || !previous.isUnread(old) ? [check.key] : [];
    }),
  );
}

/** Pas interrogée ou en panne, même définitive, même pour une seule des parcelles ; une liste trop longue est lue. */
function isUnread(check: LandSourceCheck): boolean {
  return (
    check.status === "unavailable" ||
    check.status === "not_checked" ||
    check.retriable === true ||
    (check.status === "partial" && (check.httpStatus ?? 200) >= 400)
  );
}

function mergeChecks(
  previous: LandSourceCheck[],
  next: LandSourceCheck[],
  kept: ReadonlySet<string>,
): LandSourceCheck[] {
  return next.map((check) =>
    kept.has(check.key) ? (previous.find(({ key }) => key === check.key) ?? check) : check,
  );
}

/** Les éléments de `first`, puis ceux que seul `second` connaît. */
function union<T extends { id: string }>(first: T[], second: T[]): T[] {
  const known = new Set(first.map(({ id }) => id));
  return [...first, ...second.filter(({ id }) => !known.has(id))];
}

/** Ni l'adresse ni le cadastre ne sont en panne, même pour une seule des références. */
function isLocated(planning: LandPlanningResult): boolean {
  return (
    !planningChecks(planning).some(
      (check) =>
        LOCATION_KEYS.includes(check.key) &&
        (check.status === "unavailable" || check.retriable === true),
    ) && !planning.references.notFound?.some(({ outcome }) => outcome === "unavailable")
  );
}

/** Les risques se lisent dans la parcelle citée quand elle est retrouvée, sinon au point de l'adresse (`riskPoint`). */
function riskPlaceKey(planning: LandPlanningResult): string {
  const parcels = parcelsKey(planning);
  if (byReference(planning.parcels)) return parcels;
  const { coordinates, codeInsee } = planning;
  return JSON.stringify([parcels, coordinates?.longitude, coordinates?.latitude, codeInsee]);
}

function parcelsKey({ parcels }: LandPlanningResult): string {
  return JSON.stringify(parcels.map((parcel) => parcel.id).sort());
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
