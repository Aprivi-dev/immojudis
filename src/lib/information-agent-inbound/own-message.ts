import "server-only";
import { buildInformationRequestParts } from "../../../emails/information-request";
import { buildThankYouParts } from "../../../emails/information-request-thank-you";
import {
  informationAgentAddressOrigin,
  INFORMATION_AGENT_FOOTER_STRUCTURES,
  INFORMATION_AGENT_FREQUENCY_STATEMENT,
  INFORMATION_AGENT_FREQUENCY_WITH_THANK_YOU_STATEMENT,
  type InformationAgentLegalFooter,
} from "@/lib/information-agent-compliance";
import { INFORMATION_AGENT_SEARCHED_SOURCE_KINDS } from "@/lib/information-agent/contact-resolution";
import { answerMarker } from "@/lib/information-agent-inbound/answer-marker";
import { asksForDataRight } from "@/lib/information-agent-inbound/data-right";
import { htmlToPlainText } from "@/lib/information-agent-inbound/html-text";
import {
  isEmpty,
  QUOTE_HEADER_MAX_LINES,
  QUOTE_LINE_MAX_CHARS,
  quoteHeader,
} from "@/lib/information-agent-inbound/quote-header";
import {
  INFORMATION_AGENT_QUESTIONS,
  informationAgentQuestionText,
  type InformationAgentQuestionKey,
} from "@/lib/information-agent-questions";
import { QUESTION_FIRST_QUESTION_TEXT } from "@/lib/information-agent/question-first-message";
import { INFORMATION_AGENT_AUDIENCE_QUESTION_TEXT } from "@/lib/information-agent/recipient-questions";

/**
 * Retrait de NOTRE message dans une réponse reçue, zone citée comprise.
 *
 * Une réponse cite presque toujours l'email auquel elle répond. Ce texte est le nôtre : il ne prouve rien et ses
 * mots (« reprises sur la fiche », « opposition », l'ancienne mise à prix) ne doivent ni bloquer ni nourrir la
 * lecture. Ce que le professionnel écrit DANS la citation, sous une question par exemple, est au contraire sa
 * réponse, et une demande de ne pas publier écrite là compte comme ailleurs.
 *
 * Règle : seules des phrases ou des lignes entières de notre message sont retirées, jamais un morceau d'une phrase
 * du professionnel. La comparaison porte sur les mots (casse, ponctuation, chevrons et retours à la ligne ignorés),
 * parce que chaque messagerie recoupe le texte cité. Le texte de référence est celui du dossier envoyé et tout ce que
 * le gabarit ajoute autour (origine de l'adresse, dépôt privé, pied légal), rendu par le même code que l'envoi.
 *
 * Si notre message n'est pas reconnu, le texte est rendu tel quel : la lecture coupe alors à l'historique cité,
 * comme pour n'importe quel message (`replyTextForExtraction`).
 */

// --- Mots ------------------------------------------------------------------------------------------------
type Token = { word: string; start: number; end: number };

