/**
 * « Relevé dans l’annonce et les pièces » : pour treize sujets, ce que les textes d'une vente établissent, tel que
 * la fiche le montre. Les phrases et l'ancienneté sont écrites par le serveur (`document-findings-text.ts`) : ce
 * module, chargé par le navigateur, n'en a que la forme.
 */

/** Les sujets, dans l'ordre où la fiche les montre. */
export const FINDING_SUBJECTS = [
  "occupation",
  "peril",
  "desordres",
  "amiante",
  "plomb",
  "termites",
  "electricite",
  "gaz",
  "assainissement",
  "dpe",
  "copropriete",
  "servitude",
  "inondation",
] as const;

export type FindingSubject = (typeof FINDING_SUBJECTS)[number];

/** L'état d'un sujet ; `absent` : cherché et non trouvé, jamais un silence des pièces. */
export type FindingState = "present" | "to_check" | "absent";

export type DocumentFindingProof = {
  /** `null` : la phrase parle d'une personne, elle n'est pas reprise. */
  quote: string | null;
  /** Le nom de la pièce et sa date, ou « Annonce de la vente ». */
  label: string;
  documentType: string;
  /** `null` : l'annonce de la vente. */
  page: number | null;
  /** La page citée. */
  href: string | null;
};

export type DocumentFinding = {
  subject: FindingSubject;
  state: FindingState;
  title: string;
  note: string | null;
  proofs: DocumentFindingProof[];
};

/** « Procès-verbal descriptif du 5 octobre 2026, page 3 » ; l'annonce n'a pas de page. */
export const proofSource = ({ label, page }: Pick<DocumentFindingProof, "label" | "page">) =>
  page === null ? label : `${label}, page ${page}`;

/** Le titre du groupe et la pastille de chaque ligne. */
export const OPEN_STATE_LABELS = { present: "Signalé", to_check: "À vérifier" } as const;

export const WITHHELD_QUOTE = "Phrase non reprise : elle parle d’une personne.";

/** Ce qui reste à regarder avant la vente : signalé, puis à vérifier. */
export function openFindings(findings: readonly DocumentFinding[]) {
  return (["present", "to_check"] as const).flatMap((state) =>
    findings.flatMap((finding) => (finding.state === state ? [{ ...finding, state }] : [])),
  );
}
