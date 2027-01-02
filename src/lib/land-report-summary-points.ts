/** « À regarder de près » : les constats officiels qui touchent le terrain, du plus coûteux au moins coûteux. */
import { formatNumber, formatSurface } from "@/lib/format/numbers";
import {
  isLotOnly,
  LAND_ZONE_FAMILY_TEXT,
  landZoneFamily,
  parcelSurfaceGap,
  totalSurface,
} from "@/lib/land-report-coherence";
import {
  isBuildable,
  groundExtent,
  isLaterZone,
  isRestrictedZone,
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
  const later = zoning.zones.filter(isLaterZone);
  const limited = zoning.zones.filter(isRestrictedZone);
  const partial = zoning.restrictedShare;
  if (partial === null && later.length + limited.length < zoning.zones.length) return null;
  if (!later.length && !limited.length) return null;
  const check =
    context.propertyFamily === "land"
      ? "Demandez à la mairie ce qui peut y être construit (certificat d’urbanisme, comptez un à deux mois)."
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
        : `En partie en ${names}, environ ${formatNumber(Math.min(99, Math.max(1, partial * 100)))} % du terrain : construire y est en principe très limité`,
    check,
  };
}

/** Les constats de ce genre qui couvrent vraiment une parcelle retenue, ceux d'un même code réunis. */
function constraintsOn(
  ground: LandGround,
  matches: (constraint: LandConstraint) => boolean,
): { suffix: string; constraints: LandConstraint[] }[] {
  const found = ground.report.planning.constraints.filter(matches);
  return [...new Set(found.map(({ typeCode }) => typeCode))].flatMap((code) => {
    const constraints = found.filter(({ typeCode }) => typeCode === code);
    const touched = parcelsUnder(ground, constraints);
    return touched.length ? [{ suffix: placeSuffix(ground, touched), constraints }] : [];
  });
}

/** Le premier de ces constats, quand le code ne change pas la phrase. */
const constraintOn = (...args: Parameters<typeof constraintsOn>) =>
  constraintsOn(...args)[0] ?? null;

/** Une prescription du PLU : le code « 05 » n'a pas le même sens dans la couche d'information. */
const isPrescription = (constraint: LandConstraint, code: string) =>
  constraint.kind === "prescription" && constraint.typeCode?.split("-")[0] === code;
const isServitude = (constraint: LandConstraint, ...categories: string[]) =>
  constraint.kind === "servitude" && categories.includes(constraint.typeCode ?? "");

const EXTENTS = ["all", "part", "sliver"];

function reservedPoint({ ground, context }: PointInput): LandSummaryPoint | null {
  if (isLotOnly(context.propertyFamily)) return null;
  const [found] = constraintsOn(
    ground,
    (constraint) =>
      isPrescription(constraint, "05") ||
      (constraint.kind === "prescription" && /emplacements? réservés?/i.test(constraint.label)),
  )
    .map(({ suffix, constraints }) => ({
      suffix,
      extent: groundExtent(ground, constraints),
      // « 05-07 » : secteur où l'on ne construit pas avant un projet d'aménagement d'ensemble.
      frozen: /^05-07/.test(constraints[0]!.typeCode ?? ""),
    }))
    // Le plus étendu d'abord, et le gel à étendue égale : un liseré ne cache pas un terrain entier.
    .sort(
      (left, right) =>
        EXTENTS.indexOf(left.extent) - EXTENTS.indexOf(right.extent) ||
        Number(right.frozen) - Number(left.frozen),
    );
  if (!found) return null;
  const { extent, frozen } = found;
  const where = extent === "all" ? "le terrain" : "au moins une partie du terrain";
  const title =
    extent === "sliver"
      ? frozen
        ? "Un secteur où le plan d’urbanisme gèle les constructions, en attendant un projet, touche la limite ou une partie du terrain"
        : "Un secteur que le plan d’urbanisme réserve à un projet public, ou gèle, touche la limite ou une partie du terrain"
      : frozen
        ? `Le plan d’urbanisme gèle les constructions sur ${where}, en attendant un projet`
        : `Le plan d’urbanisme réserve ${where} à un projet public, ou y gèle les constructions`;
  return {
    key: "reserved",
    title: `${title}${found.suffix}`,
    check: "Demandez à la mairie quel projet, quelle surface et jusqu’à quand.",
  };
}

