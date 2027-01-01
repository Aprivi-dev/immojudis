/** « À regarder de près » : les constats officiels qui touchent le terrain, du plus coûteux au moins coûteux. */
import { formatNumber, formatSurface } from "@/lib/format/numbers";
import {
  LAND_ZONE_FAMILY_TEXT,
  landZoneFamily,
  parcelSurfaceGap,
} from "@/lib/land-report-coherence";
import {
  isBuildable,
  isLotOnly,
  listed,
  parcelName,
  parcelsRead,
  parcelsUnder,
  placeSuffix,
  type LandGround,
  type LandZoning,
} from "@/lib/land-report-summary-ground";
import type { LandSummaryContext, LandSummaryPoint } from "@/lib/land-report-summary";
import type { LandConstraint, LandParcel, LandRiskFinding } from "@/lib/land-report-types";

type PointInput = {
  ground: LandGround;
  zoning: LandZoning;
  context: Pick<LandSummaryContext, "propertyFamily" | "landSurfaceM2" | "knownRiskTypes">;
  /** « à l'avocat poursuivant », « au notaire »… */
  toSeller: string;
};
type PointRule = (input: PointInput) => LandSummaryPoint | null;

/** Dans l'ordre d'importance pour un acheteur : les trois premiers sont affichés. */
const POINT_RULES: readonly PointRule[] = [
  surfacePoint,
  zonePoint,
  reservedPoint,
  woodlandPoint,
  waterPoint,
  clayPoint,
  pollutionPoint,
  groundPoint,
  protectedPoint,
];

export function landSummaryPoints(input: PointInput): LandSummaryPoint[] {
  return POINT_RULES.flatMap((rule) => rule(input) ?? []);
}

/** Le sujet est déjà parmi les points relevés dans les pièces, plus haut sur la fiche. */
export function isFloodAlreadyRaised({ ground, context }: PointInput): boolean {
  return context.knownRiskTypes.includes("flood_zone") && floodFindings(ground).length > 0;
}

/** Surface du lot au cadastre ; `null` si celle d'une parcelle manque. */
export function totalSurface(parcels: Pick<LandParcel, "surfaceM2">[]): number | null {
  return parcels.reduce<number | null>(
    (total, { surfaceM2 }) => (total === null || surfaceM2 === null ? null : total + surfaceM2),
    0,
  );
}

function surfacePoint({ ground, context, toSeller }: PointInput): LandSummaryPoint | null {
  const { cited, found } = ground.report.planning.references;
  // Des références manquantes expliquent déjà l'écart.
  if (!ground.identified || isLotOnly(context.propertyFamily) || found < cited) return null;
  if (!parcelSurfaceGap(ground.parcels, context.landSurfaceM2)) return null;
  return {
    key: "surface",
    title: `Surface : ${formatSurface(totalSurface(ground.parcels))} au cadastre, ${formatSurface(context.landSurfaceM2)} dans l’annonce`,
    check: `Demandez ${toSeller} la liste des parcelles vendues.`,
  };
}

function zonePoint({ ground, zoning, context }: PointInput): LandSummaryPoint | null {
  if (!ground.identified || !isBuildable(context.propertyFamily)) return null;
  const later = zoning.zones.filter((zone) => zone.type === "AUs");
  const limited = zoning.zones.filter((zone) => /^[AN]$/.test(landZoneFamily(zone) ?? ""));
  const partial = zoning.restrictedShare;
  if (partial === null && later.length + limited.length < zoning.zones.length) return null;
  if (!later.length && !limited.length) return null;
  const check =
    context.propertyFamily === "land"
      ? "Demandez à la mairie ce qui peut y être construit (certificat d’urbanisme)."
      : "Demandez à la mairie si une extension est possible.";
  if (!limited.length) {
    return {
      key: "zone",
      title:
        "Classée en zone à urbaniser plus tard (AUs) : construire y suppose en général une évolution du PLU",
      check,
    };
  }
  const names = listed([
    ...new Set(limited.map((zone) => LAND_ZONE_FAMILY_TEXT[landZoneFamily(zone)!].name)),
  ]);
  const touched = ground.parcels.filter((parcel) =>
    limited.some((zone) => zone.parcelIds.includes(parcel.id)),
  );
  return {
    key: "zone",
    title:
      partial === null
        ? `Classée en ${names} : construire y est en principe très limité${placeSuffix(ground, touched)}`
        : `En partie en ${names}, environ ${formatNumber(partial * 100)} % du terrain : construire y est en principe très limité`,
    check,
  };
}

