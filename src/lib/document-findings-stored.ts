import { z } from "zod";
import { isCalendarDay } from "@/lib/calendar-day";
import { FINDING_SUBJECTS } from "@/lib/document-findings";
import { redactPersonalText } from "@/lib/personal-data-filter";

/**
 * Un constat tel que la collecte l'enregistre (`auction_sale_document_findings.findings`), contrôlé à la lecture :
 * ses valeurs sont fermées, et ses textes repassent par le filtre des noms.
 */

const redacted = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .transform((text) => redactPersonalText(text));

/** L'annonce de la vente, lue comme une pièce : sa preuve est la seule sans page, et n'a ni date ni lien. */
const LISTING_TYPE = "annonce_vente";

const proofSchema = z
  .object({
    element: redacted(60).nullable(),
    place: redacted(60).nullable(),
    quote: redacted(400).nullable(),
    quote_withheld: z.boolean(),
    document_type: z.string().regex(/^[a-z0-9_]{1,40}$/),
    document_label: redacted(120).nullable(),
    document_url: z.string().nullable(),
    page: z.number().int().min(1).nullable(),
    document_date: z.string().refine(isCalendarDay).nullable(),
  })
  .refine(({ quote, quote_withheld }) => quote_withheld === (quote === null))
  .refine(
    ({ page, document_type, document_url, document_date }) =>
      page !== null ||
      (document_type === LISTING_TYPE && document_url === null && document_date === null),
  );

const REASONS = [
  "not_visited",
  "pending",
  "no_conclusion",
  "doubt",
  "contradiction",
  "partial_reading",
  "announced",
  "lot_unclear",
  "old_document",
  "other_building",
] as const;

/** Le détail des sujets dont la phrase en dépend ; celui des autres sujets n'est pas lu. */
const DETAILS: Partial<
  Record<
    (typeof FINDING_SUBJECTS)[number],
    { present: readonly (string | null)[]; absent: readonly (string | null)[] }
  >
> = {
  dpe: { present: ["F", "G"], absent: ["A", "B", "C", "D", "E"] },
  occupation: {
    present: ["rented", "owner", "without_title", "occupied", null],
    absent: ["free", null],
  },
  copropriete: {
    present: ["building_arrears", "lot_arrears", "procedure", "administrator", "works_voted", null],
    absent: [null],
  },
  servitude: { present: ["burden", "benefit", null], absent: [null] },
};

/** Une preuve ou deux ; aucune pour une pièce annoncée, les deux pour une contradiction, zéro à deux pour un texte mal lu. */
function proofCountIsValid(reason: string | null, count: number): boolean {
  if (reason === "announced") return count === 0;
  const least = { contradiction: 2, partial_reading: 0 }[reason ?? ""] ?? 1;
  return count >= least && count <= 2;
}

const findingSchema = z
  .object({
    subject: z.enum(FINDING_SUBJECTS),
    state: z.enum(["present", "absent", "to_check"]),
    reason: z.enum(REASONS).nullable(),
    detail: z.string().nullable(),
    scope: z.enum(["property", "common_areas"]),
    proofs: z.array(proofSchema),
  })
  .refine(({ state, reason }) => (state === "to_check") === (reason !== null))
  .refine(
    ({ subject, state, detail }) =>
      state === "to_check" || (DETAILS[subject]?.[state].includes(detail) ?? true),
  )
  .refine(({ reason, proofs }) => proofCountIsValid(reason, proofs.length));

export type StoredFinding = z.infer<typeof findingSchema>;
export type StoredFindingProof = StoredFinding["proofs"][number];
export type FindingReason = (typeof REASONS)[number];

/** La preuve vient de l'annonce de la vente, pas d'une pièce. */
export const isFromListing = ({ page }: StoredFindingProof): boolean => page === null;

/** Les constats valides, un par sujet, dans l'ordre de la fiche ; un constat d'une autre forme est ignoré. */
export function storedFindings(value: unknown): StoredFinding[] {
  const valid = (Array.isArray(value) ? value : []).flatMap((item) => {
    const { data } = findingSchema.safeParse(item);
    return data ? [data] : [];
  });
  return FINDING_SUBJECTS.flatMap(
    (subject) => valid.find((item) => item.subject === subject) ?? [],
  );
}
