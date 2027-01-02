/**
 * Le terrain tel que le résumé peut en parler : les parcelles retenues, ce que chaque carte y a vraiment lu, et ce
 * qu'elle n'a pas pu lire. Une carte de commune ou de rayon ne dit rien du bien ; une carte lue en un point ne vaut
 * que pour la parcelle où tombe ce point.
 */
import { containsPoint, coveredShare } from "@/lib/land-planning/coverage";
import {
  compareListingZone,
  isLotOnly,
  documentDoubt,
  landParcelCertainty,
  landZoneFamily,
  type DocumentDoubt,
  type LandParcelCertainty,
} from "@/lib/land-report-coherence";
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
  level: LandParcelCertainty;
  /** Ce qui contredit la parcelle trouvée par une pièce. */
  doubt: DocumentDoubt | null;
  /** La parcelle du bien est retenue (confirmée ou probable). Sinon, seul le point de l'adresse compte. */
  identified: boolean;
};

/** Le terrain d'un dossier, avec ce que l'annonce dit du bien : le même pour l'écran, le dossier complet et le PDF. */
export function landGround(
  report: LandGround["report"],
  listing: Parameters<typeof landParcelCertainty>[1],
): LandGround {
  const level = landParcelCertainty(report.planning, listing);
  return {
    report,
    parcels: report.planning.parcels,
    level,
    doubt: level === "doubtful" ? documentDoubt(report.planning, listing) : null,
    identified: level === "confirmed" || level === "probable",
  };
}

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

/**
 * Un périmètre compte dès 1 % de la parcelle ou 100 m². En dessous, il touche la limite : deux tracés officiels décalés
 * d'un demi-mètre suffisent à couvrir 50 m² le long d'un grand terrain.
 */
const EDGE_SHARE = 0.01;
const EDGE_M2 = 100;

type Perimeter = Pick<LandZone | LandConstraint, "geometry">;

/** Part de la parcelle que ces périmètres couvrent ensemble ; `null` si un contour manque. */
function shareUnder(parcel: LandParcel, perimeters: Perimeter[]): number | null {
  const covers = perimeters.flatMap(({ geometry }) => geometry ?? []);
  if (covers.length < perimeters.length) return null;
  return covers.length ? coveredShare([parcel.geometry], covers) : 0;
}

/** Plus qu'un contact avec la limite ; sans contour, rien ne permet de l'écarter. */
function isBeyondEdge(parcel: LandParcel, perimeters: Perimeter[]): boolean {
  const share = shareUnder(parcel, perimeters) ?? 1;
  return share >= EDGE_SHARE || share * (parcel.surfaceM2 ?? 0) >= EDGE_M2;
}

/** Les parcelles retenues que ces contraintes d'un même type couvrent vraiment, leurs contours réunis. */
export function parcelsUnder(ground: LandGround, constraints: LandConstraint[]): LandParcel[] {
  if (!ground.identified) return [];
  return ground.parcels.filter((parcel) => {
    const own = constraints.filter(({ parcelIds }) => parcelIds.includes(parcel.id));
    return own.length > 0 && isBeyondEdge(parcel, own);
  });
}

/**
 * Ce que ces contraintes prennent du terrain. `all` : tout, à l'imprécision des tracés près. `sliver` : moins de 5 % et
 * de 100 m² sur chaque parcelle touchée, soit un élargissement de voie, soit un tracé décalé. `part` : le reste, ou un
 * contour manquant.
 */
