import { normalizeText } from "@/lib/analysis-text";
import { readableDocumentLabel } from "@/lib/document-file-name";
import type {
  DocumentFinding,
  DocumentFindingProof,
  FindingSubject,
} from "@/lib/document-findings";
import type {
  FindingReason,
  StoredFinding,
  StoredFindingProof,
} from "@/lib/document-findings-stored";
import { documentPageHref } from "@/lib/document-reading";
import { safeExternalHttpUrl } from "@/lib/external-url";
import { formatDate } from "@/lib/format/dates";
import { upperFirst } from "@/lib/format/text";

/**
 * Les phrases de « Relevé dans les pièces » et l'ancienneté d'une pièce. Calculées par le serveur : elles dépendent
 * du jour, et un texte daté dans une page préparée d'avance ne se réhydrate pas.
 */

type Wording = {
  label: string;
  /** La phrase d'un constat ; `cited` : « (plaques, garage) », ou vide. */
  present: (finding: StoredFinding, cited: string) => string;
  /** Ce que dit la pièce quand elle n'a rien trouvé, sans le nom du sujet. */
  absent: (finding: StoredFinding, date: string | null) => string;
};

const OCCUPATION: Record<string, string> = {
  rented: "loué",
  owner: "occupé par son propriétaire",
  without_title: "occupé sans droit ni titre",
};

const CONDOMINIUM: Record<string, string> = {
  building_arrears: "des impayés de l’immeuble",
  lot_arrears: "des charges dues pour le lot",
  procedure: "une procédure",
  administrator: "un administrateur provisoire",
  works_voted: "des travaux votés",
};

const WORDINGS: Record<FindingSubject, Wording> = {
  amiante: {
    label: "Amiante",
    present: (_, cited) => `Amiante relevé${cited}`,
    absent: () => "le document n’en a pas repéré dans les parties visitées",
  },
  plomb: {
    label: "Plomb",
    present: (_, cited) => `Plomb relevé${cited}`,
    absent: () => "le document n’en a pas mesuré au-dessus du seuil dans les parties visitées",
  },
  termites: {
    label: "Termites",
    present: (_, cited) => `Traces de termites ou de mérule relevées${cited}`,
    absent: () => "le document n’en a pas repéré dans les parties visitées, à sa date",
  },
  electricite: {
    label: "Électricité",
    present: (_, cited) => `Électricité : anomalies relevées${cited}`,
    absent: () => "le document ne relève pas d’anomalie sur ce qui a été contrôlé",
  },
  gaz: {
    label: "Gaz",
    present: (_, cited) => `Gaz : anomalies relevées${cited}`,
    absent: () => "le document ne relève pas d’anomalie sur ce qui a été contrôlé",
  },
  assainissement: {
    label: "Assainissement",
    present: (_, cited) => `Assainissement : non-conformité ou défaut relevé${cited}`,
    absent: () => "le document ne relève pas de non-conformité, à sa date",
  },
  dpe: {
    label: "DPE",
    present: ({ detail }) => `DPE : classe ${detail} écrite dans le document`,
    absent: ({ detail }) => `classe ${detail} écrite dans le document, ni F ni G`,
  },
  desordres: {
    label: "Désordres",
    present: (_, cited) => `Désordres décrits${cited}`,
    absent: () => "le document dit ne pas en avoir constaté",
  },
  servitude: {
    label: "Servitude",
    present: ({ detail }, cited) =>
      detail === "benefit"
        ? `Droit cité au profit du bien${cited}`
        : `Servitude citée pour ce bien${cited}`,
    absent: () => "le document dit ne pas en connaître",
  },
  occupation: {
    label: "Occupation",
    present: ({ detail }) =>
      `Occupation : selon le document, le bien est ${OCCUPATION[detail ?? ""] ?? "occupé"}`,
    // « Libre » n'est écrit qu'avec la date à laquelle la pièce le dit.
    absent: ({ detail }, date) =>
      detail === "free" && date
        ? `selon le document, le bien est libre à la date du ${date}`
        : "le document ne relève pas d’occupant",
  },
  copropriete: {
    label: "Copropriété",
    present: ({ detail }) =>
      `Copropriété : le document signale ${CONDOMINIUM[detail ?? ""] ?? "un impayé, une procédure ou des travaux votés"}`,
    absent: () => "le document écarte un impayé, une procédure ou des travaux votés, à sa date",
  },
  peril: {
    label: "Péril ou insalubrité",
    present: (_, cited) => `Péril ou insalubrité : arrêté cité${cited}`,
    absent: () => "le document ne relève pas d’arrêté en vigueur",
  },
  inondation: {
    label: "Inondation",
    present: (_, cited) =>
      `Inondation : le document situe le bien en zone à risque ou décrit une inondation${cited}`,
    absent: () => "le document ne situe pas le bien en zone inondable, à sa date",
  },
};

const REASONS: Record<FindingReason, string> = {
  not_visited: "des parties n’ont pas été visitées ou contrôlées",
  pending: "une analyse ou une réponse est attendue",
  no_conclusion: "le document ne conclut pas",
  doubt: "le document laisse un doute",
  contradiction: "deux documents ne disent pas la même chose",
  partial_reading: "une partie des documents n’a pas pu être lue",
  announced: "un document est annoncé, son résultat n’est pas dans les pièces lues",
  lot_unclear: "le document ne dit pas clairement quel lot est concerné",
  old_document: "le document est ancien",
  other_building: "la pièce parle d’un autre bâtiment de la copropriété",
};

/** Sujets dont la phrase dit déjà tout : l'élément et l'endroit cités n'y sont pas repris. */
const WITHOUT_CITED_DETAILS: ReadonlySet<FindingSubject> = new Set([
  "dpe",
  "occupation",
  "copropriete",
]);

