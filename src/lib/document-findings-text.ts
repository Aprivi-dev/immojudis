import { normalizeText } from "@/lib/analysis-text";
import { readableDocumentLabel } from "@/lib/document-file-name";
import type {
  DocumentFinding,
  DocumentFindingProof,
  FindingState,
  FindingSubject,
} from "@/lib/document-findings";
import {
  isFromListing,
  type FindingReason,
  type StoredFinding,
  type StoredFindingProof,
} from "@/lib/document-findings-stored";
import { documentPageHref } from "@/lib/document-reading";
import { safeExternalHttpUrl } from "@/lib/external-url";
import { formatDate } from "@/lib/format/dates";
import { upperFirst } from "@/lib/format/text";
import { keepPunctuation } from "@/lib/format/typography";

/**
 * Les phrases de « Relevé dans l’annonce et les pièces » et l'ancienneté d'une pièce. Calculées par le serveur :
 * elles dépendent du jour, et un texte daté dans une page préparée d'avance ne se réhydrate pas.
 */

type Wording = {
  label: string;
  /** La phrase entière d'un constat ; `source` : « le document », « l’annonce » ; `cited` : « (plaques, garage) » ou vide. */
  present: (finding: StoredFinding, source: string, cited: string) => string;
  /** Sans le nom du sujet : ce que dit la pièce qui écarte le sujet ; `date` : la sienne. */
  absent: (finding: StoredFinding, date: string | null) => string;
  /** Le sujet n'est écarté que par l'annonce : il reste à vérifier, `ask` dit auprès de quoi. */
  listingOnly: (finding: StoredFinding) => string;
  ask: string;
};

const OCCUPATION: Record<string, string> = {
  rented: "loué",
  owner: "occupé par son propriétaire",
};

const CONDOMINIUM: Record<string, string> = {
  building_arrears: "des impayés de l’immeuble",
  lot_arrears: "des charges dues pour le lot",
  procedure: "une procédure",
  administrator: "un administrateur provisoire",
  works_voted: "des travaux votés",
};

const ASK_DIAGNOSTIC = "Demandez le diagnostic.";
const ASK_REPORT = "Demandez le procès-verbal descriptif.";

const installation = (label: string): Wording => ({
  label,
  present: (_, source, cited) => `${label} : anomalies signalées par ${source}${cited}`,
  absent: () => "selon le document, pas d’anomalie sur ce qui a été contrôlé",
  listingOnly: () => "seule l’annonce écarte une anomalie",
  ask: ASK_DIAGNOSTIC,
});

