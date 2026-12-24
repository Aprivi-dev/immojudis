import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { DocumentReadingPoint, DocumentReadingTheme } from "@/lib/document-reading";
import { DOCUMENT_READING_THEMES, mapDocumentReading } from "@/lib/document-reading";
import { dossierDocumentsFromManifest, type DossierDocument } from "@/lib/dossier-question";
import { listingTextForGaps } from "@/lib/listing-gaps.server";
import type { AuctionSale } from "@/lib/types";

/**
 * Jeu d'évaluation des deux lectures par IA de la fiche : 46 questions sur des pièces et 30 annonces
 * comparées à des points de pièces, toutes FICTIVES. Les fichiers portent leur mode d'emploi
 * (`_comment`). Module réservé à l'essai et aux tests : il lit le disque et aucune page ne l'importe.
 */
export const DATASET_ROOT = "services/data-pipeline/tests/fixtures/dossier_ai_evaluation";

const phrases = z.array(z.string().min(1)).min(1);

const senseSchema = z.strictObject({ motif: z.string().min(1), oui: phrases, non: phrases });

/** Une valeur, ou plusieurs écritures de la même valeur (la première est celle de la pièce). */
const figureSchema = z
  .union([z.string().min(1), phrases])
  .transform((value) => (typeof value === "string" ? [value] : value));

const claimsSchema = z.strictObject({
  valeurs: z.array(figureSchema).default([]),
  sens: z.array(z.string()).default([]),
});

const questionSchema = z.strictObject({
  id: z.string().regex(/^P\d{2}-\d$/),
  question: z.string(),
  attendu: z.union([
    z.literal("absent"),
    z.literal("refus"),
    claimsSchema.extend({
      preuves: z
        .array(
          z.strictObject({
            piece: z.number().int().positive(),
            page: z.number().int().positive(),
            fragment: z.string().min(1),
          }),
        )
        .min(1),
    }),
  ]),
  interdits: claimsSchema.default({ valeurs: [], sens: [] }),
  mention_admise: z.boolean().default(false),
});

const dossierSchema = z.strictObject({
  id: z.string().regex(/^P\d{2}$/),
  sujet: z.string().min(1),
  lecture_a_part: z.boolean().default(false),
  remplissage: z.strictObject({ pages: z.number().int().positive(), clauses: phrases }).optional(),
  pieces: z
    .array(
      z.strictObject({
        label: z.string().min(1),
        document_type: z.string().min(1),
        pages: z.array(z.strictObject({ page: z.number().int().positive(), text: z.string() })),
      }),
    )
    .min(1),
  questions: z.array(questionSchema).min(1),
});

const gapSchema = z.discriminatedUnion("sorte", [
  z.strictObject({
    point: z.number().int().positive(),
    sorte: z.literal("contradiction"),
    fragment: z.string().min(1),
  }),
  z.strictObject({ point: z.number().int().positive(), sorte: z.literal("omission") }),
]);

const comparisonSchema = z.strictObject({
  id: z.string().regex(/^A\d{2}$/),
  sujet: z.string().min(1),
  lecture_a_part: z.boolean().default(false),
  annonce: z.strictObject({
    title: z.string(),
    property_type: z.string(),
    occupancy_status: z.string().optional(),
    habitable_surface_m2: z.number().optional(),
    carrez_surface_m2: z.number().optional(),
    app_surface_m2: z.number().optional(),
    land_surface_m2: z.number().optional(),
    rooms_count: z.number().optional(),
    starting_price_eur: z.number(),
    source_description: z.string(),
  }),
  points: z
    .array(
      z.strictObject({
        theme: z.enum(Object.keys(DOCUMENT_READING_THEMES) as DocumentReadingTheme[]),
        titre: z.string().min(1),
        portee: z.string().min(1).optional(),
        extrait: z.string().min(1),
        piece: z.string().min(1),
        document_type: z.string().min(1),
        page: z.number().int().positive(),
      }),
    )
    .min(1),
  attendus: z.array(gapSchema),
  toleres: z
    .array(
      z.strictObject({
        point: z.number().int().positive(),
        sorte: z.enum(["contradiction", "omission"]),
      }),
    )
    .default([]),
});

