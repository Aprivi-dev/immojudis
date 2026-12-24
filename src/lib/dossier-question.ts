/**
 * « Interroger le dossier » : une question libre sur les pièces d'une vente, une réponse qui cite la
 * page. Ce module tient ce qui se prépare sans appeler de modèle : les types de la réponse, la
 * lecture des pièces enregistrées et le choix des pages envoyées quand le dossier dépasse la taille
 * admise. Le contrôle de la réponse du modèle est côté serveur (`groundDossierAnswer`,
 * `dossier-question.server.ts`).
 *
 * Module pur, sans import serveur : la fiche en importe les types et les limites.
 */

/** Longueur d'une question : assez pour une phrase précise, trop court pour y glisser un texte entier. */
const DOSSIER_QUESTION_MIN_CHARS = 8;
export const DOSSIER_QUESTION_MAX_CHARS = 400;

/**
 * Taille du texte des pièces envoyé avec une question (caractères). Un dossier médian tient en entier ;
 * au-delà, les pages les plus proches de la question sont retenues (`selectDossierPages`).
 */
const DOSSIER_CONTEXT_MAX_CHARS = 150_000;
/** Une page plus longue (tableau numérisé, annexe) est coupée : elle ne chasse pas les autres. */
const DOSSIER_PAGE_MAX_CHARS = 6_000;
/** En dessous, une page numérisée n'est que du bruit (même seuil que la lecture des pièces). */
const DOSSIER_PAGE_MIN_CHARS = 40;
export const DOSSIER_ANSWER_MAX_CHARS = 1_200;
export const DOSSIER_QUOTE_MIN_CHARS = 15;
export const DOSSIER_QUOTE_MAX_CHARS = 400;
export const DOSSIER_MAX_CITATIONS = 4;

/** Nom d'une pièce qui n'en a pas, ou dont le filtre des noms de particuliers n'a rien laissé. */
export const DOSSIER_DOCUMENT_DEFAULT_LABEL = "Pièce du dossier";

export type DossierPage = { page: number; text: string };

export type DossierDocument = {
  /** Rang de la pièce dans le dossier, à partir de 1 : « D1 », « D2 »… dans la demande au modèle. */
  index: number;
  label: string;
  url: string | null;
  documentType: string;
  pages: DossierPage[];
};

export type DossierCitation = {
  quote: string;
  page: number;
  document: { label: string; url: string | null; documentType: string };
};

/** Ce que la fiche sait avant toute question : la zone de saisie s'affiche-t-elle ? */
export type DossierQuestionAvailability =
  | { access: "teaser" }
  | {
      access: "full";
      /** Faux : la lecture par IA n'est pas en service, ou cette vente n'a aucune pièce lisible. */
      available: boolean;
      documentCount: number;
    };

export type DossierAnswer = {
  /**
   * `answered` : la réponse s'appuie sur au moins un passage vérifié. `unverified` : le modèle a
   * répondu mais aucun extrait n'a été retrouvé mot pour mot. `not_found` : les pièces ne le disent pas.
   */
  status: "answered" | "unverified" | "not_found";
  answer: string;
  citations: DossierCitation[];
  /** Le dossier dépassait la taille admise : seules les pages les plus proches de la question ont été lues. */
  partial: boolean;
};

/** Ce que le modèle rend (schéma imposé à la sortie) avant tout contrôle. */
export type RawDossierAnswer = {
  found: boolean;
  answer: string;
  citations: { document: string; page: number; quote: string }[];
};

/**
 * Moitié de paire de substitution isolée : la chaîne n'est pas de l'Unicode bien formé. Équivaut à
 * `!String.prototype.isWellFormed()`, absent de Firefox 111 à 118, que le site vise encore (la
 * fonction tourne aussi dans le navigateur).
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * Question nettoyée (espaces), ou `null` quand elle est trop courte, trop longue, ou mal formée en
 * Unicode (le fournisseur la refuserait, et ce refus resterait compté).
 */
export function normalizeDossierQuestion(value: unknown): string | null {
  if (typeof value !== "string" || LONE_SURROGATE.test(value)) return null;
  const question = value.replace(/\s+/g, " ").trim();
  if (question.length < DOSSIER_QUESTION_MIN_CHARS || question.length > DOSSIER_QUESTION_MAX_CHARS)
    return null;
  return question;
}

function httpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/**
 * Pièces lisibles d'un texte de dossier tel que la collecte l'enregistre (`auction_extractions`,
 * `provider = 'pdf_text'`) : une liste de pièces, chacune avec ses pages. Même lecture que la
 * collecte (`documents_from_manifest`) : pages numérotées à partir de 1, d'au moins 40 caractères,
 * pièces numérotées dans l'ordre parmi celles qui ont au moins une page.
 */