const WORDINGS: Record<FindingSubject, Wording> = {
  amiante: {
    label: "Amiante",
    present: (_, source, cited) => `Amiante : signalé par ${source}${cited}`,
    absent: () => "selon le document, il n’en a pas été repéré",
    listingOnly: () => "seule l’annonce l’écarte",
    ask: ASK_DIAGNOSTIC,
  },
  plomb: {
    label: "Plomb",
    present: (_, source, cited) => `Plomb : signalé par ${source}${cited}`,
    absent: () => "selon le document, il n’en a pas été mesuré au-dessus du seuil",
    listingOnly: () => "seule l’annonce l’écarte",
    ask: ASK_DIAGNOSTIC,
  },
  termites: {
    label: "Termites",
    // Une pièce qui écarte les termites ne dit rien de la mérule : elle n'est nommée que signalée.
    present: (_, source, cited) => `Termites ou mérule : signalés par ${source}${cited}`,
    absent: () => "selon le document, il n’en a pas été repéré, à sa date",
    listingOnly: () => "seule l’annonce les écarte",
    ask: ASK_DIAGNOSTIC,
  },
  electricite: installation("Électricité"),
  gaz: installation("Gaz"),
  assainissement: {
    label: "Assainissement",
    present: (_, source, cited) =>
      `Assainissement : non-conformité ou défaut signalé par ${source}${cited}`,
    absent: () => "selon le document, pas de non-conformité, à sa date",
    listingOnly: () => "seule l’annonce écarte une non-conformité",
    ask: ASK_DIAGNOSTIC,
  },
  dpe: {
    label: "DPE",
    present: ({ detail }, source) => `DPE : classe ${detail} écrite dans ${source}`,
    absent: ({ detail, proofs: [proof] }) =>
      `classe ${detail} écrite dans ${sourceOf(proof)}, ni F ni G`,
    listingOnly: ({ detail }) => `classe ${detail} écrite dans l’annonce seulement`,
    ask: "Demandez le DPE.",
  },
  desordres: {
    label: "Désordres",
    present: (_, source, cited) => `Désordres : signalés par ${source}${cited}`,
    absent: () => "le document décrit un état correct ou sans désordre",
    listingOnly: () => "seule l’annonce les écarte",
    ask: ASK_REPORT,
  },
  servitude: {
    label: "Servitude",
    present: ({ detail }, source, cited) => {
      if (detail === "burden") return `Servitude : signalée par ${source}${cited}`;
      return detail === "benefit"
        ? `Servitude au profit du bien : citée par ${source}${cited}`
        : `Servitude : citée par ${source}${cited}, son sens est à lire dans le texte`;
    },
    absent: () => "le document dit ne pas en connaître",
    listingOnly: () => "seule l’annonce l’écarte",
    ask: "Demandez le cahier des conditions de vente.",
  },
  occupation: {
    label: "Occupation",
    present: ({ detail }, source) =>
      detail === "without_title"
        ? `Occupation : ${source} écrit que le bien est occupé sans droit ni titre`
        : `Occupation : selon ${source}, le bien est ${OCCUPATION[detail ?? ""] ?? "occupé"}`,
    absent: ({ detail, proofs: [proof] }, date) => {
      if (!date) return "selon un document dont la date n’a pas été lue, le bien n’est pas occupé";
      // Le détail vient de la première preuve : « libre » écrit par l'annonce n'est pas prêté à la pièce.
      const isFree = detail === "free" && !isFromListing(proof);
      return `selon le document daté du ${date}, le bien ${isFree ? "est libre" : "n’est pas occupé"}`;
    },
    listingOnly: () => "seule l’annonce dit que le bien n’est pas occupé",
    ask: ASK_REPORT,
  },
  copropriete: {
    label: "Copropriété",
    present: ({ detail }, source) =>
      `Copropriété : ${source} signale ${CONDOMINIUM[detail ?? ""] ?? "un impayé, une procédure ou des travaux votés"}`,
    absent: () =>
      "le document écarte un impayé, une procédure ou des travaux votés, peut-être pas les trois",
    listingOnly: () => "seule l’annonce écarte un impayé, une procédure ou des travaux votés",
    ask: "Demandez les documents de la copropriété.",
  },
  peril: {
    label: "Péril ou insalubrité",
    present: (_, source, cited) => `Péril ou insalubrité : arrêté signalé par ${source}${cited}`,
    absent: () => "selon le document, pas d’arrêté en vigueur",
    listingOnly: () => "seule l’annonce écarte un arrêté",
    ask: "Demandez à la mairie.",
  },
  inondation: {
    label: "Inondation",
    present: (_, source, cited) =>
      `Inondation : ${source} signale une zone à risque ou une inondation passée${cited}`,
    absent: () => "selon le document, le bien n’est pas en zone inondable, à sa date",
    listingOnly: () => "seule l’annonce écarte une zone inondable",
    ask: "Demandez l’état des risques.",
  },
};

const sourceOf = (proof: StoredFindingProof | undefined) =>
  proof && isFromListing(proof) ? "l’annonce" : "le document";

