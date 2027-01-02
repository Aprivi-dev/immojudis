import { flattenKeyValues } from "@/lib/analysis-text";
import type { AuctionSale, SaleDocumentRich } from "@/lib/types";
import { propertyPointPrecision, STREET_ADJECTIVE } from "@/lib/building-position";
import {
  NUMBER_MARK,
  type ParcelReference,
  referencesListedAfter,
  UNIT,
} from "@/lib/cadastre-reference-list";
import { cleanText } from "@/lib/clean-text";
import { shownDocumentLabel } from "@/lib/document-file-name";
import { counted } from "@/lib/format/counted";
import { RISK_TEXT_SOURCE, riskTexts } from "@/lib/sale-risk-texts";
import { shownSourceName } from "@/lib/source-field-text";
import { STREET_TYPE_END, streetTypePattern } from "@/lib/street-types";

export type CadastralReference = {
  prefix?: string | null;
  section: string | null;
  number: string | null;
  raw: string;
  source: string;
  confidence: "structured" | "direct" | "inferred";
};

type CadastralDocument = {
  label: string;
  type: string | null;
  url: string | null;
};

export type CadastralAnalysis = {
  available: boolean;
  status: "identified" | "partial" | "document_referenced" | "surface_only" | "missing";
  confidence: "high" | "medium" | "low";
  confidenceLabel: string;
  landSurfaceM2: number | null;
  references: CadastralReference[];
  structuredParcels: StructuredCadastralParcel[];
  documents: CadastralDocument[];
  sources: string[];
  summary: string;
  nextActions: string[];
  limitations: string[];
};

export type StructuredCadastralParcel = {
  parcelKey: string | null;
  parcelId: string | null;
  codeInsee: string | null;
  department: string | null;
  city: string | null;
  section: string | null;
  parcelNumber: string | null;
  surfaceM2: number | null;
  centroidLat: number | null;
  centroidLng: number | null;
  matchKind: string | null;
  confidence: number | null;
  sourceApi: string | null;
};

type TextCandidate = {
  text: string;
  source: string;
  confidence: CadastralReference["confidence"];
};

const CADASTRAL_CONTEXT =
  /cadastre|cadastral|cadastr|parcelle|section|contenance|terrain|limite|servitude|plan/i;
const CADASTRAL_KEY =
  /cadastre|cadastral|cadastr|parcelle|parcel|section|contenance|terrain|land_surface|surface_terrain/i;
const SECTION_KEYS = /(^|_|\.)(section|section_cadastrale|cadastral_section)$/i;
const NUMBER_KEYS =
  /(?:^|\.)(?:number|numero|numero_parcelle|num_parcelle|cadastral_number|parcel_number|parcelNumber|parcelle|parcel)$/i;
const COMPACT_REFERENCE_KEY =
  /(?:^|\.)(?:cadastre|reference_cadastrale|cadastral_reference|parcelle|parcel_reference)$/i;

/** Les lettres d'une section, sans couper un mot en deux, sauf devant un « n° » collé. */
const SECTION = "(?<section>[A-Z]{1,4})(?:(?![A-Z])|(?=n(?:o|umero)?\\s?[°º.]|numero))\\s*";
/** Le préfixe d'un quartier ou d'une ancienne commune (« 826 AE 188 »). */
const PREFIX = "(?:(?<prefix>[0-9]{3})\\s+)?";
/**
 * Un numéro de parcelle. Après « n° » (`thousands`, `marked`), ses milliers peuvent être séparés (« 1 250 »), sauf dans
 * une liste (« n° 5 125 et 126 ») ; sans « n° », une mesure n'est pas un numéro (« 450 m² »).
 */
const PARCEL_NUMBER = `(?:${NUMBER_MARK}(?<thousands>[1-9]\\s\\d{3}(?!\\d|\\s?${UNIT}(?![a-z0-9])|\\s*(?:,|et|a|-)\\s*\\d))|${NUMBER_MARK}(?<marked>[0-9]{1,5}[A-Z]?)|(?!\\d+(?:[.,]\\d+)?\\s?${UNIT}(?![a-z0-9]))(?<bare>[0-9]{1,5}[A-Z]?))(?![a-z0-9])`;

