import type { AuctionSale } from "@/lib/types";

export const DPE_CLASSES = ["A", "B", "C", "D", "E", "F", "G"] as const;

export type DpeClass = (typeof DPE_CLASSES)[number];

export type DpeSummary = {
  class: DpeClass | null;
  label: string | null;
  source: DpeSource | null;
  /** Diagnostic ADEME retenu (seul DPE connu) ou de même classe que l'annonce ; nul sinon. */
  diagnostic: StructuredDpeDiagnostic | null;
  /** Phrase à afficher avec la classe : DPE ADEME rapproché par adresse, ou écart avec l'annonce. */
  notice: string | null;
};

export type DpeSource = "ademe" | "source_blocks" | "documents";

export type StructuredDpeDiagnostic = {
  diagnosticNumber: string | null;
  dpeClass: DpeClass | null;
  gesClass: DpeClass | null;
  establishedAt: string | null;
  validUntil: string | null;
  propertyType: string | null;
  surfaceM2: number | null;
  /** Non conservés en base ; seuls d'anciens rapports enregistrés en portent. */
  energyConsumptionKwhM2Year: number | null;
  emissionsKgCo2M2Year: number | null;
  confidence: number | null;
  sourceApi: string | null;
};

const DPE_COLORS: Record<DpeClass, { background: string; foreground: string; border: string }> = {
  A: { background: "#0f766e", foreground: "#ffffff", border: "#0f766e" },
  B: { background: "#22c55e", foreground: "#052e16", border: "#16a34a" },
  C: { background: "#a3e635", foreground: "#1a2e05", border: "#84cc16" },
  D: { background: "#fde047", foreground: "#422006", border: "#eab308" },
  E: { background: "#fb923c", foreground: "#431407", border: "#f97316" },
  F: { background: "#ef4444", foreground: "#ffffff", border: "#dc2626" },
  G: { background: "#7f1d1d", foreground: "#ffffff", border: "#7f1d1d" },
};

const ADEME_DPE_NOTICE =
  "DPE rapproché par adresse (base ADEME) : il peut concerner un autre logement de l’immeuble.";

const SALE_CLASS_SUBJECTS = {
  source_blocks: "L’annonce indique",
  documents: "Les pièces indiquent",
  text: "Le dossier indique",
} as const;

/** L'écart entre la classe donnée par la vente et celle de l'ADEME ; nul quand elles concordent. */
export function ademeGapNotice(
  saleSource: keyof typeof SALE_CLASS_SUBJECTS,
  saleClass: DpeClass,
  ademeClass: DpeClass | null | undefined,
): string | null {
  if (!ademeClass || ademeClass === saleClass) return null;
  return `${SALE_CLASS_SUBJECTS[saleSource]} DPE ${saleClass} ; la base ADEME indique DPE ${ademeClass} pour cette adresse.`;
}

/**
 * Le DPE d'une vente : seule règle de priorité du site (fiche, liste, carte, filtres, alertes,
 * exports, rapport, explorateur DPE, pépites). La classe donnée par l'annonce passe avant celle lue
 * dans une pièce, et les deux avant le diagnostic ADEME, rapproché par adresse : il peut décrire un
 * autre logement de l'immeuble. L'ADEME ne sert que si la vente n'en donne pas, et la phrase
 * `notice` le dit. Quand elles se contredisent, la classe de la vente est retenue et `notice`
 * signale l'écart. `piecesClass` : `piecesDpeClass`, donnée par les lecteurs qui ont accès aux pièces.
 */
export function extractDpe(
  sale: Pick<AuctionSale, "source_blocks" | "documents_rich">,
  diagnostics: StructuredDpeDiagnostic[] = [],
  piecesClass: DpeClass | null = null,
): DpeSummary {
  const ademe = bestStructuredDpe(diagnostics);
  const ademeClass = ademe?.dpeClass ?? null;
  const listingClass = dpeFromSourceBlocks(sale.source_blocks);
  const saleClass = listingClass ?? piecesClass;

  if (saleClass) {
    const source = listingClass ? "source_blocks" : "documents";
    return {
      class: saleClass,
      label: `DPE ${saleClass}`,
      source,
      // De classe différente, le diagnostic ADEME décrit sans doute un autre logement : ni son
      // numéro ni sa classe GES ne sont rattachés au bien.
      diagnostic: ademeClass === saleClass ? (ademe ?? null) : null,
      notice: ademeGapNotice(source, saleClass, ademeClass),
    };
  }

  if (ademe && ademeClass) {
    return {
      class: ademeClass,
      label: `DPE ${ademeClass}`,
      source: "ademe",
      diagnostic: ademe,
      notice: ADEME_DPE_NOTICE,
    };
  }

  const fromDocuments = sale.documents_rich?.some((document) =>
    /dpe|diagnostic/i.test(`${document.type ?? ""} ${document.label ?? ""}`),
  );

  return {
    class: null,
    label: fromDocuments ? "DPE à lire" : null,
    source: fromDocuments ? "documents" : null,
    diagnostic: null,
    notice: null,
  };
}