const REASONS: Record<FindingReason, (finding: StoredFinding, source: string) => string> = {
  not_visited: () => "des parties n’ont pas été visitées ou contrôlées",
  pending: () => "une analyse ou une réponse est attendue",
  no_conclusion: (_, source) => `${source} ne conclut pas`,
  doubt: (_, source) => `${source} laisse un doute`,
  contradiction: ({ proofs }) => {
    const listed = proofs.filter(isFromListing).length;
    if (!listed) return "deux passages des pièces ne disent pas la même chose";
    return listed === proofs.length
      ? "deux passages de l’annonce ne disent pas la même chose"
      : "l’annonce et un document ne disent pas la même chose";
  },
  partial_reading: () => "notre lecture est incomplète sur ce sujet",
  announced: () => "un document est annoncé, son résultat n’est pas dans les pièces lues",
  lot_unclear: (_, source) => `${source} ne dit pas clairement quel lot est concerné`,
  other_building: ({ proofs: [proof] }) =>
    `${isFromListing(proof) ? "l’annonce" : "la pièce"} parle d’un autre bâtiment de la copropriété`,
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

/** Quand une pièce qui écarte le sujet ne suffit plus : après tant de mois, ou pour une pièce d'avant un changement de règle. */
const AGE_LIMITS: Partial<
  Record<FindingSubject, { months: number; validity?: string } | { before: string }>
> = {
  termites: { months: 6 },
  inondation: { months: 6 },
  gaz: { months: 36 },
  electricite: { months: 36 },
  assainissement: {
    months: 36,
    validity: "valable 3 ans, 10 ans pour un raccordement au réseau public",
  },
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

/** « plus de 6 mois avant la vente », ou `null` pour une pièce assez récente. */
function ageText(subject: FindingSubject, day: string, { saleDay, today }: FindingDays) {
  const limit = AGE_LIMITS[subject];
  if (!limit) return null;
  if ("before" in limit) return day < limit.before ? `avant le ${formatDate(limit.before)}` : null;
  if (addMonths(day, limit.months) >= (saleDay ?? today)) return null;
  const age = limit.months % 12 ? `${limit.months} mois` : `${limit.months / 12} ans`;
  return saleDay ? `plus de ${age} avant la vente` : `il y a plus de ${age}`;
}

function askForNewer(subject: FindingSubject): string {
  const limit = AGE_LIMITS[subject];
  const validity = limit && "validity" in limit ? ` (${limit.validity})` : "";
  return `Demandez s’il en existe un plus récent${validity}.`;
}

/** Le calcul d'un logement chauffé à l'électricité a changé au 1er janvier 2026, puis au 1er janvier 2027. */
const ENERGY_RULE_CHANGE = "2027-01-01";
const ENERGY_NOTE =
  "Classe écrite à cette date. Elle a pu changer depuis si le logement est chauffé à l’électricité.";

const OCCUPATION_NOTE = "Vérifiez-le avant d’enchérir.";

// --- constat affiché --------------------------------------------------------------------------------------------

export function shownFinding(finding: StoredFinding, days: FindingDays): DocumentFinding {
  return {
    subject: finding.subject,
    proofs: finding.proofs.map(shownProof),
    ...verdict(finding, days),
  };
}

function verdict(
  finding: StoredFinding,
  days: FindingDays,
): Pick<DocumentFinding, "state" | "title" | "note"> {
  const { subject, state, reason, proofs } = finding;
  const { label, present, absent, listingOnly, ask } = WORDINGS[subject];
  const said = (shownState: FindingState, title: string, note: string | null) => ({
    state: shownState,
    title: keepPunctuation(title),
    note: note && keepPunctuation(note),
  });
  // La première preuve porte l'état et le détail.
  const source = sourceOf(proofs[0]);

  if (reason) {
    const details = reason === "contradiction" ? "" : citedDetails(finding);
    return said(state, `${label} : ${REASONS[reason](finding, source)}${details}`, null);
  }
  // Une pièce plus récente, quand il y en a deux, dit l'âge du résultat.
  const day = proofs.reduce<string | null>(
    (latest, { document_date: date }) => (date && date > (latest ?? "") ? date : latest),
    null,
  );
  const energyNote = subject === "dpe" && day && day < ENERGY_RULE_CHANGE ? ENERGY_NOTE : null;
  if (state === "present")
    return said(state, present(finding, source, citedDetails(finding)), energyNote);

  const where = inBrackets([commonAreas(finding.scope)]);
  const piece = proofs.find((proof) => !isFromListing(proof));
  if (!piece) return said("to_check", `${label} : ${listingOnly(finding)}${where}`, ask);

  const result = `${absent(finding, piece.document_date && formatDate(piece.document_date))}${where}`;
  const age = day && ageText(subject, day, days);
  if (age)
    return said(
      "to_check",
      `${label} : ce document date du ${formatDate(day)}, ${age}`,
      `${upperFirst(result)}. ${askForNewer(subject)}`,
    );
  return said(
    state,
    `${label} : ${result}`,
    subject === "occupation" ? OCCUPATION_NOTE : energyNote,
  );
}

function shownProof(proof: StoredFindingProof): DocumentFindingProof {
  const { document_type: documentType, document_date: date, page } = proof;
  if (page === null)
    return { quote: proof.quote, label: "Annonce de la vente", documentType, page, href: null };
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