const REFERENCE_PATTERNS = [
  `\\bsections?\\s+${PREFIX}${SECTION}(?:,|\\s|-)*(?:parcelles?\\s*)?(?:sous\\s+les?\\s+)?${PARCEL_NUMBER}`,
  `\\b(?<keyword>parcelles?)(?![a-z])(?:\\s+cadastree?s?(?![a-z]))?\\s*${PREFIX}${SECTION}${PARCEL_NUMBER}`,
  `\\b(?<keyword>cadastr(?:ee?s?|ales?))(?![a-z])\\s*:?\\s*${PREFIX}${SECTION}${PARCEL_NUMBER}`,
].map((pattern) => new RegExp(pattern, "gi"));

/** « Parcelles n° 12 et 13 section AB » : les numéros d'abord, la section ensuite. */
const NUMBERS_THEN_SECTION =
  /\bparcelles?(?:\s+cadastree?s?)?\s+n(?:umero|o|°|º)s?\.?\s*(?<numbers>[0-9]{1,4}(?:\s*(?:,|&|et)\s*[0-9]{1,4})*)\s*,?\s*(?:de la\s+)?section\s+(?:(?<prefix>[0-9]{3})\s+)?(?<section>[A-Z]{1,2})(?![A-Z0-9])(?!\s*(?:n\s?[o°º]|[0-9]))/gi;
/** Un tableau : « Section N° Lieudit Surface AB 12 Le Bourg 00 ha 05 a 20 ca », ligne après ligne. */
const PARCEL_TABLE =
  /\bsection\s+n(?:umero|o|°|º)?\s+(?:lieu-?\s?dit\s+)?(?:surface|contenance|superficie)\s+(?<rows>(?:[A-Z]{1,2}\s+\d{1,4}\s+\D{0,60}?\d{1,3}\s?ha\s+\d{1,2}\s?a\s+\d{1,2}\s?ca\s*)+)/gi;
const TABLE_ROW = /([A-Z]{1,2})\s+(\d{1,4})\s+\D{0,60}?\d{1,3}\s?ha\s+\d{1,2}\s?a\s+\d{1,2}\s?ca/gi;
/**
 * Ce qui précède, dans la même proposition, une référence qui n'est pas celle du bien : ancienne
 * référence, parcelle voisine, parcelle d'origine, servitude. « Maison mitoyenne cadastrée AB 12 » est le bien.
 */
const OTHER_PARCEL_BEFORE = new RegExp(
  [
    "\\b(?:anciennement|autrefois|precedemment|jadis|ex)(?:\\s+(?:cadastree?s?|parcelles?|sections?|referencee?s?|numerotee?s?|sous|en|la|les?))*\\s*$",
    "\\banciennes?\\s+(?:parcelles?|sections?|references?)[^.,;)]*$",
    "\\b(?:mitoyen|voisin|riverain|limitrophe|contigu|attenant)[a-z]*\\s+(?:a|@|au|aux|avec|d|de|des|du)\\s[^.,;)]*$",
    "\\bparcelles?\\s+(?:mitoyenne|voisine|riveraine|limitrophe|contigue)s?\\b(?:[^.,;)]*|\\s*,\\s*(?:cadastree?s?\\s*)?)$",
    "\\b(?:jouxt|bord|long|confront)(?:ant|e|ent)\\b[^.,;)]*$",
    "\\b(?:division|detachee?s?|provenant|provient|servitudes?)\\b[^.,;)]*$",
    "\\bRG\\b[^.;]*$",
  ].join("|"),
  "i",
);
/** « Tribunal judiciaire, section B n° 2 » : une chambre, sauf si un bien est nommé depuis. */
const COURT_BEFORE = /\b(?:tribunal|cour d.appel|greffe)\b(?<since>[^.;]*)$/i;
const PROPERTY_WORD = /cadastr|parcelle|maison|terrain|immeuble|appartement|propriete|bien|lot\b/i;

