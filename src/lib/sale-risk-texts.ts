/** Textes d'un risque de vente (libellé, preuves, extraits) à analyser. */
import type { SaleRisk } from "@/lib/types";
import { cleanTextDeep } from "@/lib/clean-text";

/** La provenance que les analyses donnent à un texte tiré d'un risque. */
export const RISK_TEXT_SOURCE = "Preuves de risques";

export type RiskTextOptions = {
  /** Le code du risque (`risk_type`) en tête, pour les analyses qui cherchent un thème par mot. */
  withType?: boolean;
  /** Les termes repérés dans chaque occurrence (`matched_terms`), lus par l'analyse cadastrale. */
  matchedTerms?: boolean;
};

/**
 * Ce que disent les pièces. L'explication rédigée par la collecte (`reasoning`, `why_it_matters`,
 * `next_action`) n'y entre jamais : une phrase type sur le thème du risque n'est pas un constat sur le bien.
 */
export function riskTexts(risk: SaleRisk, options: RiskTextOptions = {}): string[] {
  const texts: unknown[] = [
    ...(options.withType ? [risk.risk_type] : []),
    risk.risk_label,
    risk.evidence,
  ];
  const evidence = risk.evidence_json;
  if (evidence && typeof evidence === "object") {
    texts.push((evidence as Record<string, unknown>).excerpt);
  }
  for (const occurrence of risk.occurrences ?? []) {
    texts.push(occurrence.document_label, occurrence.document_type, occurrence.excerpt);
    if (options.matchedTerms) texts.push(occurrence.matched_terms);
  }
  return texts.map(cleanTextDeep).filter((text): text is string => Boolean(text));
}
