/**
 * Le terrain tel que le résumé peut en parler : les parcelles retenues, ce que chaque carte y a vraiment lu, et ce
 * qu'elle n'a pas pu lire. Une carte de commune ou de rayon ne dit rien du bien ; une carte lue en un point ne vaut
 * que pour la parcelle où tombe ce point.
 */
import { containsPoint, coveredShare } from "@/lib/land-planning/coverage";
import { landZoneFamily } from "@/lib/land-report-coherence";
import type {
  LandConstraint,
  LandCoordinates,
  LandParcel,
  LandReport,
  LandScope,
  LandSourceCheck,
  LandZone,
} from "@/lib/land-report-types";
import type { PropertyFamily } from "@/lib/property-type-family";

export type LandGround = {
  report: Pick<LandReport, "planning" | "risks">;
  parcels: LandParcel[];
  /** La parcelle du bien est retenue (confirmée ou probable). Sinon, seul le point de l'adresse compte. */
  identified: boolean;
};

/** « 0A », « 0012 » au cadastre : « A », « 12 » à l'écran. */
export const withoutPadding = (value: string) => value.replace(/^0+(?=.)/, "");

/** « AB 12 ». */
export function parcelName({ section, number }: Pick<LandParcel, "section" | "number">): string {
  return `${withoutPadding(section)} ${withoutPadding(number)}`;
}