function isOtherReference(text: string, start: number, end: number): boolean {
  // « RG n° 2024/123 » : un numéro de dossier.
  if (/^\s?\/\s?\d{2}/.test(text.slice(end))) return true;
  const before = text.slice(Math.max(0, start - 200), start);
  if (OTHER_PARCEL_BEFORE.test(before)) return true;
  const since = COURT_BEFORE.exec(before)?.groups?.since;
  return since != null && !PROPERTY_WORD.test(since + text.slice(start, end));
}

/** Après une virgule, « 10 rue Foch » est une adresse : « section AB, 10 rue Foch ». */
const STREET_NEXT = new RegExp(
  `^\\s*(?:bis|ter)?\\s*,?\\s*${STREET_ADJECTIVE}?(?:${streetTypePattern()})${STREET_TYPE_END}`,
  "i",
);

/**
 * Sans le mot « section », les lettres qui suivent « parcelle » ou « cadastré » peuvent être un mot de la
 * phrase : « parcelle de 450 », « cadastré pour 12 ». Une vraie section DE, LE ou LA se reconnaît à ses
 * majuscules dans un texte en minuscules, ou à son « n° ».
 */
function isSentenceWord(groups: Record<string, string | undefined>): boolean {
  const { keyword, prefix, section = "", bare } = groups;
  if (!keyword) return false;
  if (section.length > 2) return true;
  // « Parcelle 120 A 130 » : des mesures ou des numéros, pas le préfixe 120 de la section A.
  if (prefix && section.length < 2 && bare != null) return true;
  const standsOut = section === section.toUpperCase() && keyword !== keyword.toUpperCase();
  const linkingWord = /^(?:au|de|du|en|et|la|le|n|no|ou|un)$/i.test(section);
  return linkingWord && !standsOut && bare != null;
}

export function buildCadastralAnalysis(
  sale: AuctionSale,
  structuredParcels: StructuredCadastralParcel[] = [],
): CadastralAnalysis {
  // La parcelle sous le point géocodé ne compte que si ce point est à l'adresse du bien.
  const pointAtProperty = propertyPointPrecision(sale) != null;
  const normalizedParcels = normalizeStructuredParcels(
    structuredParcels.filter((parcel) => pointAtProperty || !isPointMatch(parcel.matchKind)),
  );
  const documents = collectCadastralDocuments(sale.documents_rich ?? []);
  const references = collectCadastralReferences(sale, normalizedParcels);
  const landSurfaceM2 =
    positiveNumber(sale.land_surface_m2) ??
    normalizedParcels.find((parcel) => parcel.surfaceM2 != null)?.surfaceM2 ??
    null;
  const sources = collectSources({
    references,
    documents,
    landSurfaceM2,
    structuredParcels: normalizedParcels,
  });
  const status = cadastralStatus({ references, documents, landSurfaceM2 });
  const confidence = cadastralConfidence(status, references);

  return {
    available: status !== "missing",
    status,
    confidence,
    confidenceLabel: confidenceLabel(status, confidence, references),
    landSurfaceM2,
    references,
    structuredParcels: normalizedParcels,
    documents,
    sources,
    summary: cadastralSummary({ status, references, documents, landSurfaceM2 }),
    nextActions: cadastralNextActions({ status, references, documents, landSurfaceM2 }),
    limitations: cadastralLimitations(status),
  };
}

export function formatCadastralReference(reference: CadastralReference): string {
  if (reference.section && reference.number) {
    return `Section ${reference.prefix ? `${reference.prefix} ` : ""}${reference.section} n° ${reference.number}`;
  }
  return reference.raw;
}

function collectCadastralReferences(
  sale: AuctionSale,
  structuredParcels: StructuredCadastralParcel[],
): CadastralReference[] {
  return dedupeReferences([
    ...referencesFromStructuredParcels(structuredParcels),
    ...writtenReferences(sale, [...listingTextCandidates(sale), ...otherTextCandidates(sale)]),
  ]).slice(0, 8);
}

/** Ce que l'annonce écrit elle-même : ni titre ni description (parfois réécrits), ni risques, ni pièces. */
export type ListingCadastralText = Pick<
  AuctionSale,
  "title" | "source_description" | "surface_evidence" | "source_blocks" | "source_blocks_by_source"
>;