function woodlandPoint({ ground, context }: PointInput): LandSummaryPoint | null {
  if (isLotOnly(context.propertyFamily)) return null;
  const found = constraintOn(ground, (constraint) => isPrescription(constraint, "01"));
  return (
    found && {
      key: "woodland",
      title: `Un espace boisé classé couvre au moins une partie du terrain${found.suffix}`,
      check:
        "Demandez à la mairie quelle surface : y défricher est interdit, et tout projet qui compromet le boisement aussi.",
    }
  );
}

/** Le premier motif reconnu donne le libellé ; `rank` va de la crue la plus probable à la moins probable. */
const FLOOD_SCENARIOS = [
  {
    pattern: /changement climatique/i,
    rank: 2,
    label: "crue de probabilité moyenne, avec changement climatique",
  },
  { pattern: /fort/i, rank: 0, label: "crue de probabilité forte" },
  { pattern: /moyen/i, rank: 1, label: "crue de probabilité moyenne" },
  { pattern: /faible/i, rank: 3, label: "crue de probabilité faible" },
];

/** Les zones inondables qui contiennent le point lu, la plus probable d'abord ; une probabilité illisible passe en dernier. */
function floodFindings(ground: LandGround) {
  return officialFindings(ground, "tri")
    .map(({ finding, read }) => ({
      read,
      scenario: FLOOD_SCENARIOS.find(({ pattern }) => pattern.test(finding.level ?? "")),
    }))
    .sort((left, right) => (left.scenario?.rank ?? 9) - (right.scenario?.rank ?? 9));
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
    "Lisez l’état des risques, à demander s’il manque, et le règlement du plan en mairie : interdictions et travaux imposés.";
  const [flood] = isFloodAlreadyRaised(input) ? [] : floodFindings(ground);
  if (flood) {
    return {
      key: "flood",
      title: `${opening} une zone inondable cartographiée${flood.scenario ? ` (${flood.scenario.label})` : ""}${placeSuffix(ground, flood.read)}`,
      check: plan
        ? `Cherchez des traces d’eau. ${planCheck}`
        : "Cherchez des traces d’eau (murs, cave) et demandez si le bien a déjà été inondé.",
    };
  }
  return (
    plan && {
      key: "prevention-plan",
      title: `${opening} le périmètre d’un plan de prévention des risques naturels ou miniers${plan.suffix}`,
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
        ? "Si le terrain est constructible, le vendeur doit en principe fournir une étude de sol : cherchez-la dans les pièces, sinon demandez-la."
        : "Regardez les fissures, dedans et dehors, surtout en escalier.",
    };
  }
  return null;
}

function pollutionPoint({ ground, context, toSeller }: PointInput): LandSummaryPoint | null {
  if (context.propertyFamily === "apartment") return null;
  const servitude = constraintOn(ground, (constraint) => isServitude(constraint, "PM2", "PM3"));
  if (servitude) {
    return {
      key: "pollution",
      title: `Une servitude liée à une pollution ou à un risque industriel touche la parcelle${servitude.suffix}`,
      check: `Demandez à la mairie l’acte de la servitude (interdictions, travaux), et ${toSeller} les études de sol.`,
    };
  }
  return officialFindings(ground, "ssp").some(({ finding }) => finding.scope === "parcel")
    ? {
        key: "pollution",
        title: "Un ancien site industriel ou un site pollué connu est recensé sur la parcelle",
        check: `Ce recensement ne prouve pas une pollution : demandez ${toSeller} les études de sol et les usages interdits.`,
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
      title: `Secteur protégé : les travaux extérieurs peuvent exiger une autorisation, souvent après avis de l’architecte des Bâtiments de France${found.suffix}`,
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
