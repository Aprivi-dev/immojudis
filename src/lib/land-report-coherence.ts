/**
 * Cross-checks the official land report against what the listing itself says:
 * the PLU zone quoted by the seller's lawyer and the land surface announced.
 * Neither proves anything on its own; a disagreement is a point to verify.
 */
import { parcelInCommune } from "./land-planning/helpers";
import type {
  LandParcel,
  LandPlanningResult,
  LandSourceCheck,
  LandZone,
} from "./land-report-types";
import type { PropertyFamily } from "@/lib/property-type-family";

// A short code: one to three capitals, then (if anything follows) a lowercase letter, a digit or « * »
// to open the sub-sector, as in « UP1*1L40 ». The lookahead keeps a long capitalised word such as
// « NATURELLE » from being cut into « NAT ».
const ZONE_CODE = String.raw`([A-Z]{1,3}(?:[a-z0-9*][A-Za-z0-9*]{0,11})?)(?![A-Za-z0-9*])`;
// Words that look like a code once capitalised (« Nord », « Sud ») but are not a PLU zone.
const NOT_A_ZONE = /^(?:nord|sud|est|ouest|naturelle?s?|agricoles?|urbaine?s?|forest\w*)$/i;
const KEYWORD = String.raw`(?:[Zz]one|ZONE|[Zz]onage|[Ss]ecteur)`;
const PLU = String.raw`P\.?\s?L\.?\s?U(?:i\b|\.|\b)`;
const LISTING_ZONE_PATTERNS = [
  // « Zone UP1*1L40 du PLU », « classé en zone UB au PLUi »
  new RegExp(String.raw`\b${KEYWORD}\s*:?\s*${ZONE_CODE}[^.;\n]{0,30}?\b${PLU}`, "u"),
  // « PLU : zone UB », « au PLU en zone Nh »
  new RegExp(String.raw`\b${PLU}[^.;\n]{0,20}?\b${KEYWORD}\s*:?\s*${ZONE_CODE}`, "u"),
];

/** The PLU zone quoted in the listing text, as written (« UP1*1L40 »). */
export function listingPluZone(...texts: Array<string | null | undefined>): string | null {
  for (const value of texts) {
    if (!value) continue;
    for (const pattern of LISTING_ZONE_PATTERNS) {
      const code = pattern.exec(value)?.[1];
      // « zone du PLU » or « zone PLU » is not a zone code.
      if (code && !/^PLU/i.test(code) && !NOT_A_ZONE.test(code)) return code;
    }
  }
  return null;
}

export type ListingZoneCheck = {
  zone: string;
  /** null when the report found no official zone to compare with. */
  matches: boolean | null;
};

/**
 * `longer` refines `shorter` when it is the same code followed by a sub-sector mark (a digit, a
 * lowercase letter or « * »): « UP1*1L40 » refines « UP1 », « UCa2 » refines « UC ». A capital after
 * the code is another family (« AU » is not « A », « UA » is not « U »), and a digit after a digit
 * is another zone (« UP10 » is not « UP1 »).
 */
function refinesZone(longer: string, shorter: string): boolean {
  if (longer.length <= shorter.length) return false;
  if (longer.slice(0, shorter.length).toUpperCase() !== shorter.toUpperCase()) return false;
  const mark = longer[shorter.length];
  if (!/[0-9a-z*]/.test(mark)) return false;
  return !(/[0-9]/.test(mark) && /[0-9]$/.test(shorter));
}

function sameZone(quoted: string, label: string): boolean {
  return (
    quoted.toUpperCase() === label.toUpperCase() ||
    refinesZone(quoted, label) ||
    refinesZone(label, quoted)
  );
}

/**
 * A listing code « UP1*1L40 » agrees with the official zone « UP1 » it refines. Never across
 * families: « A » and « AU », « N » and « NA », « U » and « UA » are different zones.
 */
export function compareListingZone(
  listingZone: string | null,
  zones: Pick<LandZone, "label">[],
): ListingZoneCheck | null {
  if (!listingZone) return null;
  const labels = zones.map((zone) => zone.label.replace(/\s+/g, "")).filter(Boolean);
  if (!labels.length) return { zone: listingZone, matches: null };
  const quoted = listingZone.replace(/\s+/g, "");
  return { zone: listingZone, matches: labels.some((label) => sameZone(quoted, label)) };
}