/** Une adresse web ou email compte pour un seul mot : nos liens changent d'un message à l'autre. */
const URL_WORD = "§url";
const EMAIL_WORD = "§email";
const TOKEN_RE = /(https?:\/\/[^\s<>"]+)|([^\s<>"()[\]:;,]+@[^\s<>"()[\]:;,]+)|[\p{L}\p{N}]+/gu;

export function tokenize(text: string): Token[] {
  return [...text.matchAll(TOKEN_RE)].map((match) => ({
    word: match[1]
      ? URL_WORD
      : match[2]
        ? EMAIL_WORD
        : match[0].normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

// --- Phrases de notre message --------------------------------------------------------------------------------
/** Partie variable d'une phrase du gabarit (nom, référence, date) : quelques mots quelconques. */
const WILDCARD = "zqvariable";
const WILDCARD_MAX_WORDS = 45;
/** En dessous, une phrase est trop courante pour être reconnue seule (« Bien cordialement »). */
const DISTINCTIVE_WORDS = 4;

/**
 * Mot qui peut porter une opposition, un refus de publier, une erreur de destinataire ou un report. Une partie
 * variable ou un bout de phrase qui en contient n'est jamais retiré ; une de nos phrases entières ne l'est qu'à sa
 * place dans la citation (`inPlace`).
 */
export const SIGNAL_WORD_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:(?:${[
    "non|ne|n|pas|jamais|aucune?|sans|stop|cnil|rgpd|faux|fausse",
    // Droit sur ses données : notre message ne parle jamais au « je ».
    "mon|mes|moi|comment|tenez|detenez|demandons|exerc\\p{L}*|procur\\p{L}*|biais|concernant",
    "ia|remove|spam|paix|plus|reste|restent|autre|lieu|clos|close",
  ].join("|")})(?![\p{L}\p{N}])|${[
    // Ne plus être contacté, plainte.
    "oppos|cess|arret|contact|ecri[vr]|sollicit|relanc|plainte|reclam|raye[rz]|tranquill|oubli|desinscri|desabonn",
    "unsubscribe|harcel|importun|intrus|indesirable|abusi|demarch|prospect|demeure",
    // Retirer, ne pas publier.
    "refus|interdi|retrai|retir|supprim|effac|publi|diffus|divulg|communiqu|partag|accord|consen|confident",
    "secret|discre|embargo",
    // Droit sur ses données : origine, articles, limitation, « procéder à ».
    "obten|provenan|source|invoqu|fondement|limit|proced|rectif",
    // Mauvais destinataire.
    "erreur|destinataire|mauvais|confrere|debit|saisi",
    // Vente reportée, annulée ou conclue autrement.
    "report|repouss|annul|renvo|ajourn|decal|suspen|radi|caduc|vendu|solde|mainlevee|desist|differ|abandon",
    "deprogramm|etein|clotur|class|paye|regle|amiable|adjug|remis|avance|surenche|preneur|acquereur|acheteur",
  ].join("|")})`,
  "u",
);

type OwnPhrase = {
  /** Phrase du message envoyé, et non du gabarit qui l'entoure. */
  sent: boolean;
  /** Première phrase reconnaissable du message envoyé : une nouvelle copie de notre message commence. */
  opensCopy: boolean;
  /** Suites de mots fixes, séparées par des parties variables. */
  segments: string[][];
  length: number;
  /** La phrase finit par une partie variable : elle va jusqu'au bout de la ligne. */
  openEnded: boolean;
  question: string | null;
};

const QUESTION_LABELS = new Map<string, string>(
  Object.entries(INFORMATION_AGENT_QUESTIONS).flatMap(([key, { label, question }]) => {
    const ownTexts = [
      QUESTION_FIRST_QUESTION_TEXT,
      ...Object.values(INFORMATION_AGENT_AUDIENCE_QUESTION_TEXT),
    ].flatMap((texts) => texts[key as InformationAgentQuestionKey] ?? []);
    const texts: string[] = [question, ...ownTexts];
    if (key === "sale_date") {
      for (const judicial of [true, false]) {
        for (const venueMissing of [true, false]) {
          texts.push(
            informationAgentQuestionText("sale_date", {
              judicial,
              venueMissing,
              missingDocuments: [],
            }),
          );
        }
      }
    }
    return texts.flatMap((text) =>
      // La ligne entière aussi : une question de plusieurs phrases, citée d'un bloc, reste une question.
      [text, ...sentences(text)].map((part): [string, string] => [wordsKey(part), label]),
    );
  }),
);

function wordsKey(text: string): string {
  return tokenize(text)
    .map((token) => token.word)
    .join(" ");
}

function sentences(line: string): string[] {
  return line.split(/(?<=[.?!;…])\s+/u).filter((part) => part.trim());
}

function ownPhrase(text: string): OwnPhrase | null {
  const segments: string[][] = [[]];
  const words = tokenize(text).map((token) => token.word);
  for (const word of words) {
    if (word === WILDCARD) {
      if (segments.at(-1)!.length) segments.push([]);
    } else {
      segments.at(-1)!.push(word);
    }
  }
  const openEnded = segments.length > 1 && !segments.at(-1)!.length;
  const fixed = segments.filter((segment) => segment.length);
  if (!fixed.length) return null;
  return {
    segments: fixed,
    length: fixed.reduce((total, segment) => total + segment.length, 0),
    opensCopy: false,
    sent: false,
    openEnded,
    question: QUESTION_LABELS.get(words.join(" ")) ?? null,
  };
}

/** Lignes entières d'abord, puis leurs phrases : une ligne citée intacte se retire d'un bloc. */
function phrasesOf(text: string): OwnPhrase[] {
  const phrases = new Map<string, OwnPhrase>();
  for (const line of text.split("\n")) {
    for (const part of [line, ...sentences(line)]) {
      const phrase = ownPhrase(part);
      if (phrase) phrases.set(`${JSON.stringify(phrase.segments)}${phrase.openEnded}`, phrase);
    }
  }
  return [...phrases.values()];
}

type OwnTemplate = { phrases: OwnPhrase[]; occurrences: Map<string, number> };
let ownTemplateCache: OwnTemplate | null = null;

/** Ce que le gabarit ajoute autour du texte du dossier, pour toutes les variantes du pied légal. */
function ownTemplate(): OwnTemplate {
  if (ownTemplateCache) return ownTemplateCache;
  const variants = templateVariants();
  const texts = [
    ...variants.map((legalFooter) => ({ legalFooter, questionFirst: null })),
    // « Question en tête » : seule la phrase du lien change, le pied est le même.
    { legalFooter: variants[0], questionFirst: { asksDocuments: false } },
  ]
    .flatMap((message) => {
      const { text, html } = buildInformationRequestParts({
        subject: "",
        bodyText: "",
        replyTo: "reponse@exemple.test",
        caseReference: WILDCARD,
        contributionUrl: "https://exemple.test/",
        ...message,
      });
      return [text, htmlToPlainText(html)];
    })
    .map((text) => withVariables(text).replaceAll(String(ANY_DAILY_CAP), WILDCARD));
  ownTemplateCache = templateOf(texts, [
    ...[...addressOriginTexts(), ...FORMER_SENTENCES].map(withVariables),
    ...formerFrequencyLines(texts),
  ]);
  return ownTemplateCache;
}

/** Ce que le gabarit du remerciement ajoute autour de son texte (`thank-you-message.ts`). */
let thankYouTemplateCache: OwnTemplate | null = null;
function thankYouTemplate(): OwnTemplate {
  if (thankYouTemplateCache) return thankYouTemplateCache;
  const { text, html } = buildThankYouParts({
    message: { subject: "", bodyText: "", requestSentOn: WILDCARD },
    footer: {
      controllerName: WILDCARD,
      controllerAddress: WILDCARD,
      contactEmail: "contact@exemple.test",
      privacyUrl: "https://exemple.test/",
      optOutUrl: "https://exemple.test/",
    },
  });
  thankYouTemplateCache = templateOf([text, htmlToPlainText(html)].map(withVariables));
  return thankYouTemplateCache;
}

/** `texts` : rendus entiers du gabarit ; `extracts` : phrases reconnues à part, sans compter leurs répétitions. */
function templateOf(texts: string[], extracts: string[] = []): OwnTemplate {
  const occurrences = new Map<string, number>();
  for (const text of texts) {
    for (const [key, count] of sentenceCounts(text)) {
      occurrences.set(key, Math.max(count, occurrences.get(key) ?? 0));
    }
  }
  return { phrases: phrasesOf([...texts, ...extracts].join("\n")), occurrences };
}

/** Hors liens, l'hôte du site est affiché en clair dans une phrase. */
function withVariables(text: string): string {
  return text.replace(/(?<![/@])\bexemple\.test\b/gu, WILDCARD);
}

/** Phrase sans ses liens : « Ne plus être contacté : https://… » et le libellé du bouton sont la même phrase. */
function sentenceKeys(text: string): string[] {
  return text
    .split("\n")
    .flatMap(sentences)
    .map((sentence) => wordsKey(sentence).replaceAll(URL_WORD, "").trim())
    .filter(Boolean);
}

function sentenceCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of sentenceKeys(text)) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

function templateVariants(): InformationAgentLegalFooter[] {
  const base: InformationAgentLegalFooter = {
    controllerName: WILDCARD,
    controllerAddress: WILDCARD,
    contactEmail: "contact@exemple.test",
    saleReference: WILDCARD,
    // Reconnue à part (`addressOriginTexts`) : elle varie par la source, le lien et la date.
    addressOrigin: "",
    aiProvider: { id: WILDCARD, name: WILDCARD, country: WILDCARD },
    privacyUrl: "https://exemple.test/",
    optOutUrl: "https://exemple.test/",
  };
  return [
    { ...base, replyDisplay: "source_lawyer" },
    { ...base, automaticSend: true },
    ...PROFESSIONAL_DISPLAYS.flatMap((replyDisplay) => [
      { ...base, replyDisplay },
      { ...base, automaticSend: true, replyDisplay },
    ]),
    { ...base, thankYouFooterVersion: "annoncé" },
    ...INFORMATION_AGENT_SEARCHED_SOURCE_KINDS.flatMap((automatedSearchSource) =>
      [false, true].map((automaticSend) => ({
        ...base,
        automatedSearch: true,
        automatedSearchSource,
        automaticSend,
      })),
    ),
    ...[1, ANY_DAILY_CAP].flatMap((courtRegistryDailyCap) =>
      [false, true].map((automaticSend) => ({
        ...base,
        courtRegistryDailyCap,
        automaticSend,
        replyDisplay: "court_registry" as const,
      })),
    ),
    ...INFORMATION_AGENT_FOOTER_STRUCTURES.flatMap((structureAddress) => [
      { ...base, structureAddress },
      { ...base, structureAddress, structureOpposition: structureAddress },
    ]),
  ];
}

/** Affichages annoncés à un autre contact que l'avocat ou le greffe. */
const PROFESSIONAL_DISPLAYS = [
  "professional",
  "notary",
  "state_service",
  "judicial_officer",
  "sale_organizer",
] as const;

/** Plafond quotidien d'un greffe, réglable : remplacé par une partie variable. */
const ANY_DAILY_CAP = 7_777;
/** Anciennes phrases du pied, encore citées dans les réponses aux messages déjà envoyés. */
const FORMER_SENTENCES = [
  "L’outil n’écrit qu’à l’avocat dont l’adresse figure dans l’annonce publique de la vente, et ne pose que des questions d’une liste fixe sur les informations absentes de l’annonce.",
  // Jusqu'à `information_request_v17` : sans les dates de visite.
  "Certaines informations d’une réponse par email, pièces jointes comprises (surface, surface du terrain, nombre de pièces, mise à prix, occupation : libre, occupé ou loué), peuvent être reprises sur la fiche telles qu’elles sont écrites, sur décision de cet outil et sans relecture préalable par un membre de l’équipe ; les autres sont vérifiées par un membre de l’équipe avant toute mise à jour de la fiche.",
  "Certaines informations de votre réponse par email, pièces jointes comprises (surface, surface du terrain, nombre de pièces, mise à prix, occupation : libre, occupé ou loué), peuvent être reprises sur la fiche sans relecture préalable, après une analyse par un outil d’IA.",
];

/** Rythme des messages jusqu'à `information_request_v18`, sans le délai après une réponse : [phrase actuelle, ancienne]. */
const FORMER_FREQUENCIES = [
  [
    INFORMATION_AGENT_FREQUENCY_STATEMENT,
    "Nous vous écrivons au plus une fois par période de 30 jours, toutes ventes confondues, et sans relance.",
  ],
  [
    INFORMATION_AGENT_FREQUENCY_WITH_THANK_YOU_STATEMENT,
    "Nous vous envoyons au plus une demande par période de 30 jours, toutes ventes confondues, et sans relance. Si vous y répondez, vous pouvez recevoir en plus, une seule fois, un message automatique de remerciement, sans nouvelle question.",
  ],
] as const;

/** Lignes entières : celle du rythme porte aussi le nom de la vente, variable, qu'une phrase seule ne borne pas. */
function formerFrequencyLines(texts: string[]): string[] {
  const lines = new Set(texts.flatMap((text) => text.split("\n")));
  return FORMER_FREQUENCIES.flatMap(([current, former]) =>
    [...lines]
      .filter((line) => line.includes(current))
      .map((line) => line.replace(current, former)),
  );
}

/** Phrases d'origine de l'adresse, avec et sans lien, nom de source ou date de consultation. */
function addressOriginTexts(): string[] {
  const kinds: Parameters<typeof informationAgentAddressOrigin>[0][] = [
    {},
    ...INFORMATION_AGENT_FOOTER_STRUCTURES.map((structureAddress) => ({ structureAddress })),
    { sourceKind: "admin_entry" },
    { sourceKind: "official_directory" },
    { sourceKind: "firm_website" },
    { sourceKind: "firm_website", matchRule: "firm_site_generic" },
    { sourceKind: "other_listing" },
    { sourceKind: "court_registry_fallback" },
  ];
  return kinds.flatMap((kind) =>
    [WILDCARD, null].flatMap((sourceName) =>
      ["https://exemple.test/", null].flatMap((sourceUrl) =>
        ["2001-02-03T12:00:00.000Z", null].flatMap((observedAt) => {
          const { text } = informationAgentAddressOrigin({
            sourceName,
            sourceUrl,
            observedAt,
            ...kind,
          });
          const origin = text.replace("03/02/2001", WILDCARD);
          return [origin, `Origine : ${origin}`];
        }),
      ),
    ),
  );
}

// --- Reconnaissance dans le texte reçu ---------------------------------------------------------------------
type OwnMatch = {
  from: number;
  to: number;
  question: string | null;
  distinctive: boolean;
  opensCopy: boolean;
  sent: boolean;
};

function indexByFirstWord(phrases: OwnPhrase[]): Map<string, OwnPhrase[]> {
  const index = new Map<string, OwnPhrase[]>();
  for (const phrase of [...phrases].sort((left, right) => right.length - left.length)) {
    const first = phrase.segments[0]![0]!;
    const bucket = index.get(first);
    if (bucket) bucket.push(phrase);
    else index.set(first, [phrase]);
  }
  return index;
}

/** Lit une suite de mots fixes à partir de `at` ; un lien ajouté par la messagerie est sauté. */
function readSegment(tokens: Token[], at: number, segment: string[]): number | null {
  let position = at;
  for (const word of segment) {
    while (tokens[position]?.word !== word) {
      const extra = tokens[position]?.word;
      if (position === at || (extra !== URL_WORD && extra !== EMAIL_WORD)) return null;
      position += 1;
    }
    position += 1;
  }
  return position;
}

function readPhrase(text: string, tokens: Token[], at: number, phrase: OwnPhrase): OwnMatch | null {
  let position = readSegment(tokens, at, phrase.segments[0]!);
  for (const segment of phrase.segments.slice(1)) {
    if (position === null) return null;
    const limit = Math.min(tokens.length, position + WILDCARD_MAX_WORDS);
    let end: number | null = null;
    let start = position;
    for (; start < limit && end === null; start += 1) end = readSegment(tokens, start, segment);
    // Début du morceau fixe retrouvé : la partie variable s'arrête juste avant.
    if (end !== null && !isPlainVariable(text, tokens, position, start - 1)) return null;
    position = end;
  }
  if (position === null) return null;
  if (phrase.openEnded) {
    const variable = position;
    position = openEnd(text, tokens, variable);
    if (!isPlainVariable(text, tokens, variable, position)) return null;
  }
  // Lien ajouté entre parenthèses ou chevrons par la version texte d'un message.
  while (
    tokens[position]?.word === URL_WORD &&
    /^[\s>]*[(<]$/u.test(text.slice(tokens[position - 1]!.end, tokens[position]!.start))
  ) {
    position += 1;
  }
  if (!sentenceBreak(text, tokens, at) || !sentenceBreak(text, tokens, position)) return null;
  return {
    from: at,
    to: position,
    question: phrase.question,
    distinctive: phrase.length >= DISTINCTIVE_WORDS,
    opensCopy: phrase.opensCopy,
    sent: phrase.sent,
  };
}

/** Largeur à partir de laquelle une messagerie recoupe les lignes : le saut de ligne n'est pas de l'auteur. */
const WRAPPED_LINE_MIN_CHARS = 50;

const withoutQuoteMarks = (text: string) => text.replace(/\n[>\s]*/gu, "\n");

/** Une partie variable tient sur une ligne (recoupée ou non par la messagerie) et ne porte aucun signal. */
function isPlainVariable(text: string, tokens: Token[], from: number, to: number): boolean {
  if (to <= from) return true;
  if (tokens.slice(from, to).some(({ word }) => SIGNAL_WORD_RE.test(word))) return false;
  const start = tokens[from - 1]?.end ?? 0;
  const end = tokens[to - 1]!.end;
  if (asksForDataRight(withoutQuoteMarks(text.slice(start, end)))) return false;
  const lines = text.slice(start, end).split("\n");
  if (lines.length === 1) return true;
  const firstLine = text.slice(text.lastIndexOf("\n", start - 1) + 1, start) + lines[0];
  return [firstLine, ...lines.slice(1, -1)].every((line) => line.length >= WRAPPED_LINE_MIN_CHARS);
}

/** Fin d'une partie variable qui termine la phrase : le point ou le bout de la ligne, une coupure tolérée au début. */
function openEnd(text: string, tokens: Token[], from: number): number {
  const limit = Math.min(tokens.length, from + WILDCARD_MAX_WORDS);
  let position = from;
  while (position < limit) {
    const gap = text.slice(tokens[position - 1]!.end, tokens[position]!.start);
    if (/[.?!]\s/u.test(gap) || (position > from && gap.includes("\n"))) break;
    position += 1;
  }
  return position;
}

/**
 * Une phrase ou une ligne commence-t-elle au mot `index` (ou le texte s'arrête-t-il là) ? « : » n'en ouvre une que
 * devant un lien : « … à tout moment : je demande ce retrait » reste une phrase du professionnel.
 */
function sentenceBreak(text: string, tokens: Token[], index: number): boolean {
  const before = tokens[index - 1];
  const after = tokens[index];
  if (!before || !after) return true;
  const gap = text.slice(before.end, after.start);
  const lineStart = text.lastIndexOf("\n", before.start - 1) + 1;
  if (
    LIST_NUMBER_RE.exec(text.slice(lineStart, after.start))?.[0].trim() ===
    text.slice(lineStart, after.start).trim()
  )
    return true;
  return /[\n.?!;…]/u.test(gap) || (gap.includes(":") && after.word === URL_WORD);
}

function findOwnMatches(
  text: string,
  tokens: Token[],
  index: ReturnType<typeof indexByFirstWord>,
): OwnMatch[] {
  const matches: OwnMatch[] = [];
  let position = 0;
  while (position < tokens.length) {
    let found: OwnMatch | null = null;
    for (const phrase of index.get(tokens[position]!.word) ?? []) {
      found = readPhrase(text, tokens, position, phrase);
      if (found) break;
    }
    if (found) matches.push(found);
    position = found ? found.to : position + 1;
  }
  return matches;
}

/** Part des mots du message envoyé qui se retrouvent dans la réponse. */
function coverage(matches: OwnMatch[], tokens: Token[], sent: Token[]): number {
  const received = new Map<string, number>();
  for (const { from, to } of matches) {
    for (const { word } of tokens.slice(from, to)) {
      received.set(word, (received.get(word) ?? 0) + 1);
    }
  }
  let present = 0;
  for (const { word } of sent) {
    const left = received.get(word) ?? 0;
    if (!left) continue;
    received.set(word, left - 1);
    present += 1;
  }
  return sent.length ? present / sent.length : 0;
}
/** Au-delà, notre message est cité en entier ou presque : ce qui s'y ajoute n'est pas de nous. */
const QUOTED_IN_FULL = 0.6;

// --- Lignes ------------------------------------------------------------------------------------------------
type Line = {
  text: string;
  own: boolean;
  /** Question posée sur cette ligne, null si une autre de nos phrases y est, absent sinon. */
  question?: string | null;
  /** Historique d'un tiers glissé entre deux copies de notre message. */
  thirdParty: boolean;
};

const FROM_US_RE = /immojudis|enquete\+/iu;

/** Sans mot ni chiffre : ligne vide, chevrons ou trait de séparation. */
const isBlank = (line: Line) => !/[\p{L}\p{N}]/u.test(line.text);
/**
 * Marque les en-têtes de citation : nôtre s'il nous nomme ou si notre texte le suit ; sinon c'est l'historique d'un
 * tiers, jusqu'à notre prochaine ligne, et rien n'y est une réponse.
 */
function markQuoteHeaders(lines: Line[]): void {
  for (let at = 0; at < lines.length; at += 1) {
    if (lines[at]!.own || isEmpty(lines[at]!)) continue;
    const header = quoteHeader(lines, at);
    if (!header) continue;
    let next = header.end;
    while (next < lines.length && !lines[next]!.own && isBlank(lines[next]!)) next += 1;
    const ours = FROM_US_RE.test(header.sender) || lines[next]?.own === true;
    let end = header.end;
    if (!ours) while (end < lines.length && !startsOurs(lines, end)) end += 1;
    for (const line of lines.slice(at, end)) {
      if (ours) line.own = true;
      else line.thirdParty = true;
    }
    at = end - 1;
  }
}

/** Notre texte, ou l'en-tête qui l'annonce, commence-t-il à cette ligne ? */
function startsOurs(lines: Line[], at: number): boolean {
  if (lines[at]!.own) return true;
  const header = isEmpty(lines[at]!) ? null : quoteHeader(lines, at);
  return header !== null && FROM_US_RE.test(header.sender);
}

/** Suites de `size` mots de notre message : une ligne recoupée au milieu d'une phrase s'y reconnaît. */
function wordRuns(phrases: OwnPhrase[], size: number): Set<string> {
  const runs = new Set<string>();
  for (const { segments } of phrases) {
    for (const segment of segments) {
      for (let at = 0; at + size <= segment.length; at += 1) {
        runs.add(segment.slice(at, at + size).join(" "));
      }
    }
  }
  return runs;
}

function madeOfOwnRuns(line: string, runs: Set<string>): boolean {
  const words = tokenize(line).map((token) => token.word);
  if (words.length < DISTINCTIVE_WORDS) return false;
  if (words.some((word) => SIGNAL_WORD_RE.test(word)) || asksForDataRight(line)) return false;
  for (let at = 0; at + DISTINCTIVE_WORDS <= words.length; at += 1) {
    if (!runs.has(words.slice(at, at + DISTINCTIVE_WORDS).join(" "))) return false;
  }
  return true;
}

/** Numéro devant une question recopiée : « 1. », « 1) », « 1/ ». */
const LIST_NUMBER_RE = /^[>\s]*\(?\d{1,2}\s*[)./°:-]/u;

/** Lignes du texte, sans les mots de nos phrases ; une ligne vidée est « nôtre ». */
function linesWithoutOwnWords(text: string, tokens: Token[], matches: OwnMatch[]): Line[] {
  const lines: Line[] = [];
  let lineStart = 0;
  let matchIndex = 0;
  for (const raw of text.split("\n")) {
    const lineEnd = lineStart + raw.length;
    let kept = "";
    let cursor = lineStart;
    let question: string | null | undefined;
    while (matchIndex < matches.length) {
      const match = matches[matchIndex]!;
      const start = tokens[match.from]!.start;
      const end = tokens[match.to - 1]!.end;
      if (start >= lineEnd) break;
      kept += text.slice(cursor, Math.max(cursor, start));
      cursor = Math.min(lineEnd, end);
      question = match.question;
      if (end > lineEnd) break;
      // La ponctuation qui ferme notre phrase part avec elle.
      cursor += /^[\s).?!:;,…»"'’>–—-]*/u.exec(text.slice(cursor, lineEnd))![0].length;
      matchIndex += 1;
    }
    const touched = cursor > lineStart;
    kept += text.slice(cursor, lineEnd);
    lines.push({
      text: touched ? kept : raw,
      own: touched && !/[\p{L}\p{N}]/u.test(kept.replace(LIST_NUMBER_RE, "")),
      question,
      thirdParty: false,
    });
    lineStart = lineEnd + 1;
  }
  return lines;
}

/**
 * Retire notre message de `text`. `sentText` : corps du message envoyé (celui du dossier). `cutIndex` donne la
 * position où la lecture s'arrête dans un texte (signature, historique d'un tiers) : les réponses écrites dans la
 * citation sont remontées avant elle, sinon la signature du haut les cacherait. `thankYouText` : le remerciement que
 * le dossier peut avoir reçu ; il ne compte que cité en entier ou presque, sinon la lecture est celle de la demande seule.
 */
export function removeOwnMessage(
  text: string,
  sentText: string,
  cutIndex: (text: string) => number,
  thankYouText: string | null = null,
): string {
  const tokens = tokenize(text);
  const request = ownMessage(sentText, ownTemplate());
  const thankYou = thankYouText ? ownMessage(thankYouText, thankYouTemplate()) : null;
  const thanked =
    thankYou !== null && isQuotedInFull(matchesOf(text, tokens, thankYou), tokens, thankYou);
  const own = thanked ? bothMessages(request, thankYou) : request;
  const found = matchesOf(text, tokens, own);
  const distinctive = found.filter((match) => match.distinctive);
  if (!distinctive.length) return text;
  const quotedInFull = thanked || isQuotedInFull(found, tokens, request);
  // « Bien cordialement » n'est nôtre qu'au milieu de notre message cité.
  const matches = quotedInFull ? withNearbyShortMatches(text, tokens, found) : distinctive;

  const lines = linesWithoutOwnWords(text, tokens, matches);
  const matchedLine = (match: OwnMatch) =>
    text.slice(0, tokens[match.from]!.start).split("\n").length - 1;
  const lastMatch = matches.at(-1)!;
  let start = matchedLine(matches[0]!);
  let end = text.slice(0, tokens[lastMatch.to - 1]!.end).split("\n").length;
  for (const line of lines.slice(start, end)) {
    if (!line.own && madeOfOwnRuns(line.text, own.runs)) line.own = true;
  }
  markQuoteHeaders(lines);
  const firstOwn = lines.findIndex((line) => line.own);
  if (firstOwn >= 0) start = Math.min(start, firstOwn);
  end = Math.max(end, lastIndexWhere(lines, (line) => line.own) + 1);
  // Question recopiée puis sa réponse : les lignes qui suivent, jusqu'à la première ligne vide.
  if (lastMatch.question) while (end < lines.length && !isBlank(lines[end]!)) end += 1;

  const zone = lines.slice(start, end);
  const answers = answersWithin(
    zone.filter((line) => !line.thirdParty),
    quotedInFull,
  );
  // Gardé avec son en-tête, après la réponse : la lecture s'arrête avant (`replyTextForExtraction`).
  const history = zone
    .filter((line) => line.thirdParty)
    .map((line) => line.text)
    .join("\n");
  const head = lines
    .slice(0, start)
    .map((line) => line.text)
    .join("\n");
  const tail = lines
    .slice(end)
    .map((line) => line.text)
    .join("\n");
  const cut = answers ? cutIndex(head) : head.length;
  return [head.slice(0, cut), answers, head.slice(cut), tail, history]
    .map((part) => part.replace(/^\n+|\s+$/gu, ""))
    .filter(Boolean)
    .join("\n\n");
}

type OwnMessage = {
  phrases: OwnPhrase[];
  byFirstWord: ReturnType<typeof indexByFirstWord>;
  runs: Set<string>;
  sentTokens: Token[];
  /** Nombre de fois où chaque phrase figure dans UN exemplaire de notre message. */
  occurrences: Map<string, number>;
};
const lastOwnMessages = new Map<OwnTemplate, { sentText: string; own: OwnMessage }>();

/** Message envoyé, découpé avec son gabarit. Gardé pour l'appel suivant : la version HTML suit la version texte. */
function ownMessage(sentText: string, template: OwnTemplate): OwnMessage {
  const last = lastOwnMessages.get(template);
  if (last?.sentText === sentText) return last.own;
  const occurrences = new Map(template.occurrences);
  for (const [key, count] of sentenceCounts(sentText)) {
    occurrences.set(key, count + (occurrences.get(key) ?? 0));
  }
  const own = ownMessageOf(
    [...sentPhrases(sentText), ...template.phrases],
    tokenize(sentText),
    occurrences,
  );
  lastOwnMessages.set(template, { sentText, own });
  return own;
}

function ownMessageOf(
  phrases: OwnPhrase[],
  sentTokens: Token[],
  occurrences: Map<string, number>,
): OwnMessage {
  return {
    phrases,
    byFirstWord: indexByFirstWord(phrases),
    runs: wordRuns(phrases, DISTINCTIVE_WORDS),
    sentTokens,
    occurrences,
  };
}

/** Demande et remerciement cités ensemble : une phrase commune garde le compte d'un seul exemplaire. */
function bothMessages(request: OwnMessage, thankYou: OwnMessage): OwnMessage {
  const occurrences = new Map(request.occurrences);
  for (const [key, count] of thankYou.occurrences) {
    occurrences.set(key, Math.max(count, occurrences.get(key) ?? 0));
  }
  return ownMessageOf(
    [...request.phrases, ...thankYou.phrases],
    [...request.sentTokens, ...thankYou.sentTokens],
    occurrences,
  );
}

function matchesOf(text: string, tokens: Token[], own: OwnMessage): OwnMatch[] {
  return ownMatchesInPlace(
    text,
    tokens,
    findOwnMatches(text, tokens, own.byFirstWord),
    (key) => own.occurrences.get(key) || Infinity,
  );
}

function isQuotedInFull(found: OwnMatch[], tokens: Token[], own: OwnMessage): boolean {
  const distinctive = found.filter((match) => match.distinctive);
  return coverage(distinctive, tokens, own.sentTokens) >= QUOTED_IN_FULL;
}

/** Phrases du message envoyé ; sa première ligne reconnaissable, ou sa première phrase, ouvre une copie. */
function sentPhrases(sentText: string): OwnPhrase[] {
  const opening = sentText.split("\n").find((line) => tokenize(line).length >= DISTINCTIVE_WORDS);
  const openings = opening ? [opening, sentences(opening)[0] ?? ""].map(wordsKey) : [];
  return phrasesOf(sentText).map((phrase) => ({
    ...phrase,
    sent: true,
    opensCopy: openings.includes(phrase.segments[0]!.join(" ")),
  }));
}

/**
 * Phrases reconnues qui sont bien notre message cité. Hors citation, une phrase isolée est du professionnel, même
 * mot pour mot (« Ne plus être contacté ») ; seule une question recopiée est retirée. Dans la citation, une phrase
 * qui porte un signal doit être à sa place : à côté d'une autre des nôtres, pas sous une question, pas plus souvent que dans
 * notre message.
 */
function ownMatchesInPlace(
  text: string,
  tokens: Token[],
  found: OwnMatch[],
  occurrences: (sentence: string) => number,
): OwnMatch[] {
  const quoted = (match: OwnMatch) => {
    const start = tokens[match.from]!.start;
    return /^\s*>/u.test(text.slice(text.lastIndexOf("\n", start - 1) + 1, start));
  };
  const joined = (left: OwnMatch | undefined, right: OwnMatch | undefined) =>
    left !== undefined &&
    right !== undefined &&
    left.to === right.from &&
    quoted(left) === quoted(right);
  const matched = (match: OwnMatch) =>
    text.slice(tokens[match.from]!.start, tokens[match.to - 1]!.end);
  const quoteStart = found.findIndex(
    (match, index) =>
      match.distinctive &&
      (quoted(match) ||
        followsOwnHeader(text, tokens, match) ||
        (joined(match, found[index + 1]) && found[index + 1]!.distinctive)),
  );
  // Une phrase à signal posée juste au-dessus de notre message, avant son début, est écrite par le professionnel.
  const aboveCopy = (index: number) =>
    index === quoteStart &&
    !found[index]!.sent &&
    !quoted(found[index]!) &&
    !followsOwnHeader(text, tokens, found[index]!) &&
    found.slice(index + 1).some((match) => match.opensCopy);
  let seen = new Map<string, number>();
  return found.filter((match, index) => {
    if (match.question) return true;
    // Une formule courte n'est retirée qu'au contact de notre message (`withNearbyShortMatches`).
    if (!match.distinctive) return true;
    if (quoteStart < 0 || index < quoteStart) return false;
    if (match.opensCopy) seen = new Map();
    // La messagerie recoupe les lignes : une phrase se compare d'un seul tenant.
    const content = sentenceKeys(matched(match).replace(/\n[>\s]*/gu, " "));
    for (const key of content) seen.set(key, (seen.get(key) ?? 0) + 1);
    if (!content.some((sentence) => SIGNAL_WORD_RE.test(sentence))) return true;
    if (aboveCopy(index)) return false;
    const repeated = content.length === 1 && seen.get(content[0]!)! > occurrences(content[0]!);
    const before = found[index - 1];
    const after = found[index + 1];
    const answersQuestion = Boolean(before?.question) && !match.sent;
    return !repeated && !answersQuestion && (joined(before, match) || joined(match, after));
  });
}

/** Notre en-tête (« Le …, Immojudis a écrit : », « De : Immojudis… ») précède-t-il directement cette phrase ? */
function followsOwnHeader(text: string, tokens: Token[], match: OwnMatch): boolean {
  const start = tokens[match.from]!.start;
  const before = text
    .slice(Math.max(0, start - QUOTE_HEADER_MAX_LINES * QUOTE_LINE_MAX_CHARS), start)
    .split("\n")
    .slice(0, -1)
    .slice(-QUOTE_HEADER_MAX_LINES)
    .map((line): Line => ({ text: line, own: false, thirdParty: false }));
  return before.some((line, at) => {
    const header = isEmpty(line) ? null : quoteHeader(before, at);
    return (
      header !== null &&
      FROM_US_RE.test(header.sender) &&
      before.slice(header.end).every((rest) => isBlank(rest))
    );
  });
}

function lastIndexWhere<T>(items: T[], test: (item: T) => boolean): number {
  let index = items.length - 1;
  while (index >= 0 && !test(items[index]!)) index -= 1;
  return index;
}

function withNearbyShortMatches(text: string, tokens: Token[], found: OwnMatch[]): OwnMatch[] {
  const first = found.findIndex((match) => match.distinctive);
  const last = lastIndexWhere(found, (match) => match.distinctive);
  const wholeLine = (match: OwnMatch) => {
    const before = tokens[match.from - 1];
    const after = tokens[match.to];
    return (
      (!before || text.slice(before.end, tokens[match.from]!.start).includes("\n")) &&
      (!after || text.slice(tokens[match.to - 1]!.end, after.start).includes("\n"))
    );
  };
  let start = first;
  while (start > 0 && found[start - 1]!.to === found[start]!.from && wholeLine(found[start - 1]!)) {
    start -= 1;
  }
  let end = last;
  while (
    end + 1 < found.length &&
    found[end + 1]!.from === found[end]!.to &&
    wholeLine(found[end + 1]!)
  ) {
    end += 1;
  }
  return found.slice(start, end + 1);
}

/** Ce que le professionnel a écrit dans notre message, chaque réponse rattachée à la question qui la précède. */
function answersWithin(lines: Line[], quotedInFull: boolean): string {
  const output: string[] = [];
  let question: string | null = null;
  let announced = false;
  for (const line of lines) {
    if (line.question !== undefined || line.own) {
      // Après une autre de nos phrases, ce qui est écrit ne répond plus à la question.
      question = line.question ?? null;
      announced = false;
    }
    if (line.own) continue;
    if (isBlank(line)) {
      if (announced && output.at(-1) !== "") output.push("");
      continue;
    }
    if (!announced) {
      if (output.length && output.at(-1) !== "") output.push("");
      output.push(answerMarker(question));
      announced = true;
    }
    output.push((quotedInFull ? line.text.replace(/^[>\s]+/u, "") : line.text).trimEnd());
  }
  return output.join("\n").trim();
}