/** Toutes les références écrites dans l'annonce. Le titre ne sert qu'à savoir de quel lot elle parle. */
export function listingCadastralReferences(sale: ListingCadastralText): CadastralReference[] {
  return dedupeReferences(writtenReferences(sale, listingTextCandidates(sale)));
}

function writtenReferences(
  sale: ListingCadastralText,
  candidates: TextCandidate[],
): CadastralReference[] {
  const ownLot = lotNumber(LOT_MENTION.exec(withoutAccents(sale.title ?? "")));
  return [
    ...directReferencesFromBlocks(sale.source_blocks, "Données source", ownLot),
    ...Object.entries(sale.source_blocks_by_source ?? {}).flatMap(([sourceName, blocks]) =>
      directReferencesFromBlocks(blocks, shownSourceName(`Données source ${sourceName}`), ownLot),
    ),
    ...candidates
      .filter((candidate) => CADASTRAL_CONTEXT.test(candidate.text))
      .flatMap((candidate) => extractReferencesFromCandidate(candidate, ownLot)),
  ];
}

const LOT_MENTION =
  /\b(?:(?<ordinal>premier|deuxieme|second|troisieme|quatrieme|[0-9]{1,2}\s?(?:er|e|eme))\s+lot\b|lot\s*(?:n(?:umero|o|°|º)?\s*)?(?<number>[0-9]{1,3})\b)/i;
/** Le titre d'un lot dans le texte : la mention du lot, puis deux-points ou un tiret. */
const LOT_HEADING = new RegExp(`${LOT_MENTION.source}\\s*(?::|[-–—]\\s)`, "gi");
const ORDINALS: Record<string, number> = {
  premier: 1,
  deuxieme: 2,
  second: 2,
  troisieme: 3,
  quatrieme: 4,
};

function lotNumber(mention: RegExpExecArray | null): number | null {
  const { ordinal, number } = mention?.groups ?? {};
  if (ordinal) return ORDINALS[ordinal.toLowerCase()] ?? Number.parseInt(ordinal, 10);
  return number ? Number(number) : null;
}

type LotPart = { start: number; lot: number | null; text: string };

/** Le texte découpé à chaque titre de lot ; `lot` vaut `null` pour ce qui est commun à tous. */
function lotParts(text: string): LotPart[] {
  const headings = [...text.matchAll(LOT_HEADING)];
  const starts = [
    { start: 0, lot: null as number | null },
    ...headings.map((match) => ({ start: match.index, lot: lotNumber(match) })),
  ];
  // « Le tout cadastré… », après la description des lots, vaut pour tous.
  const whole = headings.length
    ? /[.;]\s*(?:le tout|l ensemble)\b/i.exec(text.slice(headings.at(-1)!.index))
    : null;
  if (whole) starts.push({ start: headings.at(-1)!.index + whole.index + 1, lot: null });
  return starts.map(({ start, lot }, index) => ({
    start,
    lot,
    text: text.slice(start, starts[index + 1]?.start),
  }));
}

/**
 * Les références du lot que le titre de l'annonce nomme : celles de sa partie et de la partie commune, pas
 * celles d'un autre lot. Sans aucune, la seule référence du texte est gardée, sauf si elle est écrite dans
 * la phrase même d'un autre lot.
 */
function referencesOfLot(text: string, ownLot: number | null): FoundReference[] {
  const all = referencesInText(text);
  const parts = lotParts(text);
  if (ownLot == null || !parts.some(({ lot }) => lot === ownLot)) return all;
  const partOf = ({ start }: FoundReference) => parts.filter((part) => part.start <= start).at(-1)!;
  const own = all.filter((reference) => [null, ownLot].includes(partOf(reference).lot));
  if (own.length) return own;
  const inOtherLotSentence = all.some((reference) => {
    const part = partOf(reference);
    return !/[.;]\s/.test(part.text.slice(0, reference.start - part.start));
  });
  const groups = new Set(all.map(({ group }) => group));
  return groups.size === 1 && !inOtherLotSentence ? all : [];
}