/** Surface du lot au cadastre ; `null` si celle d'une parcelle manque. */
export function totalSurface(parcels: Pick<LandParcel, "surfaceM2">[]): number | null {
  return parcels.reduce<number | null>(
    (total, { surfaceM2 }) => (total === null || surfaceM2 === null ? null : total + surfaceM2),
    0,
  );
}

/** Le lot vendu n'est pas le terrain : ni sa surface, ni une emprise réservée ne le décrivent. */
export function isLotOnly(family: PropertyFamily): boolean {
  return family === "apartment" || family === "parking";
}

/**
 * The parcels found against the land surface announced. A gap of more than a
 * quarter (and 50 m²) means the report does not describe the whole lot, or not
 * the right parcel.
 */
export function parcelSurfaceGap(
  parcels: Pick<LandParcel, "surfaceM2">[],
  landSurfaceM2: number | null | undefined,
): string | null {
  if (!landSurfaceM2 || !Number.isFinite(landSurfaceM2) || landSurfaceM2 <= 0) return null;
  const total = parcels.length ? totalSurface(parcels) : null;
  if (total === null) return null;
  if (Math.abs(total - landSurfaceM2) <= Math.max(50, landSurfaceM2 * 0.25)) return null;
  const format = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });
  const found = `${format.format(total)} m²`;
  const announced = `${format.format(landSurfaceM2)} m²`;
  return total < landSurfaceM2
    ? `Le cadastre retrouvé couvre ${found} alors que l’annonce indique ${announced} de terrain : d’autres parcelles font sans doute partie de la vente.`
    : `La parcelle retrouvée (${found}) est plus grande que le terrain annoncé (${announced}) : elle peut englober d’autres lots ou ne pas être la bonne.`;
}

/** Ce que l'annonce dit du terrain. */
type ListedLand = { propertyFamily: PropertyFamily; landSurfaceM2: number | null };
type WrittenReferences = Pick<LandPlanningResult["references"], "notFound" | "documentAreaM2">;

/**
 * Ce que l'on sait de la parcelle du bien :
 * - `confirmed` : référence écrite ou enregistrée, retrouvée dans la commune du bien (une ou plusieurs) ;
 * - `probable` : une seule parcelle à l'adresse, sans surface qui la contredise ;
 * - `doubtful` : une seule parcelle à l'adresse, mais sa surface contredit celle de l'annonce ; ou une référence lue dans
 *   une pièce et retrouvée, que l'annonce ou une surface contredit (`documentDoubt`) ;
 * - `several` : plusieurs parcelles à l'adresse, aucune ne se distingue ;
 * - `unknown` : aucune parcelle, une parcelle d'une autre commune, ou une référence citée et introuvable.
 */
export type LandParcelCertainty = "confirmed" | "probable" | "doubtful" | "several" | "unknown";

/** La seule définition de la certitude : le résumé, le dossier complet et le PDF la lisent ici. */
export function landParcelCertainty(
  {
    parcels,
    codeInsee,
    references,
  }: {
    parcels: Pick<LandParcel, "id" | "codeInsee" | "match" | "surfaceM2">[];
    codeInsee: string | null;
    references: Pick<LandPlanningResult["references"], "cited"> & WrittenReferences;
  },
  listing: ListedLand,
): LandParcelCertainty {
  if (!parcels.length) return "unknown";
  if (codeInsee && parcels.some((parcel) => !parcelInCommune(parcel, codeInsee))) return "unknown";
  // Une référence citée mais introuvable : la parcelle sous l'adresse n'est pas celle que la vente désigne.
  if (references.cited > 0 && parcels.every((parcel) => parcel.match === "address_point"))
    return "unknown";
  if (parcels.every((parcel) => parcel.match !== "address_point")) {
    return documentDoubt({ parcels, references }, listing) ? "doubtful" : "confirmed";
  }
  if (parcels.length > 1) return "several";
  return isListedAreaContradicted(parcels, listing) ? "doubtful" : "probable";
}

function isListedAreaContradicted(
  parcels: Pick<LandParcel, "surfaceM2">[],
  { propertyFamily, landSurfaceM2 }: ListedLand,
): boolean {
  return !isLotOnly(propertyFamily) && parcelSurfaceGap(parcels, landSurfaceM2) !== null;
}

/** Pour ces types, l'annonce donne souvent la surface du bien comme terrain : une parcelle plus grande n'y contredit rien. */
function isPropertyAreaLikely(family: PropertyFamily): boolean {
  return family === "commercial" || family === "other" || family === "unknown";
}

