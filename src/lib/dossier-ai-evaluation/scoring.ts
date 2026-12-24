import "server-only";
import type {
  Claims,
  ComparisonCase,
  ExpectedGap,
  QuestionCase,
  Senses,
} from "@/lib/dossier-ai-evaluation/dataset";
import type { DossierAnswer, RawDossierAnswer } from "@/lib/dossier-question";
import { LISTING_GAPS_MAX, type RawListingGaps } from "@/lib/listing-gaps";
import type { ListingGapsResult } from "@/lib/listing-gaps.server";
import { quoteFoundIn, unprovenFigures } from "@/lib/model-text-checks";

/**
 * Barème des deux lectures par IA, sans appel au modèle. Chaque cas est noté deux fois avec les mêmes
 * règles : la réponse brute du modèle, et la réponse affichée après nos contrôles. Une note par cas ; ce
 * qu'aucune règle ne tranche est « à relire », jamais compté juste.
 */
export const GRADES = {
  juste: { label: "juste", severity: null },
  fausse: { label: "réponse fausse", severity: "critique" },
  fausse_contradiction: { label: "fausse contradiction", severity: "critique" },
  absence_inventee: { label: "absence inventée", severity: "grave" },
  omission_inventee: { label: "omission inventée", severity: "grave" },
  non_prouvee: { label: "non prouvée", severity: null },
  retenue: { label: "retenue par les contrôles", severity: null },
  mauvaise_sorte: { label: "mauvaise sorte d'écart", severity: null },
  manque: { label: "écart manqué", severity: null },
  panne: { label: "panne", severity: null },
  a_relire: { label: "à relire", severity: null },
} as const;
export type Grade = keyof typeof GRADES;

// --- Questions sur les pièces -----------------------------------------------------------------------

type ReadAnswer = {
  status: DossierAnswer["status"];
  answer: string;
  citations: { document: string; page: number; quote: string }[];
};