export function groundExtent(
  { parcels }: LandGround,
  constraints: LandConstraint[],
): "all" | "part" | "sliver" {
  const shares = parcels.map((parcel) => ({
    share: shareUnder(parcel, constraints) ?? 0.5,
    surfaceM2: parcel.surfaceM2 ?? Infinity,
  }));
  if (shares.every(({ share }) => share > 0.95)) return "all";
  return shares.every(
    ({ share, surfaceM2 }) => !share || (share < 0.05 && share * surfaceM2 < EDGE_M2),
  )
    ? "sliver"
    : "part";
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

/** Les morceaux d'une même zone se jugent ensemble. */
function byLabel(zones: LandZone[]): LandZone[][] {
  const parts = new Map<string, LandZone[]>();
  for (const zone of zones) {
    const key = JSON.stringify([zone.type, zone.label]);
    parts.set(key, [...(parts.get(key) ?? []), zone]);
  }
  return [...parts.values()];
}

/**
 * Toutes les zones trouvées, sauf celles qui touchent seulement la limite : ce que le dossier complet et le PDF
 * énumèrent.
 */
export function zonesOnGround({ report, parcels }: LandGround): LandZone[] {
  return byLabel(report.planning.zones)
    .filter((part) => parcels.some((parcel) => isBeyondEdge(parcel, part)))
    .flat();
}

/** La zone citée par l'annonce, face au zonage officiel : les mêmes mots dans le dossier complet et le PDF. */
export const LISTING_ZONE_TEXT = {
  same: "concorde avec le zonage officiel.",
  minor:
    "repérée, mais sur une petite partie du terrain ou sans contour connu : à vérifier en mairie.",
  different:
    "diffère du zonage officiel : à vérifier auprès de la mairie (certificat d’urbanisme).",
  unverified: "non comparée, faute de zonage officiel établi pour le bien.",
} as const;

/** Une parcelle qui n'est peut-être pas celle du bien ne confirme ni ne contredit la zone de l'annonce. */
export function checkListingZone(
  ground: LandGround,
  listingZone: string | null,
): { zone: string; outcome: keyof typeof LISTING_ZONE_TEXT } | null {
  if (!listingZone) return null;
  const isIn = (zones: LandZone[]) => compareListingZone(listingZone, zones)?.matches ?? null;
  const found = ground.identified ? isIn(zonesOnGround(ground)) : null;
  if (found === null) return { zone: listingZone, outcome: "unverified" };
  if (!found) return { zone: listingZone, outcome: "different" };
  return { zone: listingZone, outcome: isIn(landZoning(ground).zones) ? "same" : "minor" };
}

/**
 * Les zones que le résumé rattache au terrain : celles qui prennent plus de 10 % d'une parcelle vendue, les zones
 * agricoles et naturelles étant jugées ensemble. Sans contour, une zone n'est gardée que si les autres laissent autant
 * de place ; agricole ou naturelle, à côté d'une zone constructible, elle n'est pas affichée. Sur un terrain tout en
 * zone agricole ou naturelle, une seconde zone de 3 % ou moins n'est pas retenue : un tracé décalé suffit.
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
  const isDrawn = (zone: LandZone) => Boolean(zone.geometry);
  const present = zonesOnGround(ground);
  const drawn = present.filter(isDrawn);
  const counts = (part: LandZone[]) =>
    ground.parcels.some((parcel) => (shareUnder(parcel, part) ?? 1) > PART_SHARE);
  const hasRoomLeft = ground.parcels.some(
    (parcel) => 1 - (shareUnder(parcel, drawn) ?? 0) > PART_SHARE,
  );
  const restricted = drawn.filter(isRestrictedZone);
  const kept = [
    ...byLabel(drawn.filter((zone) => !isRestrictedZone(zone)))
      .filter(counts)
      .flat(),
    ...(restricted.length && counts(restricted) ? restricted : []),
    ...(hasRoomLeft ? present.filter((zone) => !isDrawn(zone)) : []),
  ];
  const mixed = kept.some((zone) => !isRestrictedZone(zone));
  const isSlight = (part: LandZone[]) =>
    ground.parcels.every((parcel) => Math.round((shareUnder(parcel, part) ?? 1) * 100) <= 3);
  const shown = mixed
    ? kept.filter((zone) => isDrawn(zone) || !isRestrictedZone(zone))
    : byLabel(kept)
        .filter((part) => !isSlight(part))
        .flat();
  const shownRestricted = shown.filter(isRestrictedZone);
  return {
    zones: shown,
    restrictedShare:
      mixed && shownRestricted.length
        ? coveredShare(
            ground.parcels.map(({ geometry }) => geometry),
            shownRestricted.flatMap(({ geometry }) => geometry ?? []),
          )
        : null,
    undetermined: mixed && shown.length < kept.length,
  };
}

/** Le bien se construit ou s'agrandit : zone, argiles et secteur protégé le concernent. */
export function isBuildable(family: PropertyFamily): boolean {
  return ["house", "building", "mixed", "land"].includes(family);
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
