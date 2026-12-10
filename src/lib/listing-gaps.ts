import type { DocumentReadingPoint } from "@/lib/document-reading";
import { modelTextRejection, unprovenFigures, unsupportedRiskTerms } from "@/lib/model-text-checks";

/**
 * « Ce que l'annonce ne dit pas » : les écarts entre le texte de l'annonce et les pièces du dossier.
 * Un modèle d'IA rapproche l'annonce des points déjà relevés dans les pièces (la « lecture des
 * pièces », dont chaque point cite un passage vérifié et sa page) ; ce module tient les types et le
 * contrôle de sa réponse. Un écart n'est gardé que s'il renvoie à un point existant et, pour une
 * contradiction, que si la phrase de l'annonce citée y figure mot pour mot. Le titre et l'explication,
 * écrits par le modèle et montrés à tous les comptes qui ouvrent la fiche, passent les contrôles des
 * textes de modèle publiés (`model-text-checks.ts`).
 *
 * Module pur, sans import serveur.
 */

export const LISTING_GAPS_MAX = 6;
/** Longueurs admises : un texte plus long est écarté avec son écart, pas coupé (une coupe peut en changer le sens). */
export const LISTING_GAP_TITLE_MAX_CHARS = 120;
export const LISTING_GAP_EXPLANATION_MAX_CHARS = 400;
/**
 * Change avec la consigne donnée au modèle ou les contrôles de sa réponse : une réponse gardée sous une
 * autre version n'est plus servie. v2 : titre et explication contrôlés (`groundListingGaps`).
 */
export const LISTING_GAPS_VERSION = "listing_gaps_v2";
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

function clean(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** Les deux sortes d'écart : toute autre réponse du modèle est écartée, pas rangée d'office. */
function isListingGapKind(value: unknown): value is ListingGapKind {
  return value === "contradiction" || value === "omission";
}

/**
 * Le titre et l'explication d'un écart peuvent-ils s'afficher ? Longueur bornée ; ni lien, ni
 * coordonnée, ni balise ou entité HTML, ni mot que le site n'emploie, ni formule sur l'achat ou
 * l'enchère (`modelTextRejection`) ; aucun chiffre ni aucune date que n'écrivent le point de lecture
 * ou l'annonce (`unprovenFigures`) ; aucun mot de risque (amiante, expulsion…) dans le titre que
 * n'écrivent le point ou la phrase d'annonce citée (`unsupportedRiskTerms`, comme pour le titre d'un
 * point de lecture). Les noms de particuliers sont remplacés par leur rôle ensuite, côté serveur.
 */
function gapTextsShown(
  title: string,
  explanation: string,
  point: DocumentReadingPoint,
  listingText: string,
  listingQuote: string | null,
): boolean {
  if (title.length > LISTING_GAP_TITLE_MAX_CHARS) return false;
  if (explanation.length > LISTING_GAP_EXPLANATION_MAX_CHARS) return false;
  const reading = [point.quote, point.title, point.explanation ?? ""];
  return (
    [title, explanation].every(
      (text) =>
        modelTextRejection(text, reading) === null &&
        unprovenFigures(text, [...reading, listingText]).length === 0,
    ) && unsupportedRiskTerms(title, [...reading, listingQuote ?? ""]).length === 0
  );
}

function comparable(text: string): string {
  return text.replace(/[‘’ʼ]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Écarts rendus au compte. `points` : les points de lecture envoyés au modèle, dans le même ordre
 * (le modèle les désigne par leur rang, à partir de 1). `listingText` : le texte de l'annonce envoyé.
 * Sont écartés : un rang inconnu, un point déjà utilisé, un titre vide, une sorte d'écart hors de la
 * liste, une contradiction dont la phrase d'annonce n'est pas retrouvée (elle n'est pas rétrogradée
 * en omission : le modèle a dit autre chose que ce qu'on peut montrer), un titre ou une explication
 * qui échoue à un contrôle (`gapTextsShown`). Un écart écarté n'est jamais réécrit.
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
    const title = clean(item?.title);
    const explanation = clean(item?.explanation);
    if (!point || used.has(rank) || !title || !explanation) continue;
    const kind = item.kind;
    if (!isListingGapKind(kind)) continue;
    const listingQuote = clean(item?.listing_quote).slice(0, 300);
    if (kind === "contradiction") {
      if (listingQuote.length < 4 || !listing.includes(comparable(listingQuote))) continue;
    }
    if (
      !gapTextsShown(
        title,
        explanation,
        point,
        listingText,
        kind === "contradiction" ? listingQuote : null,
      )
    )
      continue;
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