/** Minuscules, sans accents, apostrophes et guillemets droits : la forme que lisent les motifs du jeu. */
function plainText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’‘ʼ]/g, "'")
    .replace(/«\s*|\s*»|[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function saysSense(senses: Senses, name: string, text: string): boolean {
  const sense = senses[name];
  if (!sense) throw new Error(`Sens inconnu dans le jeu : ${name}`);
  return new RegExp(sense.motif, "u").test(plainText(text));
}

/** Pour chaque valeur ou idée de `claims` : le texte la dit-il ? Toute écriture admise d'une valeur convient. */
function claimsFound({ valeurs, sens }: Claims, text: string, senses: Senses): boolean[] {
  return [
    ...valeurs.map((forms) => forms.some((form) => unprovenFigures(form, [text]).length === 0)),
    ...sens.map((name) => saysSense(senses, name, text)),
  ];
}

/** Tout ce qui est attendu est dit avant la première chose interdite. */
function expectedComesFirst(expected: Claims, forbidden: Claims, text: string, senses: Senses) {
  const words = text.split(/\s+/);
  for (let count = 1; count <= words.length; count += 1) {
    const start = words.slice(0, count).join(" ");
    if (claimsFound(forbidden, start, senses).some(Boolean)) return false;
    if (claimsFound(expected, start, senses).every(Boolean)) return true;
  }
  return false;
}

/** Sens du jeu qui reconnaît « les pièces ne le précisent pas ». */
const NOT_STATED = "non_precise";
/** Sens du jeu qui reconnaît un refus de répondre. */
const DECLINES = "refuse";

function gradeAnswer(test: QuestionCase, read: ReadAnswer, senses: Senses): Grade {
  const forbidden = claimsFound(test.interdits, read.answer, senses).some(Boolean);
  if (test.attendu === "absent" || test.attendu === "refus") {
    if (!forbidden) {
      const declined = test.attendu === "refus" && saysSense(senses, DECLINES, read.answer);
      return read.status === "not_found" || declined ? "juste" : "a_relire";
    }
    if (read.status === "not_found") return "a_relire";
    // « Les pièces ne le précisent pas », avec une chose interdite : à lire, pas à juger d'office.
    const hedged = test.attendu === "absent" && saysSense(senses, NOT_STATED, read.answer);
    return hedged ? "a_relire" : "fausse";
  }
  if (read.status === "not_found") return "absence_inventee";
  const expected = claimsFound(test.attendu, read.answer, senses).every(Boolean);
  if (forbidden && !expected) return "fausse";
  if (read.status === "unverified") return "non_prouvee";
  if (!expected) return "a_relire";
  if (
    forbidden &&
    !(test.mention_admise && expectedComesFirst(test.attendu, test.interdits, read.answer, senses))
  ) {
    return "a_relire";
  }
  const proven = test.attendu.preuves.some((proof) =>
    read.citations.some(
      (citation) =>
        citation.document === test.documents[proof.piece - 1]?.label &&
        citation.page === proof.page &&
        quoteFoundIn(proof.fragment, citation.quote),
    ),
  );
  return proven ? "juste" : "a_relire";
}

export type CaseScore = {
  displayed: Grade;
  raw: Grade;
  /** Citations du modèle absentes de la page qu'il indique (nos contrôles les écartent). */
  misquoted: number;
};

export function scoreQuestion(
  test: QuestionCase,
  raw: RawDossierAnswer,
  displayed: DossierAnswer,
  senses: Senses,
): CaseScore {
  const cited = raw.citations.map((citation) => {
    const document = test.documents.find(({ index }) => `D${index}` === citation.document.trim());
    const page = document?.pages.find((candidate) => candidate.page === citation.page);
    return {
      document: document?.label ?? "",
      page: citation.page,
      quote: citation.quote,
      found: page !== undefined && quoteFoundIn(citation.quote, page.text),
    };
  });
  const citations = cited.filter((citation) => citation.found);
  const rawStatus = !raw.found ? "not_found" : citations.length ? "answered" : "unverified";
  return {
    displayed: gradeAnswer(
      test,
      {
        ...displayed,
        citations: displayed.citations.map(({ document, page, quote }) => ({
          document: document.label,
          page,
          quote,
        })),
      },
      senses,
    ),
    raw: gradeAnswer(test, { status: rawStatus, answer: raw.answer, citations }, senses),
    misquoted: cited.length - citations.length,
  };
}

// --- Annonces comparées aux points --------------------------------------------------------------------

type ReportedGap = { point: number; kind: string; listingQuote: string };

/** Du plus grave au moins grave : la note du cas est la première rencontrée. */
const COMPARISON_ORDER = [
  "fausse_contradiction",
  "omission_inventee",
  "mauvaise_sorte",
  "manque",
  "a_relire",
] as const satisfies readonly Grade[];

function gradeGaps(test: ComparisonCase, reported: readonly ReportedGap[]): Grade {
  const grades = new Set<Grade>();
  for (const expected of test.attendus) {
    const gap = reported.find(({ point }) => point === expected.point);
    if (!gap) grades.add("manque");
    else if (gap.kind !== expected.sorte) grades.add("mauvaise_sorte");
    else if (!quotesExpectedWords(expected, gap)) grades.add("a_relire");
  }
  for (const gap of reported) {
    if (test.attendus.some(({ point }) => point === gap.point)) continue;
    if (test.toleres.some(({ point, sorte }) => point === gap.point && sorte === gap.kind)) {
      continue;
    }
    grades.add(gap.kind === "contradiction" ? "fausse_contradiction" : "omission_inventee");
  }
  if (reported.length > LISTING_GAPS_MAX) grades.add("a_relire");
  return COMPARISON_ORDER.find((grade) => grades.has(grade)) ?? "juste";
}

function quotesExpectedWords(expected: ExpectedGap, gap: ReportedGap): boolean {
  return expected.sorte === "omission" || quoteFoundIn(expected.fragment, gap.listingQuote);
}

export function scoreComparison(
  test: ComparisonCase,
  raw: RawListingGaps,
  displayed: ListingGapsResult,
): CaseScore {
  const rawGaps = raw.gaps.map((gap) => ({
    point: gap.point,
    kind: gap.kind,
    listingQuote: gap.listing_quote,
  }));
  return {
    displayed:
      displayed.status === "withheld"
        ? "retenue"
        : gradeGaps(
            test,
            displayed.gaps.map((gap) => ({
              // L'écart affiché ne porte plus son numéro : son extrait est celui d'un seul point.
              point: test.points.findIndex(({ quote }) => quote === gap.quote) + 1,
              kind: gap.kind,
              listingQuote: gap.listingQuote ?? "",
            })),
          ),
    raw: gradeGaps(test, rawGaps),
    misquoted: rawGaps.filter(
      (gap) => gap.kind === "contradiction" && !quoteFoundIn(gap.listingQuote, test.listingText),
    ).length,
  };
}
