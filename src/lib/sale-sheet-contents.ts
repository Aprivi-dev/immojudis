/*
 * « Ce que contient cette fiche » : ce qu'une vente a vraiment, dit avant de l'ouvrir. Jamais une valeur
 * (surface, occupation, montant) : seulement publié, absent ou à confirmer. À part de `sale-unlocks.ts`,
 * que chargent l'accueil, le catalogue et la plupart des pages : seule la fiche charge ce module.
 */
import {
  SMALL_SURFACE_REASON,
  UNLOCK_GAP_CONFLICT,
  UNLOCK_GAP_REVIEW,
  UNLOCK_GAP_SURFACE,
  type CeilingGap,
} from "@/lib/bid-ceiling-gaps";
import {
  MARKET_ACTIONABLE_MIN_COMPARABLES,
  MARKET_ACTIONABLE_MIN_EFFECTIVE_SAMPLE,
} from "@/lib/market-comparable-minimums";
import {
  isAggregateFallbackEstimate,
  isReliableMarketEstimate,
} from "@/lib/market-estimate-display";
import type {
  MarketContext,
  MarketEstimate,
  MarketEstimateErrorCode,
} from "@/lib/market-server/types";
import { occupancyClass } from "@/lib/occupancy-status";
import { PARTIAL_RIGHTS_MENTION } from "@/lib/partial-rights";
import type { SaleCeilingInputs } from "@/lib/sale-ceiling";
import { collectSaleDocuments } from "@/lib/sale-documents";
import { propertyImages } from "@/lib/sale-media";
import { builtSurfaceGap, getDisplaySurface } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";

/** Un calcul existe, sans valeur fiable du bien : ce qui l'en empêche. */
const INDICATIVE_OBSTACLES = {
  approximate_location: "adresse approximative",
  incomplete_collection: "données de ventes incomplètes",
  dispersion: "prix des ventes voisines trop différents",
  parking: "calcul à la place",
} as const;

/** Pourquoi le prix de marché ne peut pas être estimé à ce jour, en minuscules, sans point final. */
const ESTIMATE_OBSTACLES = {
  ...INDICATIVE_OBSTACLES,
  surface: UNLOCK_GAP_SURFACE,
  small_surface: SMALL_SURFACE_REASON,
  conflict: UNLOCK_GAP_CONFLICT,
  review: UNLOCK_GAP_REVIEW,
  partial_rights: PARTIAL_RIGHTS_MENTION,
  property_type: "type de bien non pris en charge",
  location: "adresse à préciser",
  comparables: "pas assez de ventes comparables",
  unavailable: "calcul indisponible",
} as const;
type EstimateObstacle = keyof typeof ESTIMATE_OBSTACLES;

/** `checking` : la réponse du serveur arrive. `entered` : à calculer sur la surface saisie par le compte. */
export type SheetEstimate = "possible" | "pending" | "checking" | "entered" | EstimateObstacle;
/** Lecture des pièces : faite, faite en partie, impossible (documents illisibles), ou pas encore faite. */
export type SheetReading = "completed" | "partial" | "unreadable" | "pending";

/** L'état des cinq lignes, en codes et en nombres : ni montant, ni valeur, ni point relevé, ni adresse. */
export type SaleSheetContents = {
  surface: "published" | "provisional" | "land_only" | "missing" | "review";
  occupancy: "published" | "missing" | "review";
  pieceCount: number;
  /** `null` : inconnu (lecture en échec ou en cours). */
  reading: SheetReading | null;
  /** `null` : inconnu. */
  estimate: SheetEstimate | null;
  /** Ce que la fiche ouverte montre du marché : des ventes de référence, ou une médiane seule. */
  references: "sales" | "median" | null;
  photoCount: number;
};

const CODE_OBSTACLES: Partial<Record<MarketEstimateErrorCode, EstimateObstacle>> = {
  MISSING_SURFACE: "surface",
  PARTIAL_RIGHTS: "partial_rights",
  UNSUPPORTED_SEGMENT: "property_type",
  MISSING_LOCATION: "location",
  NO_COMPARABLES: "comparables",
};

type SheetMarket = {
  estimate: Partial<MarketEstimate> | null;
  status?: MarketContext["status"];
  code?: MarketContext["code"];
};

/** L'estimation enregistrée, réduite à : possible, en cours, ou ce qui l'empêche. */
export function sheetEstimate({ estimate, status, code }: SheetMarket): SheetEstimate {
  if (estimate) return estimateObstacleOf(estimate) ?? "possible";
  const obstacle = code ? CODE_OBSTACLES[code] : undefined;
  if (obstacle) return obstacle;
  return status === "failed" || status === "insufficient_data" ? "unavailable" : "pending";
}