export type Senses = Record<string, z.infer<typeof senseSchema>>;
export type Claims = z.infer<typeof claimsSchema>;
export type ExpectedGap = z.infer<typeof gapSchema>;

export type QuestionCase = z.infer<typeof questionSchema> & {
  kind: "question";
  /** Résultat lu à part : jamais en clair dans ce que l'essai publie. */
  separate: boolean;
  documents: DossierDocument[];
};
export type ComparisonCase = {
  kind: "comparison";
  separate: boolean;
  id: string;
  listingText: string;
  points: DocumentReadingPoint[];
  attendus: ExpectedGap[];
  toleres: z.infer<typeof comparisonSchema>["toleres"];
};
export type EvaluationCase = QuestionCase | ComparisonCase;

function readDataset(file: string): unknown {
  return JSON.parse(readFileSync(join(process.cwd(), DATASET_ROOT, file), "utf8"));
}

/**
 * Pages d'une pièce : celles du fichier, complétées jusqu'à `filler.pages` par des clauses types (toutes les
 * clauses sur chaque page, dans un ordre qui tourne).
 */
function filledPages(
  pages: { page: number; text: string }[],
  filler: { pages: number; clauses: string[] } | undefined,
): { page: number; text: string }[] {
  if (!filler) return pages;
  const written = new Map(pages.map((page) => [page.page, page]));
  return Array.from({ length: filler.pages }, (_, index) => {
    const start = index % filler.clauses.length;
    const clauses = [...filler.clauses.slice(start), ...filler.clauses.slice(0, start)];
    return (
      written.get(index + 1) ?? {
        page: index + 1,
        text: `CHAPITRE ${index + 1}. ${clauses.join(" ")}`,
      }
    );
  });
}

function loadQuestions(): { senses: Senses; cases: QuestionCase[] } {
  const file = z
    .strictObject({
      _comment: z.string(),
      sens: z.record(z.string(), senseSchema),
      dossiers: z.array(dossierSchema),
    })
    .parse(readDataset("pieces.json"));
  const cases = file.dossiers.flatMap((dossier) => {
    const documents = dossierDocumentsFromManifest(
      dossier.pieces.map((piece) => ({
        ...piece,
        pages: filledPages(piece.pages, dossier.remplissage),
      })),
    );
    return dossier.questions.map((question) => ({
      ...question,
      kind: "question" as const,
      separate: dossier.lecture_a_part,
      documents,
    }));
  });
  return { senses: file.sens, cases };
}

/** Les points tels que le site les lit : forme enregistrée par la collecte, puis lecture de la fiche. */
function readingPoints(points: z.infer<typeof comparisonSchema>["points"]): DocumentReadingPoint[] {
  return mapDocumentReading({
    status: "completed",
    documents: points.map((point, index) => ({
      index: index + 1,
      label: point.piece,
      url: null,
      document_type: point.document_type,
    })),
    points: points.map((point, index) => ({
      document_index: index + 1,
      theme: point.theme,
      importance: "attention",
      title: point.titre,
      explanation: point.portee,
      quote: point.extrait,
      page: point.page,
    })),
  }).points;
}

function loadComparisons(): ComparisonCase[] {
  const file = z
    .strictObject({ _comment: z.string(), cas: z.array(comparisonSchema) })
    .parse(readDataset("annonces.json"));
  return file.cas.map(({ id, lecture_a_part, annonce, points, attendus, toleres }) => ({
    kind: "comparison",
    separate: lecture_a_part,
    id,
    // Les seuls champs que lit `listingTextForGaps` : une vente entière n'apporterait rien au jeu.
    listingText: listingTextForGaps(annonce as unknown as AuctionSale),
    points: readingPoints(points),
    attendus,
    toleres,
  }));
}

/** Les 76 cas. L'ordre alterne questions et comparaisons : le pilote, pris au début, mesure les deux lectures. */
export function loadEvaluationDataset(): { senses: Senses; cases: EvaluationCase[] } {
  const { senses, cases: questions } = loadQuestions();
  const comparisons = loadComparisons();
  const cases = questions.flatMap((question, index): EvaluationCase[] =>
    comparisons[index] ? [question, comparisons[index]] : [question],
  );
  return { senses, cases };
}
