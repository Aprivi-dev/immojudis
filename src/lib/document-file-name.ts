import { knownDocumentTypeLabel } from "@/lib/format/documents";

export const FILE_EXTENSION = String.raw`\.(?:pdf|docx?|odt|rtf|txt|xlsx?|ods|csv|zip|p7m|jpe?g|png|gif|tiff?|webp|heic)`;
/**
 * Un nom de fichier, suivi ou non de paramètres d'adresse et d'une courte mention : « (1,2 Mo) », « [PDF] »,
 * « - 1,2 Mo », « , 3 pages ». Au-delà, c'est une phrase qui cite un fichier.
 */
const FILE_NAME_LABEL = new RegExp(
  String.raw`${FILE_EXTENSION}(?:[?#]\S*)?(?:\s*(?:[([][^)\]]{0,40}[)\]]|[-–—,].{0,20}|\d[\d.,]*\s*(?:[kmg]?[ob]|octets))){0,2}[\s.]*$`,
  "i",
);
/** La fin d'un libellé suffit à y reconnaître un fichier, et borne la durée de la recherche. */
const LABEL_END_LENGTH = 200;
export const GENERIC_DOCUMENT_LABEL = "Pièce jointe";

/**
 * Mots d'un libellé rédigé. Un libellé égal à la fin de l'adresse, sans son extension, reste tel quel s'il
 * n'a que ces mots et des nombres (« Affiche » pour affiche.pdf) ; un seul autre mot peut être un nom.
 */
const DOCUMENT_WORDS =
  /^(?!(?:l|la|le) )(?=.*[a-z])(?:(?:\d+|adjudication|affiches?|amiante|annexes?|annonce|assainissement|assemblee|attestation|avis|bail|cadastr(?:e|al|ale)|cahier|ccv|charges|commissaire|conditions|constat|construire|copropriete|d|de|des|descriptif|description|diagnostics?|documents?|dossier|dpe|du|electricite|erp|et|etat|fiche|gaz|generale|huissier|hypothecaire|jointe|jugement|justice|l|la|le|les|loi carrez|lots?|notaire|orientation|permis|photos?|pieces?|plan de masse|plans?|plomb|plu|proces|propriete|pv|reglement|renseignements|risques|servitudes?|situation|superficie|surface|techniques?|termites?|titre|urbanisme|vente|verbal|visites?)(?: |$))+$/;