/** Le premier des constats de ce genre qui couvre vraiment une parcelle retenue. */
function constraintOn(
  ground: LandGround,
  matches: (constraint: LandConstraint) => boolean,
): { suffix: string } | null {
  for (const constraint of ground.report.planning.constraints.filter(matches)) {
    const touched = parcelsUnder(ground, constraint);
    if (touched.length) return { suffix: placeSuffix(ground, touched) };
  }
  return null;
}

/** Une prescription du PLU : le code « 05 » n'a pas le même sens dans la couche d'information. */
const isPrescription = (constraint: LandConstraint, code: string) =>
  constraint.kind === "prescription" && constraint.typeCode?.split("-")[0] === code;
const isServitude = (constraint: LandConstraint, ...categories: string[]) =>
  constraint.kind === "servitude" && categories.includes(constraint.typeCode ?? "");

function reservedPoint({ ground, context }: PointInput): LandSummaryPoint | null {
  if (isLotOnly(context.propertyFamily)) return null;
  const found = constraintOn(
    ground,
    (constraint) =>
      isPrescription(constraint, "05") ||
      (constraint.kind === "prescription" && /emplacements? réservés?/i.test(constraint.label)),
  );
  return (
    found && {
      key: "reserved",
      title: `Une partie du terrain est réservée pour un projet public${found.suffix}`,
      check: "Demandez à la mairie quel projet et quelle surface.",
    }
  );
}

function woodlandPoint({ ground, context }: PointInput): LandSummaryPoint | null {
  if (isLotOnly(context.propertyFamily)) return null;
  const found = constraintOn(ground, (constraint) => isPrescription(constraint, "01"));
  return (
    found && {
      key: "woodland",
      title: `Un espace boisé classé couvre au moins une partie du terrain${found.suffix}`,
      check:
        "Demandez à la mairie quelle surface : y défricher est interdit, et y construire très limité.",
    }
  );
}

const FLOOD_PROBABILITIES = [
  [/fort/i, "forte"],
  [/moyen/i, "moyenne"],
  [/faible/i, "faible"],
] as const;

function floodFindings(ground: LandGround) {
  return officialFindings(ground, "tri").map(({ finding, read }) => ({
    read,
    rank: FLOOD_PROBABILITIES.findIndex(([pattern]) => pattern.test(finding.level ?? "")),
  }));
}