function referencesFromStructuredParcels(
  parcels: StructuredCadastralParcel[],
): CadastralReference[] {
  return parcels
    .map((parcel): CadastralReference | null => {
      const section = normalizeSection(parcel.section);
      const number = normalizeParcelNumber(parcel.parcelNumber);
      const raw = [parcel.codeInsee, section, number].filter(Boolean).join(" ");
      if (!section && !number && !parcel.parcelId && !parcel.parcelKey) return null;
      const pointIntersection = isPointMatch(parcel.matchKind);
      return {
        section,
        number,
        raw: raw || parcel.parcelId || parcel.parcelKey || "Parcelle API Carto",
        source: pointIntersection
          ? `${parcel.sourceApi || "API Carto Cadastre"} · intersection du point géocodé`
          : parcel.sourceApi || "API Carto Cadastre",
        confidence: pointIntersection ? "inferred" : "structured",
      };
    })
    .filter((reference): reference is CadastralReference => Boolean(reference));
}

function directReferencesFromBlocks(
  blocks: Record<string, unknown> | null | undefined,
  source: string,
  ownLot: number | null,
): CadastralReference[] {
  if (!blocks || typeof blocks !== "object") return [];

  const values = flattenKeyValues(blocks);
  const references: CadastralReference[] = [];
  for (const section of values.filter((item) => SECTION_KEYS.test(item.path))) {
    const parent = section.path.slice(0, section.path.lastIndexOf(".") + 1);
    const number = values.find(
      (item) =>
        NUMBER_KEYS.test(item.path) &&
        item.path.slice(0, item.path.lastIndexOf(".") + 1) === parent,
    );
    const normalizedSection = normalizeSection(section.value);
    const normalizedNumber = normalizeParcelNumber(number?.value);
    if (!normalizedSection || !normalizedNumber || !number) continue;
    references.push({
      section: normalizedSection,
      number: normalizedNumber,
      raw: `${normalizedSection} ${normalizedNumber}`,
      source,
      confidence: "direct",
    });
  }

  for (const item of values) {
    if (!CADASTRAL_KEY.test(item.path)) continue;
    const text = cleanText(item.value);
    if (!text) continue;
    const compact =
      COMPACT_REFERENCE_KEY.test(item.path) &&
      /^([A-Z]{1,4})\s*(?:n(?:umero|o|°|º)?\.?\s*)?([0-9]{1,5}[A-Z]?)$/i.exec(text);
    if (compact)
      references.push({
        section: normalizeSection(compact[1]),
        number: normalizeParcelNumber(compact[2]),
        raw: text,
        source,
        confidence: "direct",
      });
    references.push(
      ...extractReferencesFromCandidate({ text, source, confidence: "inferred" }, ownLot),
    );
  }

  return references;
}

function listingTextCandidates(sale: ListingCadastralText): TextCandidate[] {
  const candidates: TextCandidate[] = [];

  addCandidate(candidates, sale.source_description, "Description source", "inferred");
  addCandidate(candidates, sale.surface_evidence, "Preuve de surface", "inferred");

  for (const item of flattenKeyValues(sale.source_blocks ?? {})) {
    if (CADASTRAL_KEY.test(item.path) || CADASTRAL_CONTEXT.test(cleanText(item.value) ?? "")) {
      addCandidate(candidates, cleanText(item.value), "Données source", "inferred");
    }
  }

  for (const [sourceName, blocks] of Object.entries(sale.source_blocks_by_source ?? {})) {
    for (const item of flattenKeyValues(blocks)) {
      if (CADASTRAL_KEY.test(item.path) || CADASTRAL_CONTEXT.test(cleanText(item.value) ?? "")) {
        addCandidate(
          candidates,
          cleanText(item.value),
          shownSourceName(`Données source ${sourceName}`),
          "inferred",
        );
      }
    }
  }

  return candidates;
}

function otherTextCandidates(
  sale: Pick<
    AuctionSale,
    "title" | "description" | "source_description" | "documents_rich" | "risks"
  >,
): TextCandidate[] {
  const candidates: TextCandidate[] = [];
  addCandidate(candidates, sale.title, "Titre annonce", "inferred");
  addCandidate(
    candidates,
    sale.source_description ? null : sale.description,
    "Description annonce",
    "inferred",
  );

  for (const document of sale.documents_rich ?? []) {
    addCandidate(
      candidates,
      `${document.type ?? ""} ${document.document_type ?? ""} ${document.label ?? ""}`,
      "Pièces du dossier",
      "inferred",
    );
  }

  for (const risk of sale.risks ?? []) {
    for (const text of riskTexts(risk, { matchedTerms: true })) {
      addCandidate(candidates, text, RISK_TEXT_SOURCE, "inferred");
    }
  }

  return candidates;
}

