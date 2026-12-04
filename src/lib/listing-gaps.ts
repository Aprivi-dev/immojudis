import type { DocumentReadingPoint } from "@/lib/document-reading";

/**
 * « Ce que l'annonce ne dit pas » : les écarts entre le texte de l'annonce et les pièces du dossier.
 * Un modèle d'IA rapproche l'annonce des points déjà relevés dans les pièces (la « lecture des
 * pièces », dont chaque point cite un passage vérifié et sa page) ; ce module tient les types et le
 * contrôle de sa réponse. Un écart n'est gardé que s'il renvoie à un point existant et, pour une
 * contradiction, que si la phrase de l'annonce citée y figure mot pour mot.
 *
 * Module pur, sans import serveur.
 */

export const LISTING_GAPS_MAX = 6;
/** Change avec la consigne donnée au modèle : une réponse gardée sous une autre version n'est plus servie. */
export const LISTING_GAPS_VERSION = "listing_gaps_v1";
export const LISTING_GAPS_STAGE = `site.${LISTING_GAPS_VERSION}`;

export type ListingGapKind = "contradiction" | "omission";

export type ListingGap = {
  kind: ListingGapKind;
  /** L'écart en une ligne (« Annoncé libre, un bail est cité »). */
  title: string;
  /** Ce que l'écart change pour l'acheteur, en une ou deux phrases. */
  explanation: string;
  /** Phrase de l'annonce contredite, mot pour mot ; `null` pour une omission. */
  listingQuote: string | null;
  /** Le passage de la pièce : celui du point de lecture auquel l'écart renvoie. */
  quote: string;
  page: number;
  document: DocumentReadingPoint["document"];
};

export type ListingGapsResponse =
  | { access: "teaser" }
  | {
      access: "full";
      /**
       * `ready` : la comparaison est faite (la liste peut être vide). `pending` : les pièces ne sont
       * pas encore lues. `unavailable` : pas de pièce lisible, ou lecture par IA hors service.
       */
      status: "ready" | "pending" | "unavailable";
      gaps: ListingGap[];
    };

/** Ce que le modèle rend, avant contrôle. */
export type RawListingGaps = {
  gaps: {
    point: number;
    kind: string;
    title: string;
    explanation: string;
    listing_quote: string;
  }[];
};

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function comparable(text: string): string {
  return text.replace(/[‘’ʼ]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Écarts rendus au compte. `points` : les points de lecture envoyés au modèle, dans le même ordre
 * (le modèle les désigne par leur rang, à partir de 1). `listingText` : le texte de l'annonce envoyé.
 * Sont écartés : un rang inconnu, un point déjà utilisé, un titre vide, une contradiction dont la
 * phrase d'annonce n'est pas retrouvée (elle n'est pas rétrogradée en omission : le modèle a dit
 * autre chose que ce qu'on peut montrer).
 */
export function groundListingGaps(
  raw: RawListingGaps,
  points: readonly DocumentReadingPoint[],
  listingText: string,
): ListingGap[] {
  const listing = comparable(listingText);
  const used = new Set<number>();
  const gaps: ListingGap[] = [];
  for (const item of Array.isArray(raw?.gaps) ? raw.gaps : []) {
    if (gaps.length >= LISTING_GAPS_MAX) break;
    const rank = Number(item?.point);
    const point = Number.isInteger(rank) ? points[rank - 1] : undefined;
    const title = clean(item?.title, 120);
    const explanation = clean(item?.explanation, 400);
    if (!point || used.has(rank) || !title || !explanation) continue;
    const kind: ListingGapKind = item.kind === "contradiction" ? "contradiction" : "omission";
    const listingQuote = clean(item?.listing_quote, 300);
    if (kind === "contradiction") {
      if (listingQuote.length < 4 || !listing.includes(comparable(listingQuote))) continue;
    }
    used.add(rank);
    gaps.push({
      kind,
      title,
      explanation,
      listingQuote: kind === "contradiction" ? listingQuote : null,
      quote: point.quote,
      page: point.page,
      document: point.document,
    });
  }
  // Les contradictions d'abord : c'est ce que l'acheteur ne peut pas deviner seul.
  return gaps.sort(
    (left, right) => Number(right.kind === "contradiction") - Number(left.kind === "contradiction"),
  );
}

/** Réponse gardée en base (`llm_analysis_cache.result`) relue comme une liste d'écarts, ou `null`. */
export function listingGapsFromCache(result: unknown): ListingGap[] | null {
  const gaps = (result as { gaps?: unknown } | null)?.gaps;
  if (!Array.isArray(gaps)) return null;
  return gaps.filter(
    (gap): gap is ListingGap =>
      !!gap &&
      typeof gap === "object" &&
      typeof (gap as ListingGap).title === "string" &&
      typeof (gap as ListingGap).quote === "string" &&
      Number.isInteger((gap as ListingGap).page),
  );
}