function normalizeStructuredDpeDiagnostics(
  diagnostics: StructuredDpeDiagnostic[],
): StructuredDpeDiagnostic[] {
  return diagnostics
    .map((diagnostic) => ({
      diagnosticNumber: cleanScalarText(diagnostic.diagnosticNumber),
      dpeClass: normalizeDpeClass(diagnostic.dpeClass),
      gesClass: normalizeDpeClass(diagnostic.gesClass),
      establishedAt: cleanScalarText(diagnostic.establishedAt),
      validUntil: cleanScalarText(diagnostic.validUntil),
      propertyType: cleanScalarText(diagnostic.propertyType),
      surfaceM2: positiveNumber(diagnostic.surfaceM2),
      energyConsumptionKwhM2Year: positiveNumber(diagnostic.energyConsumptionKwhM2Year),
      emissionsKgCo2M2Year: positiveNumber(diagnostic.emissionsKgCo2M2Year),
      confidence: finiteNumber(diagnostic.confidence),
      sourceApi: cleanScalarText(diagnostic.sourceApi) ?? "ADEME DPE Open Data",
    }))
    .filter((diagnostic) => diagnostic.diagnosticNumber || diagnostic.dpeClass)
    .sort((first, second) => {
      const confidence = (second.confidence ?? 0) - (first.confidence ?? 0);
      if (confidence !== 0) return confidence;
      return String(second.establishedAt ?? "").localeCompare(String(first.establishedAt ?? ""));
    })
    .slice(0, 8);
}

function bestStructuredDpe(diagnostics: StructuredDpeDiagnostic[]) {
  return normalizeStructuredDpeDiagnostics(diagnostics).find((diagnostic) => diagnostic.dpeClass);
}

export function dpeColor(value: DpeClass | null | undefined) {
  return value ? DPE_COLORS[value] : null;
}

export function dpeMatches(value: DpeClass | null, accepted: string[] | undefined): boolean {
  if (!accepted?.length) return true;
  return value != null && accepted.includes(value);
}

export function normalizeDpeClass(value: unknown): DpeClass | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim().toUpperCase();
  const normalized =
    text.match(
      /^(?:(?:DPE|GES|CLASSE(?: ÉNERGIE| ENERGIE| ÉNERGÉTIQUE| ENERGETIQUE)?)\s*[:=-]?\s*)?([A-G])$/,
    )?.[1] ?? "";
  return DPE_CLASSES.includes(normalized as DpeClass) ? (normalized as DpeClass) : null;
}

/**
 * « F ou G », « F, G », « F à G », « E, F ou G » : une plage de classes, pas celle du bien. « C, D pour le
 * GES » donne au contraire deux notes.
 */
function startsClassRange(text: string): boolean {
  const range =
    /^([A-G])\s*(,|et|ou|à)\s*([A-G])(?![\p{L}\p{N}'’])(?!\s*(?:(?:pour|en|au)\s+(?:le\s+)?)?(?:GES|climat))(\s*(?:,|et|ou|à)\s*G(?![\p{L}\p{N}'’]))?/u.exec(
      text,
    );
  if (!range) return false;
  const [, first, link, second, upToG] = range;
  return (
    link === "ou" || (link === "à" && second > first) || first + second === "FG" || upToG != null
  );
}

/** « Les logements classés DPE G sont interdits à la location » : une règle, pas le bien au singulier. */
function statesHousingRule(before: string, after: string): boolean {
  return (
    /(?:(?:^|[.;:\n]\s*|\b(?:les|des|aux)\s+)(?:logements|biens|habitations)|\b(?:tout|chaque)\s+(?:logement|bien|habitation))(?:\s+(?:class[ée]e?s?|de|en|au|avec|un))*\s+$/i.test(
      before,
    ) &&
    /interdi|obligatoir|\baudit/i.test(
      `${before.split(/[.;\n]/).at(-1)} ${after.slice(0, 200).split(/[.;\n]/)[0]}`,
    )
  );
}

/** A letter in prose is evidence only when explicitly attached to an energy rating. */
export function dpeClassFromText(value: string): DpeClass | null {
  const classes = dpeClassesInText(value);
  return classes.size === 1 ? [...classes][0] : null;
}

