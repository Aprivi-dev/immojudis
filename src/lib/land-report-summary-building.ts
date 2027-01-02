/** Ligne « Bâtiment » du résumé « La parcelle », d'après la BD TOPO et les fichiers fonciers. MODULE PUR. */
import { formatNumericDate } from "@/lib/format/dates";
import { upperFirst } from "@/lib/format/text";
import { currentBuildings, MAX_DESCRIBED_BUILDINGS } from "@/lib/land-planning/buildings";
import type { LandParcelCertainty } from "@/lib/land-report-coherence";
import { listed } from "@/lib/land-report-summary-ground";
import type { LandBuilding, LandReport } from "@/lib/land-report-types";
import type { PropertyFamily } from "@/lib/property-type-family";

/** Textes arrêtés par la relecture juridique du 02/01/2027. */
const BEFORE_1949_NOTE =
  "Logement d’avant 1949 selon le fisc : le dossier de la vente doit en principe comporter un constat sur le plomb et un état sur l’amiante. S’ils manquent, demandez-les.";
const BEFORE_JULY_1997_NOTE =
  "Bâtiment d’avant juillet 1997 selon le fisc : le dossier de la vente doit en principe comporter un état sur l’amiante. S’il manque, demandez-le.";

/** La source de la ligne, avec sa date quand elle n'a pas été lue le même jour que le dossier. */
export function buildingSource({
  buildings,
  generatedAt,
}: Pick<LandReport, "buildings" | "generatedAt">): { label: string; url: string } {
  const readOn = formatNumericDate(buildings?.readAt ?? generatedAt);
  const isSameDay = readOn === formatNumericDate(generatedAt);
  return {
    label: `BD TOPO (IGN), d’après les fichiers fonciers de la DGFiP${isSameDay ? "" : ` (lue le ${readOn})`}`,
    url: "https://www.data.gouv.fr/datasets/bd-topo-r",
  };
}

const YEAR_GAP = 10;
/** Un nombre ne se sépare pas de son unité en fin de ligne. */
const NBSP = "\u00a0";

export type ListedBuilding = {
  propertyFamily: PropertyFamily;
  /** Année de construction écrite par l'annonce. */
  yearBuilt: number | null;
  /** Sujets déjà relevés dans les pièces. */
  knownRiskTypes: string[];
};

/** `null` : terrain sans bâtiment, lecture absente ou rien de sûr à dire. Réservé à une parcelle confirmée ou probable. */
export function buildingLine(
  { buildings, planning }: Pick<LandReport, "buildings" | "planning">,
  listing: ListedBuilding,
  level: LandParcelCertainty,
): { text: string; notes: string[] } | null {
  const { total, items } = currentBuildings(buildings, planning) ?? { total: 0, items: [] };
  const [main] = items;
  if (!main) return null;
  const place = `sur ${planning.parcels.length > 1 ? "les parcelles" : "la parcelle"}`;
  const description = describe(main, listing.propertyFamily);
  if (total > 1 && (total > MAX_DESCRIBED_BUILDINGS || !description)) {
    return { text: `${total}${NBSP}bâtiments ${place}`, notes: [] };
  }
  if (!description) return null;
  const note =
    yearGapNote(main, listing) ??
    (level === "confirmed" && total === 1 ? diagnosticsNote(main, listing) : null);
  return {
    text:
      total > 1
        ? `Bâtiment principal (${total} ${place}) : ${description}`
        : upperFirst(description),
    notes: note ? [note] : [],
  };
}

/** « construit en 1972 selon le fisc · 2 niveaux · murs en aggloméré, toit en tuiles » ; `null` : rien de connu. */
function describe(building: LandBuilding, family: PropertyFamily): string | null {
  const { yearBuilt, yearIsRounded, levels, dwellings, walls, roof } = building;
  const isShared = family === "apartment" || (dwellings ?? 0) > 1;
  const materials = [
    walls.length ? `murs en ${listed(walls)}` : null,
    roof.length ? `toit en ${listed(roof)}` : null,
  ].filter(Boolean);
  const [first, ...others] = [
    yearBuilt ? `construit ${yearIsRounded ? "vers" : "en"}${NBSP}${yearBuilt}` : null,
    levels ? `${levels}${NBSP}niveau${levels > 1 ? "x" : ""}` : null,
    isShared && dwellings ? `${dwellings}${NBSP}logement${dwellings > 1 ? "s" : ""}` : null,
    materials.join(", "),
  ].filter(Boolean);
  if (!first) return null;
  // Tout vient du fisc : dit une fois, au premier fait.
  const origin = `${first} selon le fisc`;
  const named = isShared ? (yearBuilt ? `immeuble ${origin}` : `immeuble : ${origin}`) : origin;
  return [named, ...others].join(" · ");
}

function yearGapNote({ yearBuilt }: LandBuilding, listing: ListedBuilding): string | null {
  return yearBuilt && listing.yearBuilt && Math.abs(listing.yearBuilt - yearBuilt) > YEAR_GAP
    ? `L’annonce indique ${listing.yearBuilt} : faites préciser l’année.`
    : null;
}

function diagnosticsNote(
  { yearBuilt, dwellings, usage }: LandBuilding,
  { propertyFamily, knownRiskTypes }: ListedBuilding,
): string | null {
  if (!yearBuilt || yearBuilt > 1996) return null;
  if (propertyFamily === "land" || propertyFamily === "parking") return null;
  const isDwelling =
    propertyFamily === "house" ||
    propertyFamily === "apartment" ||
    usage === "Résidentiel" ||
    (dwellings ?? 0) > 0;
  if (isDwelling && yearBuilt < 1949) return BEFORE_1949_NOTE;
  // Le plomb n'est pas relevé à part dans les pièces ; l'amiante l'est, et ne se répète pas.
  return knownRiskTypes.includes("asbestos") ? null : BEFORE_JULY_1997_NOTE;
}