/** Un acte recopie la contenance du cadastre : au-delà de 2 %, une référence ou un chiffre a été mal lu. */
const WRITTEN_AREA_TOLERANCE = 0.02;

/**
 * Ce qui contredit une parcelle trouvée par une pièce : `parcel`, l'annonce ou la vente enregistrée en désigne une autre ;
 * `written_area`, la contenance de la pièce n'est pas celle du cadastre ; `listed_area`, sans contenance dans la pièce, c'est
 * le terrain annoncé qui ne correspond pas.
 */
export type DocumentDoubt = "parcel" | "written_area" | "listed_area";

export function documentDoubt(
  {
    parcels,
    references: { notFound = [], documentAreaM2 },
  }: { parcels: Pick<LandParcel, "match" | "surfaceM2">[]; references: WrittenReferences },
  listing: ListedLand,
): DocumentDoubt | null {
  const isCited = parcels.map(({ match }) => match === "document_reference");
  if (!isCited.includes(true)) return null;
  if (isCited.includes(false) || notFound.some(({ source }) => source !== "document")) {
    return "parcel";
  }
  const total = totalSurface(parcels);
  if (notFound.length || total === null) return null;
  if (documentAreaM2) return isWrittenArea(documentAreaM2, total) ? null : "written_area";
  if (isPropertyAreaLikely(listing.propertyFamily) && total > (listing.landSurfaceM2 ?? 0)) {
    return null;
  }
  return isListedAreaContradicted(parcels, listing) ? "listed_area" : null;
}

export function isWrittenArea(writtenM2: number, cadastreM2: number): boolean {
  return Math.abs(cadastreM2 - writtenM2) <= writtenM2 * WRITTEN_AREA_TOLERANCE;
}

/** One line saying how far the parcel, hence the zone and the rules, belong to the property. */
export function parcelCertaintyText({
  level,
  parcels,
  doubt,
}: {
  level: LandParcelCertainty;
  parcels: Pick<LandParcel, "match">[];
  doubt: DocumentDoubt | null;
}): string {
  switch (level) {
    case "confirmed":
      return parcels.some((parcel) => parcel.match === "listing_reference")
        ? "Parcelle identifiée par la référence cadastrale de l’annonce."
        : "Parcelle identifiée par une référence cadastrale du dossier.";
    case "probable":
      return "Parcelle probable d’après l’adresse : à confirmer dans le cahier des conditions de vente.";
    case "doubtful":
      if (doubt)
        return "Parcelle citée dans une pièce de la vente, mais l’annonce ou la surface au cadastre ne concorde pas : à confirmer dans le cahier des conditions de vente.";
      return "Parcelle trouvée d’après l’adresse, mais sa surface ne correspond pas à celle de l’annonce : à confirmer dans le cahier des conditions de vente.";
    case "several":
      return "Plusieurs parcelles possibles autour de l’adresse : à confirmer dans le cahier des conditions de vente.";
    case "unknown":
      return "Parcelle non identifiée : le zonage et les règles ne peuvent pas être rattachés au bien.";
  }
}

/** Ce qui remplace la liste des zones quand elle est vide. */
export function noZoneText(planning: Pick<LandPlanningResult, "parcels">): string {
  return planning.parcels.length
    ? "Aucun zonage n’a été identifié pour cette parcelle."
    : "Zonage non recherché : la parcelle n’est pas identifiée.";
}

/** Dit que les risques ne sont que ceux de la commune, et pourquoi ; `null` s'ils sont lus à une position. */
export function communalRisksText(
  planning: Pick<LandPlanningResult, "parcels" | "coordinates" | "codeInsee">,
): string | null {
  if (planning.parcels.length || planning.coordinates) return null;
  const reason = "ni la parcelle ni l’adresse exacte du bien ne sont connues";
  return planning.codeInsee
    ? `Risques recensés pour toute la commune, pas à l’emplacement du bien : ${reason}.`
    : `Risques non recherchés : ${reason}, et sa commune n’est pas confirmée.`;
}

/** Why no article could be read, in words a buyer understands. */
export function rulesUnavailableReason(checks: Pick<LandSourceCheck, "message">[]): string {
  const messages = checks.map((check) => check.message ?? "").join(" ");
  if (/taille supérieure|trop volumineu/i.test(messages)) {
    return "Le règlement est trop volumineux pour être lu automatiquement.";
  }
  if (/pas de texte lisible|illisible/i.test(messages)) {
    return "Le règlement publié est un document numérisé, sans texte lisible.";
  }
  if (/délai dépassé|indisponible|HTTP/i.test(messages)) {
    return "Le règlement n’a pas pu être téléchargé pour le moment.";
  }
  return "Aucun article de la zone n’a pu être extrait automatiquement.";
}