function estimateObstacleOf(estimate: Partial<MarketEstimate>): EstimateObstacle | null {
  if (isReliableMarketEstimate(estimate)) return null;
  if (estimate.segment === "parking") return "parking";
  if (estimate.subjectSurfaceEstimated) return "surface";
  if (
    isAggregateFallbackEstimate(estimate) ||
    estimate.comparableMode === "same_type_expanded" ||
    (estimate.sampleSize ?? 0) < MARKET_ACTIONABLE_MIN_COMPARABLES ||
    (estimate.effectiveSampleSize ?? 0) < MARKET_ACTIONABLE_MIN_EFFECTIVE_SAMPLE
  ) {
    return "comparables";
  }
  if (estimate.locationApproximate) return "approximate_location";
  return estimate.collectionComplete === false ? "incomplete_collection" : "dispersion";
}

/** Ce que `MarketEvidence` montrera de cette estimation, fiable ou non. */
function sheetReferences(
  estimate: Partial<MarketEstimate> | null,
): SaleSheetContents["references"] {
  if (!estimate) return null;
  if (estimate.recentTransactions?.length || estimate.addressHistory?.length) return "sales";
  return estimate.medianPricePerM2 || estimate.medianUnitPriceEur ? "median" : null;
}

/** L'état d'une lecture enregistrée (`auction_document_readings`) ; absente : pas encore faite. */
export function sheetReading(
  reading: { status: string; partial: boolean } | null | undefined,
): SheetReading {
  if (reading?.status === "completed") return reading.partial ? "partial" : "completed";
  return reading?.status === "failed" || reading?.status === "no_text" ? "unreadable" : "pending";
}

/**
 * Les pièces que la fiche ouverte liste ; vente fermée (`locked`), dont la vue ne les sert pas : leur
 * nombre publié.
 */
export function salePieceCount(sale: AuctionSale, { locked }: { locked: boolean }): number {
  return collectSaleDocuments(sale).length || (locked ? (sale.document_count ?? 0) : 0);
}

export function saleSheetContents({
  sale,
  inputs: { displaySale, valuationConflict, blocked },
  pieceCount,
  market,
  reading,
  surfaceEntered = false,
  checking = false,
}: {
  /** La vente avant la relecture IA : un champ qu'elle bloque est publié, pas absent. */
  sale: AuctionSale;
  /** Les gardes de la fiche ouverte : conflit de l'annonce, champs bloqués par la relecture IA. */
  inputs: Pick<SaleCeilingInputs, "displaySale" | "valuationConflict" | "blocked">;
  pieceCount: number;
  /** L'estimation enregistrée ; absente : pas lue. */
  market: SheetMarket | null | undefined;
  reading: SheetReading | null;
  /** `market` porte sur la surface que le compte a saisie, pas sur celle de l'annonce. */
  surfaceEntered?: boolean;
  /** L'estimation est en train d'être lue. */
  checking?: boolean;
}): SaleSheetContents {
  const surface = getDisplaySurface(displaySale);
  const surfaceGap = surfaceEntered ? null : builtSurfaceGap(displaySale);
  const held = valuationConflict ? "conflict" : blocked.critical ? "review" : null;
  const stored = market ? sheetEstimate(market) : checking ? "checking" : null;
  // Un motif que la surface ne lèverait pas passe avant elle ; un stationnement s'estime à la place.
  const withoutSurface =
    stored === "partial_rights" || stored === "property_type" || stored === "parking";
  const surfaceObstacle =
    surfaceGap === "missing" ? "surface" : surfaceGap === "too_small" ? "small_surface" : null;
  return {
    surface: blocked.surface
      ? "review"
      : surface.estimated
        ? "provisional"
        : surface.value == null
          ? "missing"
          : surface.kind === "land" && surfaceGap === "missing"
            ? "land_only"
            : "published",
    occupancy: occupancyClass(displaySale.occupancy_status)
      ? "published"
      : occupancyClass(sale.occupancy_status)
        ? "review"
        : "missing",
    pieceCount,
    reading,
    // Une surface provisoire ne donne jamais d'estimation exploitable : elle compte comme absente.
    estimate: held ?? (withoutSurface ? stored : (surfaceObstacle ?? stored)),
    references: held ? null : sheetReferences(market?.estimate ?? null),
    photoCount: propertyImages(displaySale.media).length,
  };
}

/** Vente fermée dont le compte a déjà saisi la surface : l'estimation se fera sur elle. */
export function sheetWithEnteredSurface(contents: SaleSheetContents): SaleSheetContents {
  return contents.estimate === "surface" || contents.estimate === "small_surface"
    ? { ...contents, estimate: "entered" }
    : contents;
}

function estimateObstacle({ estimate }: SaleSheetContents): EstimateObstacle | null {
  return estimate && estimate in ESTIMATE_OBSTACLES ? (estimate as EstimateObstacle) : null;
}

