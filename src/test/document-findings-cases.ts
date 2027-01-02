import { pointsBesideFindings } from "@/lib/document-findings-points";
import { storedFindings } from "@/lib/document-findings-stored";
import { shownFinding, type FindingDays } from "@/lib/document-findings-text";
import { mapDocumentReading, type DocumentReadingResponse } from "@/lib/document-reading";

/** Un dossier inventé : chaque cas de « Relevé dans l’annonce et les pièces », pour les tests et les captures. */

const DIAGNOSTICS = {
  document_index: 1,
  document_type: "diagnostics_techniques",
  document_label: "Dossier de diagnostics techniques",
  document_url: "https://pieces.example.test/diagnostics.pdf",
  document_date: "2026-11-12",
};
const REPORT = {
  document_index: 2,
  document_type: "pv_descriptif",
  document_label: "Procès-verbal descriptif",
  document_url: "https://pieces.example.test/pv-descriptif.pdf",
  document_date: "2026-10-05",
};
const CONDITIONS = {
  document_index: 3,
  document_type: "cahier_conditions_vente",
  document_label: "Cahier des conditions de vente",
  document_url: "https://pieces.example.test/cahier.pdf",
  document_date: null,
};

/** L'annonce de la vente, telle que la collecte l'enregistre. */
export const LISTING = {
  document_index: null,
  document_type: "annonce_vente",
  document_label: null,
  document_url: null,
  document_date: null,
  page: null,
};

export function storedProof(quote: string | null, overrides: Record<string, unknown> = {}) {
  return {
    element: null,
    place: null,
    quote,
    quote_withheld: quote === null,
    page: 4,
    ...DIAGNOSTICS,
    ...overrides,
  };
}

export function storedFindingRow(
  subject: string,
  state: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    subject,
    state,
    reason: null,
    detail: null,
    scope: "property",
    proofs: [storedProof("Extrait de la pièce.")],
    ...overrides,
  };
}

/** La colonne `findings` de ce dossier. */
export const RICH_STORED_FINDINGS = [
  storedFindingRow("amiante", "present", {
    detail: "degraded",
    proofs: [
      storedProof(
        "Plaques ondulées en fibres-ciment, garage : présence d’amiante sur jugement de l’opérateur, matériau dégradé.",
        { element: "Plaques ondulées en fibres-ciment", place: "garage", page: 7 },
      ),
    ],
  }),
  storedFindingRow("plomb", "to_check", {
    reason: "not_visited",
    proofs: [
      storedProof("Les combles n’ont pas pu être visités, faute d’accès.", {
        place: "combles",
        page: 12,
      }),
    ],
  }),
  storedFindingRow("termites", "absent", {
    proofs: [
      storedProof(
        "Il n’a pas été repéré d’indice d’infestation de termites le jour de la visite.",
        {
          page: 18,
          document_date: "2026-02-03",
        },
      ),
    ],
  }),
  storedFindingRow("electricite", "absent", {
    proofs: [storedProof("L’installation intérieure ne comporte aucune anomalie.", { page: 22 })],
  }),
  storedFindingRow("gaz", "to_check", { reason: "announced", proofs: [] }),
  storedFindingRow("assainissement", "to_check", {
    reason: "contradiction",
    proofs: [
      storedProof("L’installation est déclarée non conforme par le service de contrôle.", {
        page: 27,
      }),
      storedProof("Le vendeur déclare l’assainissement conforme.", LISTING),
    ],
  }),
  storedFindingRow("dpe", "present", {
    detail: "F",
    proofs: [storedProof("Logement classé F, 342 kWh/m²/an.", { page: 31 })],
  }),
  storedFindingRow("desordres", "present", {
    detail: "severe",
    proofs: [
      storedProof("Nous constatons des fissures traversantes sur la façade arrière.", {
        ...REPORT,
        element: "fissures traversantes",
        place: "façade arrière",
        page: 5,
      }),
    ],
  }),
  storedFindingRow("servitude", "present", {
    detail: "burden",
    proofs: [
      storedProof("La parcelle est grevée d’un droit de passage au profit du fonds voisin.", {
        ...CONDITIONS,
        element: "droit de passage",
        page: 6,
      }),
    ],
  }),
  storedFindingRow("occupation", "present", {
    detail: "rented",
    proofs: [storedProof(null, { ...REPORT, page: 3 })],
  }),
  storedFindingRow("copropriete", "present", {
    detail: "building_arrears",
    scope: "common_areas",
    proofs: [
      storedProof("Les impayés de la copropriété s’élèvent à 18 400 euros.", {
        document_type: "copropriete",
        document_label: "Procès-verbal d’assemblée générale",
        document_url: "https://pieces.example.test/assemblee.pdf",
        document_date: "2026-06-18",
        page: 2,
      }),
    ],
  }),
  storedFindingRow("peril", "to_check", {
    reason: "other_building",
    proofs: [
      storedProof("Un arrêté de mise en sécurité vise le bâtiment B de la copropriété.", {
        ...CONDITIONS,
        page: 11,
      }),
    ],
  }),
  storedFindingRow("inondation", "present", {
    detail: "blue_zone",
    proofs: [
      storedProof("Le bien est situé en zone bleue du plan de prévention des inondations.", {
        ...LISTING,
        element: "zone bleue",
      }),
    ],
  }),
];

const POINTS = [
  {
    theme: "conditions_vente",
    importance: "alerte",
    title: "Frais de procédure à la charge de l’acheteur",
    explanation: "Ils s’ajoutent au prix d’adjudication.",
    quote: "Les frais de poursuite sont payés par l’adjudicataire en sus du prix.",
    page: 14,
    document_index: 3,
  },
  {
    theme: "diagnostics",
    importance: "info",
    title: "Aucun amiante repéré dans le logement",
    quote: "Liste des matériaux repérés dans le logement : néant.",
    page: 8,
    document_index: 1,
  },
  {
    theme: "etat_travaux",
    importance: "attention",
    title: "Fissures en façade",
    quote: "Nous constatons des fissures traversantes sur la façade arrière.",
    page: 5,
    document_index: 2,
  },
];

export const FINDING_DAYS: FindingDays = { saleDay: "2027-03-10", today: "2027-01-02" };

/** La réponse de la route pour ce dossier, telle que la fiche la reçoit. */
export function richDocumentReading(): Extract<DocumentReadingResponse, { access: "full" }> {
  const findings = storedFindings(RICH_STORED_FINDINGS);
  const reading = mapDocumentReading({
    status: "completed",
    generated_at: "2026-12-20T08:00:00Z",
    points: POINTS,
    documents: [DIAGNOSTICS, REPORT, CONDITIONS].map((piece) => ({
      index: piece.document_index,
      label: piece.document_label,
      url: piece.document_url,
      document_type: piece.document_type,
    })),
  });
  return {
    ...reading,
    points: pointsBesideFindings(reading.points, findings),
    findings: findings.map((finding) => shownFinding(finding, FINDING_DAYS)),
  };
}