const STATED_RATING =
  /(?<!\p{L})(?:DPE\s+(?:est\s+)?(?:de|en)\s+classe|[ée]tiquette\s+[ée]nerg(?:ie|[ée]tique)(?:\s+est)?)\s*[:=-]?\s*(?:classe\s+)?([A-G])(?![\p{L}\p{N}'’])/giu;
/** Avant la classe, dans la même phrase : une classe visée, un autre bien, une règle sur tous les logements. */
const OTHER_RATING_BEFORE =
  /(?<!\p{L})(?:apr[èe]s\s+(?:travaux|r[ée]novation)|objectif|vis(?:e|er|ant)|atteindre|obtenir|passer|voisine?s?|logements|biens|habitations|(?:un|tout|chaque)\s+(?:logement|bien))(?!\p{L})[^.;\n]*$/iu;
/** Après : une plage ou l'échelle entière (« F ou G », « A B C »), une classe visée. */
const OTHER_RATING_AFTER =
  /^\s*(?:(?:[-,;/|]|et|ou|à)?\s*[A-G](?![\p{L}\p{N}'’])|,?\s*\(?(?:apr[èe]s|projet|vis[ée]e))/u;

/** Une classe souhaitée, ou obligatoire à une échéance, n'est pas celle du bien. */
const WISHED_BEFORE = /(?<!\p{L})(?:souhait|exige|impose)\p{L}*[^.;\n]*$/iu;
const WISHED_AFTER =
  /^\s*,?\s*(?:(?:est|sera|deviendra)\s+)?(?:obligatoire|exig[ée]|requis|impos[ée]|minim|d['’]ici)/iu;
const isWished = (before: string, after: string): boolean =>
  WISHED_BEFORE.test(before) || WISHED_AFTER.test(after);

/**
 * La classe écrite en toutes lettres : « le DPE est de classe E », « étiquette énergie E ». Miroir :
 * `_stated_energy_classes` (`services/data-pipeline/src/text_property_facts.py`).
 */
function statedRatings(value: string): DpeClass[] {
  return [...value.matchAll(STATED_RATING)]
    .filter((match) => {
      const before = value.slice(Math.max(0, match.index - 120), match.index);
      const after = value.slice(match.index + match[0].length);
      return (
        match[1] === match[1].toUpperCase() &&
        !OTHER_RATING_BEFORE.test(before) &&
        !OTHER_RATING_AFTER.test(after) &&
        !isWished(before, after)
      );
    })
    .map((match) => match[1] as DpeClass);
}

function dpeClassesInText(value: string): Set<DpeClass> {
  const classes = new Set<DpeClass>(statedRatings(value));
  const pattern =
    /\b(?:DPE|classe\s+(?:énergie|energie|énergétique|energetique))\s*[:=-]?\s*(?:classe\s+)?([A-G])(?=$|[\s,;.()])/giu;
  for (const match of value.matchAll(pattern)) {
    // Lowercase "a" in "DPE a confirmer" is not a rating.
    if (match[1] !== match[1].toUpperCase()) continue;
    const after = value.slice(match.index + match[0].length);
    const before = value.slice(Math.max(0, match.index - 120), match.index);
    if (
      startsClassRange(match[1] + after.slice(0, 60)) ||
      statesHousingRule(before, after) ||
      isWished(before, after)
    )
      continue;
    if (/^\s+(?:confirmer|vérifier|verifier|rechercher|lire)\b/i.test(after)) continue;
    classes.add(match[1] as DpeClass);
  }
  return classes;
}

/**
 * La classe DPE que donnent les pièces d'une vente : seule réponse du site à cette question (fiche, rapport,
 * explorateur DPE, pépites). Elle réunit la classe extraite d'un PDF par le pipeline
 * (`raw_payload.pdf_energy_diagnostics.dpe_class`) et celles que cite la lecture des pièces. Deux classes différentes
 * (deux logements, un ancien et un nouveau diagnostic) : aucune n'est retenue.
 */
export function piecesDpeClass({
  extractedClass,
  readingPoints,
}: {
  extractedClass: unknown;
  readingPoints: readonly { title: string; explanation: string | null }[] | null;
}): DpeClass | null {
  const classes = dpeClassesInText(
    (readingPoints ?? [])
      .map(({ title, explanation }) => `${title}. ${explanation ?? ""}`)
      .join("\n"),
  );
  const extracted = normalizeDpeClass(extractedClass);
  if (extracted) classes.add(extracted);
  return classes.size === 1 ? [...classes][0] : null;
}

/**
 * Clés des blocs d'une annonce (`source_blocks`) qui portent sa classe DPE, dans l'ordre de lecture :
 * la première qui donne une classe A à G l'emporte, une valeur hors classe (« Vierge ») est sautée.
 * `dpe_class` : clé écrite par le pipeline pour Avoventes, lue depuis décembre 2026. Elle vient après
 * `dpe_classe`, déjà lue avant : une vente qui porte les deux garde la classe qu'elle affichait.
 */
export const LISTING_DPE_CLASS_KEYS = [
  "dpe_classe",
  "dpe_class",
  "dpe",
  "diagnostic_dpe",
  "classe_energie",
] as const;

/** Classe publiée par l'annonce (`LISTING_DPE_CLASS_KEYS`). */
function dpeFromSourceBlocks(blocks: AuctionSale["source_blocks"]): DpeClass | null {
  if (!blocks || typeof blocks !== "object") return null;
  for (const key of LISTING_DPE_CLASS_KEYS) {
    const dpeClass = normalizeDpeClass(blocks[key]);
    if (dpeClass) return dpeClass;
  }
  return null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function positiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/** Texte ou nombre réduit à une chaîne sans espaces superflus ; `null` sinon. */
function cleanScalarText(value: unknown): string | null {
  if (typeof value === "string" || typeof value === "number") {
    const text = String(value).replace(/\s+/g, " ").trim();
    return text || null;
  }
  return null;
}