export function listed(names: string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} et ${names.at(-1)}` : names.join("");
}

/** « , sur la parcelle AB 13 » quand un constat ne vaut que pour une partie du lot. */
export function placeSuffix({ identified, parcels }: LandGround, touched: LandParcel[]): string {
  if (!identified) return ", au point de l’adresse";
  if (touched.length === parcels.length) return "";
  return touched.length > 1
    ? `, sur les parcelles ${listed(touched.map(parcelName))}`
    : `, sur la parcelle ${parcelName(touched[0]!)}`;
}

/** Le point interrogé, tel qu'il figure dans l'adresse de la requête : un constat ne le répète pas ailleurs. */
function queriedPoint(sourceUrl: string): LandCoordinates | null {
  if (!URL.canParse(sourceUrl)) return null;
  const { searchParams } = new URL(sourceUrl);
  const [longitude, latitude] = searchParams.get("latlon")?.split(",") ?? [
    searchParams.get("longitude"),
    searchParams.get("latitude"),
  ];
  if (!longitude || !latitude) return null;
  const point = { longitude: Number(longitude), latitude: Number(latitude) };
  return Number.isFinite(point.longitude) && Number.isFinite(point.latitude) ? point : null;
}

/** Les parcelles que cette lecture concerne ; vide si elle ne dit rien du bien. */
export function parcelsRead(
  { identified, parcels }: LandGround,
  reading: { scope: LandScope; sourceUrl: string },
): LandParcel[] {
  if (reading.scope === "point") {
    const point = queriedPoint(reading.sourceUrl);
    return point ? parcels.filter((parcel) => containsPoint(parcel.geometry, point)) : [];
  }
  return reading.scope === "parcel" && identified ? parcels : [];
}

/** En dessous, un périmètre touche la limite de la parcelle sans entrer dans le terrain. */
const EDGE_SHARE = 0.01;

/** Les parcelles retenues que cette contrainte couvre vraiment. */
export function parcelsUnder(ground: LandGround, constraint: LandConstraint): LandParcel[] {
  if (!ground.identified) return [];
  return ground.parcels.filter((parcel) => {
    if (!constraint.parcelIds.includes(parcel.id)) return false;
    if (!constraint.geometry) return true;
    return (coveredShare([parcel.geometry], [constraint.geometry]) ?? 1) >= EDGE_SHARE;
  });
}

const PART_SHARE = 0.1;
/** Zone agricole ou naturelle : construire y est en principe très limité. */
export const isRestrictedZone = (zone: LandZone) => /^[AN]$/.test(landZoneFamily(zone) ?? "");
/** Zone à urbaniser plus tard : fermée à la construction pour le moment. */
export const isLaterZone = (zone: LandZone) => zone.type === "AUs";

export type LandZoning = {
  /** Les zones qu'on peut rattacher au terrain. */
  zones: LandZone[];
  /** Part du terrain en zone agricole ou naturelle, quand il est à cheval avec une zone constructible. */
  restrictedShare: number | null;
  /** Une zone agricole ou naturelle est repérée, sans que sa part du terrain soit connue. */
  undetermined: boolean;
};

/**
 * Terrain à cheval : une zone voisine peut ressortir parce qu'elle touche la limite. Une zone agricole ou naturelle
 * n'est gardée que si sa part est calculée et dépasse 10 % ; une autre est écartée si sa part est calculée et plus faible.
 */
export function landZoning(ground: LandGround): LandZoning {
  const { zones } = ground.report.planning;
  if (!ground.identified) {
    const labels = ground.parcels.map((parcel) =>
      [...new Set(zones.filter((z) => z.parcelIds.includes(parcel.id)).map((z) => z.label))].sort(),
    );
    const same =
      ground.parcels.length > 1 &&
      labels[0]!.length === 1 &&
      labels.every((own) => own.join() === labels[0]!.join());
    return { zones: same ? zones : [], restrictedShare: null, undetermined: false };
  }
  const restricted = zones.filter(isRestrictedZone);
  const others = zones.filter((zone) => !isRestrictedZone(zone));
  if (!restricted.length || others.every(isLaterZone)) {
    return { zones, restrictedShare: null, undetermined: false };
  }
  const shareOf = (part: LandZone[]) => {
    const covers = part.flatMap((zone) => zone.geometry ?? []);
    return covers.length === part.length
      ? coveredShare(
          ground.parcels.map((parcel) => parcel.geometry),
          covers,
        )
      : null;
  };
  const restrictedShare = shareOf(restricted);
  const keepRestricted = restrictedShare !== null && restrictedShare > PART_SHARE;
  const othersShare = shareOf(others);
  const keepOthers = !keepRestricted || othersShare === null || othersShare > PART_SHARE;
  return {
    zones: [...(keepOthers ? others : []), ...(keepRestricted ? restricted : [])],
    restrictedShare: keepRestricted && keepOthers ? restrictedShare : null,
    undetermined: restrictedShare === null,
  };
}

/** Le bien se construit ou s'agrandit : zone, argiles et secteur protégé le concernent. */
export function isBuildable(family: PropertyFamily): boolean {
  return ["house", "building", "mixed", "land"].includes(family);
}

/** Le lot vendu n'est pas le terrain : ni sa surface, ni une emprise réservée ne le décrivent. */
export function isLotOnly(family: PropertyFamily): boolean {
  return family === "apartment" || family === "parking";
}

const UNAVAILABLE = "source indisponible";

/** Pourquoi une couche du Géoportail (rattachée aux parcelles) n'est pas vérifiée ; `null` : elle l'est. */
function planningGap(ground: LandGround, layer: RegExp): string | null {
  if (!ground.identified) return "parcelle à confirmer";
  const checks = ground.report.planning.checks.filter((check) => layer.test(check.key));
  const read = ({ status }: LandSourceCheck) => status === "available" || status === "empty";
  return checks.length && checks.every(read) ? null : UNAVAILABLE;
}

function riskGap(ground: LandGround, key: string): string | null {
  const check = ground.report.risks.checks.find((candidate) => candidate.key === key);
  if (!check) return UNAVAILABLE;
  if (check.status === "not_checked") {
    return ground.report.planning.coordinates || ground.parcels.length
      ? "source non consultée"
      : "position trop imprécise";
  }
  if (check.status !== "available" && check.status !== "empty") return UNAVAILABLE;
  const read = parcelsRead(ground, check);
  if (!read.length) return "position trop imprécise";
  return ground.identified && read.length < ground.parcels.length
    ? `lu seulement sur la parcelle ${parcelName(read[0]!)}`
    : null;
}

/** La réponse de cette source n'a jamais été interprétée : un constat se lit dans le dossier, il n'est pas repris ici. */
function clearingGap(ground: LandGround): string | null {
  return (
    riskGap(ground, "old") ??
    (ground.report.risks.findings.some((finding) => finding.id.startsWith("old-"))
      ? "réponse à lire dans le dossier complet"
      : null)
  );
}

function zoningGap(ground: LandGround, zoning: LandZoning): string | null {
  if (!ground.identified && zoning.zones.length) return null;
  const gap = planningGap(ground, /^gpu\.zone-urba$/);
  if (gap) return gap;
  if (!zoning.zones.length) return "aucune zone trouvée";
  return zoning.undetermined ? "part en zone agricole ou naturelle non calculée" : null;
}

/** Ce que le résumé devrait lire pour ce type de bien, et ce qui manque à chaque lecture. */
export function landSourceGaps(
  ground: LandGround,
  family: PropertyFamily,
  zoning: LandZoning,
): { subject: string; gap: string | null }[] {
  return [
    ...(family === "apartment" ? [] : [{ subject: "zonage", gap: zoningGap(ground, zoning) }]),
    ...(isLotOnly(family)
      ? []
      : [{ subject: "prescriptions du PLU", gap: planningGap(ground, /^gpu\.prescription-/) }]),
    { subject: "servitudes", gap: planningGap(ground, /^gpu\.assiette-sup-/) },
    { subject: "inondation", gap: riskGap(ground, "tri") },
    ...(isBuildable(family) ? [{ subject: "argiles", gap: riskGap(ground, "rga") }] : []),
    ...(family === "house" || family === "land"
      ? [{ subject: "débroussaillement", gap: clearingGap(ground) }]
      : []),
  ];
}
