import { excerpt, flattenKeyValues, type FlattenedValue } from "@/lib/analysis-text";
import { cleanTextDeep, type TextCandidate } from "@/lib/clean-text";
import { RISK_TEXT_SOURCE, riskTexts, type RiskTextOptions } from "@/lib/sale-risk-texts";
import { readableDocumentLabel, shownDocuments } from "@/lib/document-file-name";
import { knownDocumentTypeLabel } from "@/lib/format/documents";
import { shownSourceField, shownSourceName } from "@/lib/source-field-text";
import type { AuctionSale, SaleDocumentRich, SaleRisk } from "@/lib/types";

/**
 * Un texte lu, et le champ des blocs source dont il vient, s'il vient d'un bloc. `displayText` : ce que l'écran
 * en montre, quand le texte porte un chemin de champ, un code ou le nom de fichier d'une pièce. `lines` : le
 * texte avec ses retours à la ligne, quand la description en a (`text` les remplace par des espaces).
 */
export type SaleTextCandidate = TextCandidate & {
  field?: FlattenedValue;
  displayText?: string;
  lines?: string;
};

/**
 * L'extrait, pris à la phrase que `found` reconnaît, et la provenance d'un candidat à l'écran. À poser après
 * les doublons et les comptes, qui se font sur le texte et la provenance d'origine.
 */
export function shownCandidate(
  { text, displayText, source }: SaleTextCandidate,
  found: (sentence: string) => boolean,
): { excerpt: string; source: string } {
  return { excerpt: excerpt(displayText ?? text, found), source: shownSourceName(source) };
}

/** Ce qu'une analyse lit d'une vente ; une source absente n'est pas lue. */
type SaleTextSources = {
  /**
   * `each` : la description de l'annonce, puis celle de la source, chacune citée avec sa provenance.
   * `one` : un seul texte, la description de la source ou, à défaut, celle de l'annonce.
   */
  descriptions?: "each" | "one";
  /** Champs des blocs source à lire, chacun en « chemin: valeur » (blocs fusionnés, puis par source). */
  sourceFields?: (field: FlattenedValue) => boolean;
  /** Pièces du dossier : type, nature et libellé de chacune. */
  documents?: readonly SaleDocumentRich[] | null;
  /** Risques de la vente, lus par `riskTexts` avec `riskOptions`. */
  risks?: readonly SaleRisk[] | null;
  riskOptions?: RiskTextOptions;
};

/**
 * Les textes d'une vente où une analyse cherche ses indices, dans l'ordre : descriptions, blocs
 * source, pièces, risques. Chaque analyse filtre ensuite ceux qui la concernent.
 *
 * `risk_notes`, les scores et les résumés générés n'y entrent jamais : c'est le texte du pipeline
 * (sortie du modèle) relu, pas une preuve indépendante sur le bien.
 */
export function collectSaleTextCandidates(
  sale: AuctionSale,
  sources: SaleTextSources,
): SaleTextCandidate[] {
  const candidates: SaleTextCandidate[] = [];
  const add = (value: unknown, source: string) => {
    const text = cleanTextDeep(value);
    if (!text) return;
    const lines = typeof value === "string" ? value.trim().split(/\r?\n/) : [];
    candidates.push(
      lines.length > 1
        ? { text, source, lines: lines.map((line) => cleanTextDeep(line) ?? "").join("\n") }
        : { text, source },
    );
  };

  if (sources.descriptions === "each") {
    add(sale.description, "Description annonce");
    add(sale.source_description, "Description source");
  } else if (sources.descriptions === "one") {
    add(sale.source_description ?? sale.description, "Description source");
  }

  const { sourceFields } = sources;
  if (sourceFields) {
    const addFields = (blocks: unknown, source: string) => {
      for (const field of flattenKeyValues(blocks)) {
        if (!sourceFields(field)) continue;
        const text = `${field.path}: ${cleanTextDeep(field.value)}`;
        candidates.push({ text, source, field, displayText: shownSourceField(field) });
      }
    };
    addFields(sale.source_blocks ?? {}, "Données source");
    for (const [sourceName, blocks] of Object.entries(sale.source_blocks_by_source ?? {})) {
      addFields(blocks, `Données source ${sourceName}`);
    }
  }

  const addShown = (value: unknown, source: string, shown: unknown) => {
    const text = cleanTextDeep(value);
    const displayText = cleanTextDeep(shown);
    if (text)
      candidates.push(
        displayText && displayText !== text ? { text, source, displayText } : { text, source },
      );
  };
  for (const document of sources.documents ?? []) {
    addShown(
      `${document.type ?? ""} ${document.document_type ?? ""} ${document.label ?? ""}`,
      "Pièces du dossier",
      shownDocuments([document])[0].label,
    );
  }

  for (const risk of sources.risks ?? []) {
    const shownTexts = new Map<string | null, string | null | undefined>([
      [cleanTextDeep(risk.risk_type), risk.risk_label ?? "Point relevé dans le dossier"],
      ...(risk.occurrences ?? []).flatMap(
        ({ document_label: label, document_url, document_type }) => [
          [
            cleanTextDeep(document_type),
            knownDocumentTypeLabel(document_type) ?? "Pièce du dossier",
          ] as const,
          [
            cleanTextDeep(label),
            label && readableDocumentLabel(label, document_url, document_type),
          ] as const,
        ],
      ),
    ]);
    for (const text of riskTexts(risk, sources.riskOptions))
      addShown(text, RISK_TEXT_SOURCE, shownTexts.get(text));
  }

  return candidates;
}