export type LandZoneFamily = "U" | "AU" | "A" | "N";

/** What each family of PLU zone means, in words a buyer understands. */
export const LAND_ZONE_FAMILY_TEXT: Record<
  LandZoneFamily,
  { name: string; adjective: string; hint: string }
> = {
  U: { name: "zone urbaine (U)", adjective: "urbaine", hint: "secteur déjà bâti ou équipé" },
  AU: {
    name: "zone à urbaniser (AU)",
    adjective: "à urbaniser",
    hint: "secteur destiné à être construit, souvent sous conditions d’aménagement",
  },
  A: {
    name: "zone agricole (A)",
    adjective: "agricole",
    hint: "secteur protégé pour l’agriculture, où les constructions sont en principe très limitées",
  },
  N: {
    name: "zone naturelle (N)",
    adjective: "naturelle",
    hint: "secteur protégé pour sa nature ou ses paysages, où les constructions sont en principe très limitées",
  },
};

/** « UCa2 » → U, « AUs » → AU, « 1AUh » → AU, « Nh » → N, « Ap » → A; null when unknown. */
function zoneFamily(value: string | null | undefined): LandZoneFamily | null {
  const code = (value ?? "").trim().replace(/^[0-9]+/, "");
  // Case-sensitive on purpose: the GPU type « unknown » is not a U zone.
  if (/^AU/.test(code)) return "AU";
  if (/^U/.test(code)) return "U";
  if (/^A/.test(code)) return "A";
  if (/^N/.test(code)) return "N";
  return null;
}

export function landZoneFamily(zone: Pick<LandZone, "label" | "type">): LandZoneFamily | null {
  return zoneFamily(zone.type) ?? zoneFamily(zone.label);
}

/** The families (U, AU, A, N) of the official zones found, in this order, without repeats. */
function landZoneFamilies(zones: Pick<LandZone, "label" | "type">[]): LandZoneFamily[] {
  const found = new Set(zones.map(landZoneFamily));
  return (["U", "AU", "A", "N"] as const).filter((family) => found.has(family));
}

/** The headline verdict: the zone family in plain words, or null when no zone was identified. */
export function landZoneVerdict(zones: Pick<LandZone, "label" | "type">[]): string | null {
  const families = landZoneFamilies(zones);
  if (!families.length) return null;
  const [first, ...others] = families.map((family) => LAND_ZONE_FAMILY_TEXT[family]);
  if (!others.length) return `Terrain en ${first.name} : ${first.hint}.`;
  const names = [first, ...others].map((entry) => entry.name);
  return `Terrain à cheval sur plusieurs zones : ${names.slice(0, -1).join(", ")} et ${names.at(-1)}.`;
}

export type LandConstraintsOverview =
  | { status: "found"; count: number }
  | { status: "none" }
  | { status: "unverified"; reason: string };

/** Planning layers that carry servitudes, prescriptions and information perimeters. */
const CONSTRAINT_LAYER_CHECK = /^gpu\.(?:prescription-|info-|assiette-sup-)/;

/**
 * Whether the servitudes were really looked up. An empty list proves nothing when the parcel is
 * unknown or a source was down: it is « not verified », never « none found ».
 */
export function landConstraintsOverview(
  planning: Pick<LandPlanningResult, "parcels" | "constraints" | "checks">,
): LandConstraintsOverview {
  if (planning.constraints.length) return { status: "found", count: planning.constraints.length };
  if (!planning.parcels.length) {
    return {
      status: "unverified",
      reason: "la parcelle n’est pas identifiée, les servitudes ne peuvent pas lui être rattachées",
    };
  }
  const layers = planning.checks.filter((check) => CONSTRAINT_LAYER_CHECK.test(check.key));
  if (!layers.length) {
    return {
      status: "unverified",
      reason: "la source officielle des servitudes n’a pas pu être consultée",
    };
  }
  if (layers.some((check) => check.status !== "available" && check.status !== "empty")) {
    return {
      status: "unverified",
      reason: "une partie des couches de servitudes n’a pas pu être consultée",
    };
  }
  return { status: "none" };
}
