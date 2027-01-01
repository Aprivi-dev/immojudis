/**
 * Résumé « La parcelle » d'une vente : niveau de certitude, urbanisme, trois points au plus, et ce qui n'a pas pu être
 * vérifié. MODULE PUR, appelé par le serveur seulement : les textes sont rédigés ici, le navigateur les affiche tels quels
 * (`import type` côté écran).
 */
import type { LandParcelCertainty } from "@/lib/land-report-coherence";
import type { LandParcel, LandReport } from "@/lib/land-report-types";
import type { PropertyFamily } from "@/lib/property-type-family";

/** À augmenter quand une règle ou une phrase change : les résumés gardés sont alors refaits, sans appel extérieur. */
export const LAND_SUMMARY_VERSION = "land-summary-1";

/** Ce que l'annonce apporte au résumé, en plus du dossier du terrain. */
export type LandSummaryContext = {
  propertyFamily: PropertyFamily;
  /** Surface de terrain annoncée, en m². */
  landSurfaceM2: number | null;
  /** Zone du PLU citée par l'annonce (`listingPluZone`). */
  listingZone: string | null;
  /** Qui organise la vente : choisit « l'avocat poursuivant », « le notaire »… */
  venue: "court" | "notary" | "state" | "other";
  /** Types des risques déjà relevés dans les pièces (`sale.risks`), pour ne pas répéter un sujet. */
  knownRiskTypes: string[];
  /** Vente passée ou annulée : identité et preuve seulement. */
  closed: boolean;
};

export type LandSummaryPoint = { key: string; title: string; check: string };

export type LandSummary = {
  version: string;
  level: LandParcelCertainty;
  /** « Parcelle AB 12 · 640 m² au cadastre ». */
  identity: string;
  /** D'où vient la parcelle ; l'adresse de la pièce quand une pièce la cite. */
  proof: { text: string; documentUrl: string | null };
  /** Phrases propres au type de bien ou au nombre de parcelles. */
  notes: string[];
  /** Ligne « Urbanisme », ou `null` si elle n'a pas de sens pour ce bien. */
  planning: string | null;
  /** Titre de la liste des points, ou `null` s'il n'y en a pas. */
  pointsHeading: string | null;
  /** Trois au plus. */
  points: LandSummaryPoint[];
  /** Constats en plus, à lire dans le dossier complet. */
  morePoints: number;
  /** Ce qui remplace la liste quand elle est vide : « Rien de particulier… » ou « Vérification incomplète ». */
  nothingFound: { title: string; text: string } | null;
  /** « Non vérifié : inondation, argiles (source indisponible)… » */
  unverified: string | null;
  /** Contours à dessiner ; vide si aucune parcelle n'est retenue. */
  parcels: Pick<LandParcel, "id" | "section" | "number" | "geometry">[];
  /** Date de lecture des cartes officielles (ISO). */
  readAt: string;
};

/** Réponse de `GET /api/v1/sales/[id]/land-summary`. */
export type LandSummaryResponse =
  | { status: "ready"; summary: LandSummary }
  /** Rien de prêt : `GET …/land-report` calcule le dossier et rend `{ report, summary }`. */
  | { status: "pending" }
  /** Vente passée ou annulée, sans dossier gardé : aucune recherche n'est lancée. */
  | { status: "absent" };

export function buildLandSummary(report: LandReport, context: LandSummaryContext): LandSummary {
  return {
    version: LAND_SUMMARY_VERSION,
    level: "unknown",
    identity: "Parcelle non identifiée",
    proof: { text: "", documentUrl: null },
    notes: context.closed ? [] : [],
    planning: null,
    pointsHeading: null,
    points: [],
    morePoints: 0,
    nothingFound: null,
    unverified: null,
    parcels: [],
    readAt: report.generatedAt,
  };
}