function extractReferencesFromCandidate(
  candidate: TextCandidate,
  ownLot: number | null,
): CadastralReference[] {
  // « Parcelle à 450 » : la préposition accentuée n'est pas une section A.
  const text = withoutAccents(
    candidate.text.normalize("NFC").replace(/(?<!section\s+)à(?=\s)/gi, "@"),
  );
  if (!CADASTRAL_CONTEXT.test(text)) return [];
  const { source, confidence } = candidate;
  return referencesOfLot(text, ownLot).map(({ prefix, section, number, raw }) => ({
    prefix,
    section,
    number,
    raw,
    source,
    confidence,
  }));
}

type FoundReference = ParcelReference & {
  raw: string;
  /** Où commence, dans le texte, la liste qui la cite. */
  start: number;
  /** La première référence de cette liste. */
  group: string;
};

function referencesInText(text: string): FoundReference[] {
  const found: FoundReference[] = [];
  const add = (start: number, raw: string, [first, ...others]: ParcelReference[]) => {
    if (!first) return;
    const group = `${first.section} ${first.number}`;
    found.push({ ...first, raw, start, group });
    for (const other of others) {
      found.push({ ...other, raw: `${other.section} ${other.number}`, start, group });
    }
  };
  for (const pattern of REFERENCE_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const groups = match.groups ?? {};
      if (isSentenceWord(groups)) continue;
      const section = normalizeSection(groups.section);
      const number = normalizeParcelNumber(groups.thousands ?? groups.marked ?? groups.bare);
      if (!section || !number) continue;
      const end = match.index + match[0].length;
      if (isOtherReference(text, match.index, end)) continue;
      if (groups.bare && /,\s*\w+$/.test(match[0]) && STREET_NEXT.test(text.slice(end))) continue;
      const first = { prefix: groups.prefix ?? null, section, number };
      add(match.index, match[0].trim().toUpperCase(), [
        first,
        ...referencesListedAfter(text, end, first),
      ]);
    }
  }
  for (const match of text.matchAll(NUMBERS_THEN_SECTION)) {
    if (isOtherReference(text, match.index, match.index + match[0].length)) continue;
    const { numbers = "", prefix = null, section = "" } = match.groups ?? {};
    const references = (numbers.match(/\d+/g) ?? []).map((number) => ({
      prefix,
      section: section.toUpperCase(),
      number,
    }));
    add(match.index, `${section} ${references[0]?.number}`.toUpperCase(), references);
  }
  for (const match of text.matchAll(PARCEL_TABLE)) {
    const references = [...(match.groups?.rows ?? "").matchAll(TABLE_ROW)].map((row) => ({
      prefix: null,
      section: row[1]!.toUpperCase(),
      number: row[2]!,
    }));
    add(match.index, `${references[0]?.section} ${references[0]?.number}`, references);
  }
  return found;
}

function collectCadastralDocuments(documents: SaleDocumentRich[]): CadastralDocument[] {
  return documents
    .filter((document) =>
      CADASTRAL_CONTEXT.test(
        `${document.type ?? ""} ${document.document_type ?? ""} ${document.label ?? ""}`,
      ),
    )
    .map((document, index) => ({
      label:
        cleanText(shownDocumentLabel(document)) ??
        cleanText(document.type) ??
        `Document cadastral ${index + 1}`,
      type: cleanText(document.type) ?? cleanText(document.document_type),
      url: cleanText(document.url),
    }))
    .slice(0, 6);
}

function cadastralStatus({
  references,
  documents,
  landSurfaceM2,
}: {
  references: CadastralReference[];
  documents: CadastralDocument[];
  landSurfaceM2: number | null;
}): CadastralAnalysis["status"] {
  if (references.some((reference) => reference.section && reference.number)) return "identified";
  if (references.length) return "partial";
  if (documents.length) return "document_referenced";
  if (landSurfaceM2 != null) return "surface_only";
  return "missing";
}