/** Une servitude PM1, ou le zonage du plan de prévention que le PLU reprend dans ses prescriptions. */
const isNaturalRiskPlan = (constraint: LandConstraint) =>
  isServitude(constraint, "PM1") ||
  (isPrescription(constraint, "02") &&
    /\bPPR(?!T|M\b)|plan de prévention des risques (?:naturels|d['’]inondation)/i.test(
      constraint.label,
    ));

/** Zone inondable et plan de prévention : un seul point, avec la question du plan quand les deux sont là. */
function waterPoint(input: PointInput): LandSummaryPoint | null {
  const { ground, context } = input;
  const inBuilding = context.propertyFamily === "apartment";
  const opening = inBuilding ? "L’immeuble est dans" : "Dans";
  const plan = constraintOn(ground, isNaturalRiskPlan);
  const planCheck =
    "Lisez l’état des risques joint à la vente : il indique la zone et les travaux imposés.";
  // La plus probable des crues dont la zone contient le point ; une probabilité illisible passe en dernier.
  const [flood] = isFloodAlreadyRaised(input)
    ? []
    : floodFindings(ground).sort((left, right) => (left.rank >>> 0) - (right.rank >>> 0));
  if (flood) {
    const probability = FLOOD_PROBABILITIES[flood.rank]?.[1];
    return {
      key: "flood",
      title: `${opening} une zone inondable cartographiée${probability ? ` (crue de probabilité ${probability})` : ""}${placeSuffix(ground, flood.read)}`,
      check: plan
        ? `Cherchez des traces d’eau. ${planCheck}`
        : "Cherchez des traces d’eau (murs, cave) et demandez si le bien a déjà été inondé.",
    };
  }
  return (
    plan && {
      key: "prevention-plan",
      title: `${opening} le périmètre d’un plan de prévention des risques naturels${plan.suffix}`,
      check: planCheck,
    }
  );
}

function clayPoint({ ground, context }: PointInput): LandSummaryPoint | null {
  if (!isBuildable(context.propertyFamily)) return null;
  const isLand = context.propertyFamily === "land";
  for (const { finding, read } of officialFindings(ground, "rga")) {
    const exposure = finding.level ?? "";
    const level = /fort/i.test(exposure) ? "forte" : /moyen/i.test(exposure) ? "moyenne" : null;
    if (!level || (level === "moyenne" && !isLand)) continue;
    return {
      key: "clay",
      title: `Sol argileux : exposition ${level} au retrait et au gonflement${placeSuffix(ground, read)}`,
      check: isLand
        ? "Demandez si une étude de sol existe."
        : "Regardez les fissures, dedans et dehors, surtout en escalier.",
    };
  }
  return null;
}

function pollutionPoint({ ground, context, toSeller }: PointInput): LandSummaryPoint | null {
  if (context.propertyFamily === "apartment") return null;
  const check = `Demandez ${toSeller} les études de sol et les usages interdits.`;
  const servitude = constraintOn(ground, (constraint) => isServitude(constraint, "PM2", "PM3"));
  if (servitude) {
    return {
      key: "pollution",
      title: `Une servitude liée à une pollution ou à un site industriel touche la parcelle${servitude.suffix}`,
      check,
    };
  }
  return officialFindings(ground, "ssp").some(({ finding }) => finding.scope === "parcel")
    ? {
        key: "pollution",
        title: "Un site pollué ou un ancien site industriel est recensé sur la parcelle",
        check,
      }
    : null;
}

const NEARBY_M = 100;

/** Cavité ou mouvement de terrain sur la parcelle, ou à une distance connue et proche. */
function groundPoint({ ground, context }: PointInput): LandSummaryPoint | null {
  if (!ground.identified || context.propertyFamily === "apartment") return null;
  const [nearest] = ground.report.risks.findings
    .filter(({ id }) => /^(?:cavites|mvt)-/.test(id))
    .flatMap((finding) => {
      const event = finding.id.startsWith("mvt-")
        ? "Mouvement de terrain recensé"
        : "Cavité souterraine recensée";
      if (finding.scope === "parcel") return { event, distance: 0, where: "sur la parcelle" };
      // La distance part du point interrogé : elle ne vaut que si ce point est dans la parcelle.
      const [from] = parcelsRead(ground, { ...finding, scope: "point" });
      const distance = finding.distanceM;
      if (finding.scope === "commune" || !from || distance == null || distance > NEARBY_M)
        return [];
      const about =
        distance < 10 ? "à moins de 10 m" : `à environ ${Math.round(distance / 10) * 10} m`;
      const of = ground.parcels.length > 1 ? ` de la parcelle ${parcelName(from)}` : "";
      return { event, distance, where: `${about}${of}` };
    })
    .sort((left, right) => left.distance - right.distance);
  return nearest
    ? {
        key: "ground",
        title: `${nearest.event} ${nearest.where}`,
        check:
          "Regardez les fissures et les affaissements ; demandez en mairie les études connues.",
      }
    : null;
}

function protectedPoint({ ground, context }: PointInput): LandSummaryPoint | null {
  if (!isBuildable(context.propertyFamily)) return null;
  const found = constraintOn(ground, (constraint) => isServitude(constraint, "AC1", "AC2", "AC4"));
  return (
    found && {
      key: "protected",
      title: `Secteur protégé : les travaux extérieurs peuvent demander un accord particulier${found.suffix}`,
      check: "Repérez les travaux visibles de la rue, et demandez les règles en mairie.",
    }
  );
}

/** Les constats d'une source Géorisques qui portent sur le terrain : ni la commune, ni un rayon, ni un historique. */
function officialFindings(
  ground: LandGround,
  source: string,
): { finding: LandRiskFinding; read: LandParcel[] }[] {
  return ground.report.risks.findings
    .filter(({ id, status }) => id.startsWith(`${source}-`) && status === "mapped")
    .map((finding) => ({ finding, read: parcelsRead(ground, finding) }))
    .filter(({ read }) => read.length > 0);
}