/** Texte d'une adresse décodé ; un encodage invalide reste tel quel. */
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Les mots d'un texte, sans accents, casse, ponctuation ni caractères invisibles. */
function plainWords(text: string): string {
  return decoded(text)
    .normalize("NFD")
    .replace(/[\p{Diacritic}\p{Cf}]/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Dernier segment du chemin d'une adresse, décodé (« PV_NOM.pdf » dans « …/pieces/PV_NOM.pdf?v=2 »). */
function lastUrlSegment(url: unknown): string {
  if (typeof url !== "string") return "";
  return decoded(url.split(/[?#]/, 1)[0].split("/").filter(Boolean).at(-1) ?? "");
}

/** Les mots d'un nom de fichier sans son extension ni le numéro d'une copie (« PV (1).pdf »). */
function fileWords(name: string): string {
  return plainWords(
    name.replace(new RegExp(`${FILE_EXTENSION}$`, "i"), "").replace(/\(\d{1,3}\)\s?$/, ""),
  );
}

/** Vrai quand le libellé d'une pièce n'est que le nom de son fichier, avec ou sans extension. */
export function isFileNameLabel(label: string, url: unknown): boolean {
  const text = label.replace(/\p{Cf}/gu, "").trim();
  if (FILE_NAME_LABEL.test(text.slice(-LABEL_END_LENGTH))) return true;
  const segment = lastUrlSegment(url);
  const words = fileWords(text);
  // Des signes seuls n'ont pas de mots : le texte brut sert de comparaison.
  if (!words) return text !== "" && text === segment;
  return words === fileWords(segment) && !DOCUMENT_WORDS.test(words);
}

/**
 * Types que des mots sûrs d'un nom de fichier désignent, pour nommer la pièce ; `DOCUMENT_KINDS` range les
 * pièces par famille pour les analyses, avec des mots plus larges. Le premier mot
 * trouvé l'emporte : « PV de constat annexé au cahier des charges » est un procès-verbal.
 */
const TYPE_WORDS: ReadonlyArray<readonly [type: string, words: RegExp]> = [
  ["cahier_conditions_vente", /\bcahier (?:des? )?(?:conditions|charges)\b|\bccv\b/],
  ["conditions_vente", /\bconditions (?:de )?(?:la )?vente\b/],
  [
    "copropriete",
    /\bcopropriete\b|\bpv (?:d )?ag\b|\b(?:(?:pv|proces verbal) )?(?:de l |d )?assemblee generale\b/,
  ],
  ["pv_descriptif", /\b(?:pv|proces verbal) (?:de )?(?:descriptif|description)\b/],
  ["pv_notaire", /\b(?:pv|proces verbal) (?:de |du )?notaire\b/],
  ["pv_huissier", /\b(?:pv|proces verbal) (?:de |d |du )?(?:constat|huissier|commissaire)\b/],
  ["proces_verbal", /\bproces verbal\b/],
  ["diagnostics_techniques", /\b(?:diagnostics?|dpe|amiante|plomb|termites?)\b/],
  ["bail", /\bbail\b/],
  [
    "cadastre",
    /\b(?:cadastre|cadastral|cadastrale|parcelles?|plans? (?:de )?(?:masse|situation))\b/,
  ],
  ["titre_propriete", /\btitre (?:de )?propriete\b/],
  [
    "urbanisme",
    /\bd?urbanisme\b|\bplu\b|\bpermis (?:de |d )?(?:construire|amenager)\b|\bservitudes?\b/,
  ],
];

function typeFromWords(words: string): string | null {
  let first: { type: string; index: number } | null = null;
  for (const [type, pattern] of TYPE_WORDS) {
    const index = words.search(pattern);
    if (index >= 0 && (!first || index < first.index)) first = { type, index };
  }
  return first?.type ?? null;
}

/** Une pièce au nom proche qui n'est pas le PV descriptif : assemblée, adjudication, carence, division du lot. */
const OTHER_REPORT =
  /(?:pv|proces verb(?:al|aux))\d* (?:de l |de la |de |des |d |du )?(?:ag[oe]?a?\b|assemblees?\b|adjudication|carence)|descriptifs? de division/;

/** Un acte de procédure ou une visite, même confiés à l'auteur du PV descriptif. */
const OTHER_PIECE = /commandement|signification|assignation|denonciation|sommation|visites?/;

/**
 * Les mots qui rangent une pièce dans une des grandes familles d'un dossier. L'état du dossier d'un pilote et
 * l'inventaire de l'agent gardent leurs propres mots.
 */
const DOCUMENT_KINDS = {
  conditions:
    /cahier|ccv|condition(?!n)(?!s? (?:de |d |des |de la )?(?:visites?|paiements?|mise a prix)\b(?! et ))/,
  pv: new RegExp(
    [
      String.raw`\b(?!${OTHER_REPORT.source})(?:pv(?!c\b)|proces verb(?:al|aux)\b|descriptif)`,
      // Un constat sans objet précis, ou l'auteur d'un constat hors de ses actes de procédure et des visites.
      String.raw`^(?:rapport de )?constat\b(?!.*\b(?:amiante|plomb|crep|termites?|risques?|gaz|electri|etat des lieux))`,
      String.raw`^(?!.*\b(?:actes?|${OTHER_PIECE.source})\b).*\b(?:huissier|commissaire)\b`,
    ].join("|"),
  ),
  diagnostics: /diagnosti|dpe|\bges\b|\benergie\b|amiante|\bplomb\b|termite/,
} as const satisfies Record<string, RegExp>;

export type DocumentKind = keyof typeof DOCUMENT_KINDS;

/**
 * Les types qui ne disent pas ce qu'est la pièce : le libellé la range. La collecte donne `pv_notaire` à toute
 * pièce dont l'adresse cite un notaire.
 */
const VAGUE_TYPES = ["pdf", "annonce_vente", "source_listing", "pv_notaire"];

/**
 * Vrai quand une pièce est de cette famille : d'après son type s'il est précis, sinon d'après son libellé.
 * Une pièce de `OTHER_REPORT` ou `OTHER_PIECE` n'est jamais le PV descriptif, quel que soit son type.
 */
export function isDocumentOfKind(document: LabelledDocument, kind: DocumentKind): boolean {
  const words = DOCUMENT_KINDS[kind];
  const label = fileWords(document.label ?? "");
  if (kind === "pv" && !words.test(label) && (OTHER_REPORT.test(label) || OTHER_PIECE.test(label)))
    return false;
  const types = [document.document_type, document.type].filter(
    (type) => type != null && !VAGUE_TYPES.includes(type.toLowerCase()),
  ) as string[];
  const precise = types.filter((type) => knownDocumentTypeLabel(type));
  const labelled = words.test(label);
  if (!precise.length) return labelled || types.some((type) => words.test(fileWords(type)));
  const typeWords = precise.map(fileWords);
  // « PV descriptif et diagnostics » : le libellé nomme la famille du type et une autre.
  const labelNamesType = Object.values(DOCUMENT_KINDS).some(
    (family) => family.test(label) && typeWords.some((type) => family.test(type)),
  );
  return typeWords.some((type) => words.test(type)) || (labelled && labelNamesType);
}

/**
 * Libellé d'une pièce à l'écran ; les analyses lisent celui d'origine. Un nom de fichier laisse la place au nom
 * de son type, connu ou déduit de ses mots (`TYPE_WORDS`), sinon à « Pièce jointe » : aucun mot du fichier
 * n'est recopié. Une pièce sans libellé est nommée de même. Une pièce d'urbanisme rangée au cadastre garde le
 * nom que son fichier lui donne.
 */
export function readableDocumentLabel(label: string, url: unknown, type: unknown): string {
  if (label && !isFileNameLabel(label, url)) return label;
  const named = typeFromWords(plainWords(label));
  // « Document PDF » ne dit rien de la pièce.
  const known = typeof type === "string" && type !== "pdf" ? type : null;
  return (
    (known === "cadastre" && named === "urbanisme" ? null : knownDocumentTypeLabel(known)) ??
    knownDocumentTypeLabel(named) ??
    GENERIC_DOCUMENT_LABEL
  );
}

type LabelledDocument = {
  label?: string | null;
  url?: string | null;
  type?: string | null;
  document_type?: string | null;
};

/** Le type qui dit quelque chose de la pièce : « pdf » laisse la place à l'autre champ. */
const usefulType = ({ type, document_type }: LabelledDocument) =>
  [document_type, type].find((value) => value && value !== "pdf");

const documentName = (document: LabelledDocument) =>
  readableDocumentLabel(document.label ?? "", document.url, usefulType(document));

/** `readableDocumentLabel` d'une pièce du dossier ; `null` si elle n'a pas de libellé. */
export function shownDocumentLabel(document: LabelledDocument): string | null {
  return document.label ? documentName(document) : null;
}

/** Les noms qui remplacent un nom de fichier, hors celui du type déjà connu de la pièce. */
const REPLACED_LABELS = [
  GENERIC_DOCUMENT_LABEL,
  ...TYPE_WORDS.map(([type]) => knownDocumentTypeLabel(type)),
];

/**
 * Les pièces d'une liste affichée : `label`, le nom à l'écran, et `title`, le même numéroté à partir de la
 * deuxième pièce qui porte ce nom de type ou « Pièce jointe ». Un autre libellé, même répété, n'a pas de numéro.
 */
export function shownDocuments<T extends LabelledDocument & { name?: string }>(
  documents: readonly T[],
): Array<T & { label: string; title: string }> {
  const counts = new Map<string, number>();
  return documents.map((document) => {
    const label = documentName({ ...document, label: document.label || document.name });
    const count = (counts.get(label) ?? 0) + 1;
    counts.set(label, count);
    const numbered =
      count > 1 &&
      [...REPLACED_LABELS, knownDocumentTypeLabel(usefulType(document))].includes(label);
    return { ...document, label, title: numbered ? `${label} (${count})` : label };
  });
}