function cadastralConfidence(
  status: CadastralAnalysis["status"],
  references: CadastralReference[],
): CadastralAnalysis["confidence"] {
  if (
    status === "identified" &&
    references.some(
      (reference) => reference.confidence === "structured" || reference.confidence === "direct",
    )
  ) {
    return "high";
  }
  if (status === "identified" || status === "partial" || status === "document_referenced") {
    return "medium";
  }
  return "low";
}

function confidenceLabel(
  status: CadastralAnalysis["status"],
  confidence: CadastralAnalysis["confidence"],
  references: CadastralReference[],
): string {
  if (
    status === "identified" &&
    references.some((reference) => reference.confidence === "structured")
  ) {
    return "Parcelle cadastrale rattachée par la cartographie";
  }
  if (status === "identified" && confidence === "high") return "Référence cadastrale structurée";
  if (status === "identified") return "Référence détectée à confirmer";
  if (status === "partial") return "Indice parcellaire incomplet";
  if (status === "document_referenced") return "Pièce cadastrale repérée";
  if (status === "surface_only") return "Surface terrain connue sans parcelle";
  return "Cadastre non identifié";
}

function cadastralSummary({
  status,
  references,
  documents,
  landSurfaceM2,
}: {
  status: CadastralAnalysis["status"];
  references: CadastralReference[];
  documents: CadastralDocument[];
  landSurfaceM2: number | null;
}): string {
  const formattedReferences = references.slice(0, 3).map(formatCadastralReference);
  const surface = landSurfaceM2 != null ? ` · surface terrain ${Math.round(landSurfaceM2)} m²` : "";
  const hasPointIntersection = references.some((reference) =>
    reference.source.toLowerCase().includes("intersection du point géocodé"),
  );
  const hasExplicitReference = references.some(
    (reference) => reference.confidence === "structured" || reference.confidence === "direct",
  );

  if (status === "identified") {
    if (hasPointIntersection && !hasExplicitReference) {
      return `Parcelle candidate repérée à partir de la position du bien : ${formattedReferences.join(", ")}${surface}. À recouper avec le plan officiel.`;
    }
    return `Parcelle repérée : ${formattedReferences.join(", ")}${surface}.`;
  }
  if (status === "partial") {
    return `Indice cadastral détecté : ${formattedReferences.join(", ")}${surface}.`;
  }
  if (status === "document_referenced") {
    return `Pièce cadastrale ou plan repéré dans le dossier (${counted(documents.length, "document")}).`;
  }
  if (status === "surface_only") {
    return `Surface terrain connue (${Math.round(landSurfaceM2 ?? 0)} m²), parcelle non identifiée.`;
  }
  return "Référence cadastrale absente ou à confirmer dans le plan officiel.";
}

function cadastralNextActions({
  status,
  references,
  documents,
  landSurfaceM2,
}: {
  status: CadastralAnalysis["status"];
  references: CadastralReference[];
  documents: CadastralDocument[];
  landSurfaceM2: number | null;
}): string[] {
  const actions: string[] = [];

  if (references.length) {
    actions.push(
      "Vérifier la concordance section/numéro avec le plan cadastral et le cahier des conditions de vente.",
    );
  } else if (documents.length) {
    actions.push("Relever la section et le numéro de parcelle dans la pièce cadastrale.");
  } else {
    actions.push("Demander la section et le numéro de la parcelle à l’interlocuteur du dossier.");
  }

  if (landSurfaceM2 != null) {
    actions.push("Comparer la contenance cadastrale avec la surface terrain annoncée.");
  } else if (status !== "missing") {
    actions.push(
      "Demander la surface cadastrale pour vérifier le terrain, l’accès et une éventuelle division.",
    );
  }

  actions.push(
    "Contrôler les accès, servitudes, limites de lot et éventuelles indivisions avant enchère.",
  );
  return actions.slice(0, 4);
}