export function dossierDocumentsFromManifest(manifest: unknown): DossierDocument[] {
  if (!Array.isArray(manifest)) return [];
  const documents: DossierDocument[] = [];
  for (const item of manifest) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const pages = new Map<number, string>();
    for (const entry of Array.isArray(raw.pages) ? raw.pages : []) {
      if (!entry || typeof entry !== "object") continue;
      const page = Number((entry as Record<string, unknown>).page);
      const text = cleanText((entry as Record<string, unknown>).text);
      if (Number.isInteger(page) && page > 0 && text.length >= DOSSIER_PAGE_MIN_CHARS)
        pages.set(page, text.slice(0, DOSSIER_PAGE_MAX_CHARS));
    }
    if (!pages.size) continue;
    documents.push({
      index: documents.length + 1,
      label: cleanText(raw.label).slice(0, 160) || DOSSIER_DOCUMENT_DEFAULT_LABEL,
      url: httpUrl(raw.url),
      documentType: cleanText(raw.document_type ?? raw.type).slice(0, 60) || "autre",
      pages: [...pages.entries()]
        .sort(([left], [right]) => left - right)
        .map(([page, text]) => ({ page, text })),
    });
  }
  return documents;
}

const STOP_WORDS = new Set(
  "alors aucun aussi autre avec avoir bien cela cette comme dans dois donc elle elles entre est-ce etre faire faut ils leur leurs mais meme moins nous pour pourquoi quand que quel quelle quelles quels qui quoi sans sera sont sous suis sur tous tout toute toutes tres une vente vendu bien bien-la vous votre avant apres depuis peut dois-je y-a-t-il est-il"
    .split(" ")
    .filter(Boolean),
);

/** Minuscules sans accents : « Carrez » et « carrez », « occupé » et « occupe » se rejoignent. */
function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/**
 * Mots d'une question qui servent à choisir les pages : sans accents, sans mots vides, ramenés à
 * leurs six premières lettres pour que « locataire », « locataires » et « location » se rejoignent.
 */
export function dossierQuestionTerms(question: string): string[] {
  const terms = new Set<string>();
  for (const word of fold(question).split(/[^a-z0-9]+/)) {
    if (word.length < 4 || STOP_WORDS.has(word)) continue;
    terms.add(word.slice(0, 6));
  }
  return [...terms];
}

/** Pièces qui répondent le plus souvent aux questions d'un acheteur : départagent deux pages égales. */
const DOCUMENT_TYPE_WEIGHT: Record<string, number> = {
  pv_huissier: 3,
  cahier_conditions_vente: 3,
  conditions_vente: 3,
  bail: 3,
  diagnostics_techniques: 2,
  copropriete: 2,
  procedure_saisie: 1,
  titre_propriete: 1,
};

/**
 * Pages envoyées au modèle. Un dossier qui tient dans `maxChars` part en entier (`partial` faux).
 * Sinon chaque page reçoit une note : nombre de mots de la question qu'elle contient (compté une
 * fois par mot), puis le poids de sa pièce ; les mieux notées sont gardées jusqu'à `maxChars`, et la
 * première page de chaque pièce reste (elle dit de quelle pièce il s'agit). L'ordre des pièces et
 * des pages est celui du dossier.
 */
export function selectDossierPages(
  documents: readonly DossierDocument[],
  question: string,
  maxChars: number = DOSSIER_CONTEXT_MAX_CHARS,
): { documents: DossierDocument[]; partial: boolean } {
  const total = documents.reduce(
    (sum, document) => sum + document.pages.reduce((chars, page) => chars + page.text.length, 0),
    0,
  );
  if (total <= maxChars) return { documents: [...documents], partial: false };

  const terms = dossierQuestionTerms(question);
  const candidates = documents.flatMap((document) =>
    document.pages.map((page, position) => {
      const folded = fold(page.text);
      const hits = terms.reduce((count, term) => count + (folded.includes(term) ? 1 : 0), 0);
      return {
        document,
        page,
        first: position === 0,
        score: hits * 10 + (DOCUMENT_TYPE_WEIGHT[document.documentType] ?? 0),
      };
    }),
  );
  // Tri stable : à note égale, l'ordre du dossier.
  const ranked = [...candidates].sort(
    (left, right) => Number(right.first) - Number(left.first) || right.score - left.score,
  );
  const kept = new Set<(typeof candidates)[number]>();
  let used = 0;
  for (const candidate of ranked) {
    if (used + candidate.page.text.length > maxChars) continue;
    kept.add(candidate);
    used += candidate.page.text.length;
  }
  const selected = documents
    .map((document) => ({
      ...document,
      pages: candidates
        .filter((candidate) => candidate.document === document && kept.has(candidate))
        .map((candidate) => candidate.page),
    }))
    .filter((document) => document.pages.length > 0);
  return { documents: selected, partial: true };
}

function escapeTag(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Valeur d'un attribut de balise : un guillemet y fermerait l'attribut. */
function escapeAttribute(text: string): string {
  return escapeTag(text).replace(/"/g, "'");
}

/** Les pièces entre balises, telles que le modèle les lit : `<document ref="D1">` puis ses pages. */
export function dossierDocumentsPrompt(documents: readonly DossierDocument[]): string {
  return documents
    .map(
      (document) =>
        `<document ref="D${document.index}" titre="${escapeAttribute(document.label)}" type="${escapeAttribute(document.documentType)}">\n${document.pages
          .map((page) => `<page numero="${page.page}">\n${escapeTag(page.text)}\n</page>`)
          .join("\n")}\n</document>`,
    )
    .join("\n");
}

/** Réponse affichée quand les pièces ne disent pas, ou que la réponse du modèle ne peut pas être montrée. */
export const DOSSIER_NOT_FOUND_ANSWER =
  "Les pièces publiées avec cette vente ne permettent pas de répondre à cette question.";