/** Le mot tel que la citation l'écrit ; sans la citation, il n'est pas repris. */
function citedText(text: string | null, quote: string | null): string | null {
  return text && quote && normalizeText(quote).includes(normalizeText(text)) ? text : null;
}

/** « (plaques en fibres-ciment, garage, parties communes) », ou une chaîne vide. */
function citedDetails({ subject, scope, proofs: [proof] }: StoredFinding): string {
  const cited =
    proof && !WITHOUT_CITED_DETAILS.has(subject)
      ? [citedText(proof.element, proof.quote), citedText(proof.place, proof.quote)]
      : [];
  return inBrackets([...cited, commonAreas(scope)]);
}

const commonAreas = (scope: StoredFinding["scope"]) =>
  scope === "common_areas" ? "parties communes" : null;

/** Au milieu d'une phrase : « Plaques ondulées » perd sa majuscule, « PVC » et « C15 » la gardent. */
function midSentence(text: string): string {
  const [firstWord] = text.split(/\s/, 1);
  return /^\p{Lu}(?=.*\p{Ll})\P{Lu}+$/u.test(firstWord)
    ? text.charAt(0).toLocaleLowerCase("fr-FR") + text.slice(1)
    : text;
}

function inBrackets(parts: (string | null)[]): string {
  const distinct = [
    ...new Map(
      parts.flatMap((part) => (part ? [[normalizeText(part), midSentence(part)]] : [])),
    ).values(),
  ];
  return distinct.length ? ` (${distinct.join(", ")})` : "";
}

// --- ancienneté -------------------------------------------------------------------------------------------------

/** `saleDay` : le jour de la vente, s'il est à venir ; sinon l'âge se compte à `today`. Jours « AAAA-MM-JJ ». */
export type FindingDays = { saleDay: string | null; today: string };

/** Quand « rien relevé » ne suffit plus : après tant de mois, ou pour une pièce d'avant un changement de règle. */
const AGE_LIMITS: Partial<Record<FindingSubject, { months: number } | { before: string }>> = {
  termites: { months: 6 },
  inondation: { months: 6 },
  gaz: { months: 36 },
  electricite: { months: 36 },
  assainissement: { months: 36 },
  amiante: { before: "2013-04-01" },
  dpe: { before: "2021-07-01" },
};

/** Même quantième, ou dernier jour du mois quand il n'existe pas. */
function addMonths(day: string, months: number): string {
  const [year, month, date] = day.split("-").map(Number);
  const lastDate = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(date, lastDate)))
    .toISOString()
    .slice(0, 10);
}

/** « plus de 6 mois avant la vente », ou `null` pour une pièce assez récente ou sans date lue. */
function ageText(subject: FindingSubject, day: string | null, { saleDay, today }: FindingDays) {
  const limit = AGE_LIMITS[subject];
  if (!limit || !day) return null;
  if ("before" in limit) return day < limit.before ? `avant le ${formatDate(limit.before)}` : null;
  if (addMonths(day, limit.months) >= (saleDay ?? today)) return null;
  const age = limit.months % 12 ? `${limit.months} mois` : `${limit.months / 12} ans`;
  return saleDay ? `plus de ${age} avant la vente` : `il y a plus de ${age}`;
}

const ASK_FOR_NEWER = "Demandez s’il en existe un plus récent.";

/** Le calcul d'un logement chauffé à l'électricité a changé au 1er janvier 2026, puis au 1er janvier 2027. */
const ENERGY_RULE_CHANGE = "2027-01-01";
const ENERGY_NOTE =
  "Classe écrite à cette date. Elle a pu changer depuis si le logement est chauffé à l’électricité.";

// --- constat affiché --------------------------------------------------------------------------------------------

export function shownFinding(finding: StoredFinding, days: FindingDays): DocumentFinding {
  const { subject, state, reason, proofs } = finding;
  const { label, present, absent } = WORDINGS[subject];
  const shown = { subject, proofs: proofs.map(shownProof) };
  // Une pièce plus récente, quand il y en a deux, dit l'âge du résultat.
  const day = proofs.reduce<string | null>(
    (latest, { document_date: date }) => (date && date > (latest ?? "") ? date : latest),
    null,
  );
  const date = day && formatDate(day);

  if (reason) {
    const details = reason === "contradiction" ? "" : citedDetails(finding);
    return {
      ...shown,
      state,
      title: `${label} : ${REASONS[reason]}${details}`,
      note: reason === "old_document" ? ASK_FOR_NEWER : null,
    };
  }
  const note = subject === "dpe" && day && day < ENERGY_RULE_CHANGE ? ENERGY_NOTE : null;
  if (state === "present")
    return { ...shown, state, title: present(finding, citedDetails(finding)), note };

  const result = `${absent(finding, date)}${inBrackets([commonAreas(finding.scope)])}`;
  const age = ageText(subject, day, days);
  if (!age) return { ...shown, state, title: `${label} : ${result}`, note };
  return {
    ...shown,
    state: "to_check",
    title: `${label} : ce document date du ${date}, ${age}`,
    note: `${upperFirst(result)}. ${ASK_FOR_NEWER}`,
  };
}

function shownProof(proof: StoredFindingProof): DocumentFindingProof {
  const { document_type: documentType, document_date: date, page } = proof;
  const url = safeExternalHttpUrl(proof.document_url);
  const name = readableDocumentLabel(proof.document_label ?? "", url, documentType);
  return {
    quote: proof.quote,
    label: date ? `${name} du ${formatDate(date)}` : `${name}, date non lue`,
    documentType,
    page,
    href: documentPageHref(url, page),
  };
}