function cadastralLimitations(status: CadastralAnalysis["status"]): string[] {
  const limitations = [
    "Analyse issue des données collectées et des libellés de pièces ; elle ne remplace pas le plan cadastral officiel.",
    "Le rattachement obtenu à partir de la position du bien doit être recoupé avec l'adresse, le plan et le cahier des conditions de vente.",
    "La parcelle, la contenance et les servitudes doivent être confirmées dans les pièces officielles.",
  ];

  if (status === "missing" || status === "surface_only") {
    limitations.unshift(
      "Aucune référence section/numéro fiable n'est encore rattachée à cette vente.",
    );
  }

  return limitations;
}

function collectSources({
  references,
  documents,
  landSurfaceM2,
  structuredParcels,
}: {
  references: CadastralReference[];
  documents: CadastralDocument[];
  landSurfaceM2: number | null;
  structuredParcels: StructuredCadastralParcel[];
}): string[] {
  const sources = new Set<string>();
  references.forEach((reference) => sources.add(reference.source));
  documents.forEach((document) => sources.add(document.label));
  structuredParcels.forEach((parcel) => sources.add(parcel.sourceApi || "API Carto Cadastre"));
  if (landSurfaceM2 != null) sources.add("Surface terrain");
  return [...sources].slice(0, 8);
}

function normalizeStructuredParcels(
  parcels: StructuredCadastralParcel[],
): StructuredCadastralParcel[] {
  return parcels
    .map((parcel) => ({
      parcelKey: cleanText(parcel.parcelKey),
      parcelId: cleanText(parcel.parcelId),
      codeInsee: cleanText(parcel.codeInsee),
      department: cleanText(parcel.department),
      city: cleanText(parcel.city),
      section: normalizeSection(parcel.section),
      parcelNumber: normalizeParcelNumber(parcel.parcelNumber),
      surfaceM2: positiveNumber(parcel.surfaceM2),
      centroidLat: finiteNumber(parcel.centroidLat),
      centroidLng: finiteNumber(parcel.centroidLng),
      matchKind: cleanText(parcel.matchKind),
      confidence: finiteNumber(parcel.confidence),
      sourceApi: cleanText(parcel.sourceApi) ?? "API Carto Cadastre",
    }))
    .filter(
      (parcel) =>
        parcel.parcelKey ||
        parcel.parcelId ||
        (parcel.codeInsee && parcel.section && parcel.parcelNumber),
    )
    .slice(0, 8);
}

/** La parcelle a été trouvée sous un point, pas par sa référence : elle ne prouve pas celle du bien. */
export function isPointMatch(matchKind: string | null): boolean {
  return /point|geocod|centroid/i.test(matchKind ?? "");
}

function dedupeReferences(references: CadastralReference[]): CadastralReference[] {
  const byKey = new Map<string, CadastralReference>();
  for (const reference of references) {
    const key =
      reference.section && reference.number
        ? `${reference.prefix ?? ""}-${reference.section}-${reference.number}`
        : normalizeForMatching(reference.raw);
    const existing = byKey.get(key);
    if (!existing || referencePriority(reference) > referencePriority(existing)) {
      byKey.set(key, reference);
    }
  }
  return [...byKey.values()];
}

function referencePriority(reference: CadastralReference): number {
  if (reference.confidence === "structured") return 3;
  if (reference.confidence === "direct") return 2;
  return 1;
}

function addCandidate(
  candidates: TextCandidate[],
  value: unknown,
  source: string,
  confidence: CadastralReference["confidence"],
) {
  const text = cleanText(value);
  if (text) candidates.push({ text, source, confidence });
}

function normalizeSection(value: unknown): string | null {
  const text = cleanText(value)
    ?.toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  if (!text || !/[A-Z]/.test(text) || text.length > 4) return null;
  return text;
}

function normalizeParcelNumber(value: unknown): string | null {
  const text = cleanText(value)
    ?.toUpperCase()
    .replace(/[^0-9A-Z]/g, "");
  if (!text || !/^[0-9]{1,5}[A-Z]?$/.test(text)) return null;
  return text;
}

function normalizeForMatching(value: string): string {
  return withoutAccents(value).toUpperCase();
}

/** Sans accents ni espaces superflus ; la casse reste, elle distingue la section DE du mot « de ». */
function withoutAccents(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function positiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