/** Ce que `unlockedItemsText` peut promettre de cette vente : dans le doute, rien n'est retiré. */
export function sheetOpenedItems(contents: SaleSheetContents | null) {
  if (!contents) return { pieces: true, reading: true, estimate: true, references: null };
  const pieces = contents.pieceCount > 0;
  return {
    pieces,
    reading: pieces && contents.reading !== "unreadable" && contents.reading !== "pending",
    estimate: estimateObstacle(contents) === null,
    references: contents.references,
  };
}

/** Le plafond repose sur l'estimation : ce qui la rend impossible le laisse à compléter. */
export function sheetCeilingGap(contents: SaleSheetContents): CeilingGap | null {
  const obstacle = estimateObstacle(contents);
  if (!obstacle) return null;
  if (obstacle === "surface") return { kind: "incomplete", reason: "surface manquante" };
  return {
    kind: obstacle === "partial_rights" ? "refused" : "incomplete",
    reason: ESTIMATE_OBSTACLES[obstacle],
  };
}

const SURFACE_TEXTS: Record<SaleSheetContents["surface"], string> = {
  published: "publiée",
  provisional: "provisoire, à confirmer",
  land_only: "terrain publié, surface du bâti non précisée",
  missing: "non précisée",
  review: "en cours de vérification",
};

const OCCUPANCY_TEXTS: Record<SaleSheetContents["occupancy"], string> = {
  published: "publiée",
  missing: "non précisée",
  review: "en cours de vérification",
};

function piecesText({ pieceCount, reading }: SaleSheetContents): string {
  if (pieceCount === 0) return "aucune pièce publiée à ce jour";
  const plural = pieceCount > 1 ? "s" : "";
  const read = {
    completed: `, lue${plural}`,
    partial: `, lue${plural} en partie`,
    pending: `, pas encore lue${plural}`,
    unreadable: `, illisible${plural} automatiquement`,
  };
  return `${pieceCount} pièce${plural}${reading ? read[reading] : ""}`;
}

const ESTIMATE_STATES = {
  possible: "possible",
  pending: "pas encore calculée",
  checking: "vérification en cours",
  entered: "à calculer sur votre surface",
} as const;
const UNKNOWN_ESTIMATE = "non vérifiée pour le moment";

function estimateText(contents: SaleSheetContents): string {
  const obstacle = estimateObstacle(contents);
  if (obstacle === "comparables") return ESTIMATE_OBSTACLES.comparables;
  if (obstacle === "unavailable") return "indisponible à ce jour";
  if (obstacle && obstacle in INDICATIVE_OBSTACLES) {
    return `indicative, sans valeur fiable : ${ESTIMATE_OBSTACLES[obstacle]}`;
  }
  if (obstacle) return `impossible : ${ESTIMATE_OBSTACLES[obstacle]}`;
  return ESTIMATE_STATES[contents.estimate as keyof typeof ESTIMATE_STATES] ?? UNKNOWN_ESTIMATE;
}

/** Les cinq lignes de « Ce que contient cette fiche ». */
export function sheetLines(contents: SaleSheetContents): Array<{ label: string; value: string }> {
  const { photoCount } = contents;
  const plural = photoCount > 1 ? "s" : "";
  return [
    { label: "Surface", value: SURFACE_TEXTS[contents.surface] },
    { label: "Occupation", value: OCCUPANCY_TEXTS[contents.occupancy] },
    { label: "Pièces du dossier", value: piecesText(contents) },
    { label: "Estimation du prix de marché", value: estimateText(contents) },
    {
      label: "Photos",
      value: photoCount ? `${photoCount} photo${plural} publiée${plural}` : "aucune photo publiée",
    },
  ];
}

/** Ni pièce ni estimation possible : l'avertissement énumère alors tout ce qui s'ouvre. */
export function isSparseSheet(contents: SaleSheetContents | null): boolean {
  return contents?.pieceCount === 0 && estimateObstacle(contents) !== null;
}

/**
 * L'avertissement avant l'ouverture ; `null` quand la vente a des pièces et une estimation possible.
 * `items` : ce que le déblocage ouvre vraiment (`unlockedItemsText`).
 */
export function sheetWarning(contents: SaleSheetContents, items: string): string | null {
  const obstacle = estimateObstacle(contents);
  const indicative = obstacle !== null && obstacle in INDICATIVE_OBSTACLES;
  if (isSparseSheet(contents)) {
    return `À ce jour, cette fiche ne contient ni pièce ni estimation${indicative ? " fiable" : ""}. Nous ne pouvons pas dire si elles seront ajoutées. Le déblocage ouvre seulement : ${items}.`;
  }
  if (contents.pieceCount === 0) {
    return "Aucune pièce publiée à ce jour : le déblocage n’ouvre aucun document à lire.";
  }
  return obstacle
    ? `Pas d’estimation ${indicative ? "fiable" : "possible"} à ce jour pour cette vente : ${ESTIMATE_OBSTACLES[obstacle]}.`
    : null;
}
