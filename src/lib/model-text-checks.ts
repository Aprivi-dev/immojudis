import { unicodeWordBoundaries } from "@/lib/information-agent-inbound/unicode-boundaries";

/**
 * Contrôles d'un texte écrit par un modèle de langage avant qu'il ne s'affiche sur une fiche
 * (« Interroger le dossier », « Ce que l'annonce ne dit pas »). Ce sont les règles que la collecte
 * applique aux textes de modèle qu'elle publie, reprises une fois côté site :
 *
 * - chiffres et dates : `_figure_key` et `_figures_proven` (`services/data-pipeline/src/document_reading.py`),
 *   `written_dates` (`enrichment/display_evidence.py`) ;
 * - liens, adresses email, téléphones : `PUBLIC_LINK`, `PUBLIC_EMAIL`, `PUBLIC_PHONE` (`display_evidence.py`) ;
 * - formules adressées au lecteur et formules sur l'achat ou l'enchère : `PUBLIC_CALL_TO_ACTION`
 *   (`display_evidence.py`), `_CHECK_ADVICE` (`document_reading_check.py`) ;
 * - mots promotionnels : `PROMOTIONAL`, avec la tolérance d'« exceptionnel » de `_promotes` ;
 * - mots de risque non écrits par la preuve : `RISK_TERMS` et `unsupported_risk_terms`.
 *
 * Plus strict que la collecte, sur trois points : un chiffre n'est pas prouvé par un morceau d'un
 * autre nombre (« 200 » ne l'est pas par « 1 200 », où la collecte accepte chaque suite de
 * chiffres) ; deux nombres de même valeur mais d'unités différentes ne se prouvent pas (« 48 € » et
 * « 48 m² ») ; une date doit être écrite par la preuve comme date, pas seulement par morceaux. S'y
 * ajoutent les balises et entités HTML, et les mots que le site n'emploie pas (`modelTextRejection`).
 *
 * Module pur, sans import serveur : la fiche importe `dossier-question.ts`, qui s'en sert.
 */

// --- Entités HTML ---------------------------------------------------------------------------------

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  thinsp: "\u2009",
  ensp: "\u2002",
  emsp: "\u2003",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  laquo: "«",
  raquo: "»",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  euro: "€",
  deg: "°",
  sup2: "²",
  sup3: "³",
  middot: "·",
  agrave: "à",
  acirc: "â",
  auml: "ä",
  ccedil: "ç",
  eacute: "é",
  egrave: "è",
  ecirc: "ê",
  euml: "ë",
  icirc: "î",
  iuml: "ï",
  ocirc: "ô",
  ouml: "ö",
  ugrave: "ù",
  ucirc: "û",
  uuml: "ü",
  oelig: "œ",
  Agrave: "À",
  Acirc: "Â",
  Ccedil: "Ç",
  Eacute: "É",
  Egrave: "È",
  Ecirc: "Ê",
  Icirc: "Î",
  Ocirc: "Ô",
  Ucirc: "Û",
  OElig: "Œ",
};
const ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/g;

/**
 * Entités HTML décodées en un seul passage (« &amp;nbsp; » donne « &nbsp; », pas une espace). Une
 * entité inconnue, ou qui désigne un caractère de contrôle, reste écrite telle quelle. Le texte rendu
 * reste du texte : React l'échappe à l'affichage.
 */
export function decodeHtmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(ENTITY, (whole, decimal?: string, hex?: string, name?: string) => {
    if (name) return NAMED_ENTITIES[name] ?? whole;
    const code = decimal ? Number(decimal) : Number.parseInt(hex ?? "", 16);
    const control =
      (code < 0x20 && code !== 0x09 && code !== 0x0a) || (code >= 0x7f && code < 0xa0);
    if (control || (code >= 0xd800 && code <= 0xdfff) || code > 0x10ffff) return whole;
    return String.fromCodePoint(code);
  });
}

// --- Chiffres et dates ----------------------------------------------------------------------------

type Unit = "€" | "m²" | "m³" | "%";

/** Unités écrites de plusieurs façons, ramenées à un signe : « 50 000 euros » et « 50 000 € ». */
function withUnitSigns(text: string): string {
  return text
    .replace(/(\d)\s*(?:euros?|eur)(?![\p{L}\p{N}])/giu, "$1 €")
    .replace(/(\d)\s*(?:m2|m²|m[èe]tres?\s+carr[ée]s?)(?![\p{L}\p{N}])/giu, "$1 m²")
    .replace(/(\d)\s*(?:m3|m³|m[èe]tres?\s+cubes?)(?![\p{L}\p{N}])/giu, "$1 m³")
    .replace(/(\d)\s*(?:%|pour\s*cent(?![\p{L}\p{N}]))/giu, "$1 %");
}

const MONTHS: Record<string, number> = {
  janvier: 1,
  février: 2,
  fevrier: 2,
  mars: 3,
  avril: 4,
  mai: 5,
  juin: 6,
  juillet: 7,
  août: 8,
  aout: 8,
  septembre: 9,
  octobre: 10,
  novembre: 11,
  décembre: 12,
  decembre: 12,
};
const SPACE = "[ \\u00a0\\u202f\\u2009]";
// « 12/03/2025 », « 12.03.2025 », « 2025-03-12 », « 12 mars 2025 », « 1er juin 2021 ».
const DATE = new RegExp(
  String.raw`(?<![0-9])(?:(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})|(\d{4})-(\d{2})-(\d{2})|(\d{1,2})(?:er)?${SPACE}+(${Object.keys(MONTHS).join("|")})${SPACE}+(\d{4}))(?![0-9])`,
  "giu",
);
// Un nombre tel que l'écrit un texte français : « 3 000 », « 3.000 », « 1 200,50 », « 10,5 », « 2026 ».
const FIGURE = new RegExp(
  String.raw`(?<![0-9])[0-9]{1,3}(?:[ \u00a0\u202f\u2009.][0-9]{3})+(?:,[0-9]+)?(?![0-9])|[0-9]+(?:[.,][0-9]+)?`,
  "g",
);
const UNIT_AFTER = /^\s*(€|m²|m³|%)/u;

/** Jour ISO d'une date écrite, ou `null` pour un jour qui n'existe pas (« 31/02/2024 »). */
function isoDay(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1) return null;
  if (date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

function writtenDates(text: string): { written: string; iso: string | null }[] {
  return [...text.matchAll(DATE)].map((match) => {
    const [written, d1, m1, y1, y2, m2, d2, d3, month, y3] = match;
    const iso = d1
      ? isoDay(Number(y1), Number(m1), Number(d1))
      : y2
        ? isoDay(Number(y2), Number(m2), Number(d2))
        : isoDay(Number(y3), MONTHS[month.toLowerCase()] ?? 0, Number(d3));
    return { written, iso };
  });
}

/** « 3 000 », « 3.000 » et « 3000 » donnent la même clé ; « 10,50 » et « 10.5 » aussi. */
function figureKey(raw: string): string {
  let text = raw.replace(/[ \u00a0\u202f\u2009]/g, "");
  if (/^[0-9]{1,3}(?:\.[0-9]{3})+(?:,[0-9]+)?$/.test(text)) text = text.replace(/\./g, "");
  const [whole, decimals = ""] = text.replace(",", ".").split(".");
  const integer = whole.replace(/^0+/, "") || "0";
  const fraction = decimals.replace(/0+$/, "");
  return fraction ? `${integer}.${fraction}` : integer;
}

function figures(text: string): { raw: string; key: string; unit: Unit | null }[] {
  return [...text.matchAll(FIGURE)].map((match) => ({
    raw: match[0],
    key: figureKey(match[0]),
    unit: (UNIT_AFTER.exec(text.slice(match.index + match[0].length))?.[1] as Unit) ?? null,
  }));
}

function prepared(text: string): string {
  return withUnitSigns(decodeHtmlEntities(text));
}

/**
 * Chiffres de `text` qu'aucun texte de `evidence` n'écrit : vide quand tout est prouvé. Une date
 * est prouvée par le même jour écrit sous une autre forme (« 01/06/2021 » par « 1er juin 2021 ») ;
 * un autre nombre, par la même valeur (espaces insécables, séparateurs de milliers, virgule ou point
 * décimal), avec la même unité quand les deux en ont une (« € » et « euros », « m² » et « m2 »).
 */
export function unprovenFigures(text: string, evidence: readonly string[]): string[] {
  const proof = prepared(evidence.join("\n"));
  const provenDays = new Set(writtenDates(proof).map((date) => date.iso));
  const provenUnits = new Map<string, Set<Unit | null>>();
  for (const figure of figures(proof)) {
    const units = provenUnits.get(figure.key) ?? new Set<Unit | null>();
    units.add(figure.unit);
    provenUnits.set(figure.key, units);
  }

  const unproven: string[] = [];
  let rest = prepared(text);
  for (const date of writtenDates(rest)) {
    if (!date.iso || !provenDays.has(date.iso)) unproven.push(date.written);
    rest = rest.replace(date.written, " ");
  }
  for (const figure of figures(rest)) {
    const units = provenUnits.get(figure.key);
    const proven =
      units !== undefined && (figure.unit === null || units.has(figure.unit) || units.has(null));
    if (!proven) unproven.push(figure.raw);
  }
  return unproven;
}

// --- Contacts, balises, formules ------------------------------------------------------------------

const PUBLIC_LINK =
  /(?:\bhttps?:\/\/[^\s<>()]+|\bwww\.[^\s<>()]+|\bmailto:[^\s<>()]+|<\s*(?:a|script|iframe)\b|\bjavascript:)/i;
// Un domaine écrit sans « http » ni « www » (« notaires.fr ») : la collecte ne le cherche pas.
const BARE_DOMAIN =
  /(?<![\p{L}\p{N}@.-])[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:fr|com|net|org|eu|info|immo|io|paris|be|ch)(?![\p{L}\p{N}])/iu;
const PUBLIC_EMAIL = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i;
const PUBLIC_PHONE =
  /(?<![\w/])(?:(?:\+|00)\s?33[ .-]?(?:\(0\))?[ .-]?[1-9](?:[ .\-\u00a0]?\d{2}){4}|0[ .-]?[1-9](?:[ .\-\u00a0]?\d{2}){4}|\+(?!33)\d{1,3}[ .-]?\d(?:[ .-]?\d){7,11})(?!\d|\s?h\b)/i;
const MARKUP = /<\s*[/!?]?\s*[a-z]/i;
const ENTITY_WRITTEN = /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i;

/** La seule formule où le site emploie « conseiller ». */
const ALLOWED_ADVICE = unicodeWordBoundaries(/\bseul\s+un\s+avocat\s+peut\s+vous\s+conseiller\b/gi);
/** « Garantie » comme terme juridique : il nomme une règle, il ne promet rien. */
const LEGAL_GUARANTEE = unicodeWordBoundaries(
  /\b(?:d[ée]p[ôo]t\s+de\s+garantie|garanties?\s+(?:des\s+vices(?:\s+cach[ée]s)?|d['’][ée]viction|d[ée]cennale|biennale|de\s+parfait\s+ach[èe]vement|de\s+bon\s+fonctionnement|hypoth[ée]caires?)|sans\s+(?:aucune\s+)?garantie)\b/gi,
);
/** Mots que le site n'emploie pas pour parler d'un bien ou d'une vente. */
const FORBIDDEN_WORDING = unicodeWordBoundaries(
  /\b(?:\p{L}*conseil\p{L}*|recommand\p{L}*|garanti\p{L}*|d[ée]cotes?|bonnes?\s+affaires?)\b/iu,
);
/**
 * Ce que l'acheteur devrait faire de la vente (acheter, enchérir, jusqu'à quel prix) : `_CHECK_ADVICE`
 * de la collecte, et les formules d'un montant à offrir.
 */
const BIDDING_ADVICE = unicodeWordBoundaries(
  /\b(?:(?:sur)?ench[ée]ri(?:r|ssez|ssons)|acheter|acqu[ée]rir|renoncer|[ée]viter|n[ée]gocier|mise[rz]|(?:prix|montant|somme)\s+(?:à|a)\s+(?:offrir|proposer|mettre)|offrir\s+(?:au\s+plus|jusqu)|ench[èe]res?\s+(?:maximale|maximum|plafond)|plafond\s+d['’]ench[èe]res?|ne\s+pas\s+d[ée]passer)\b/iu,
);
/** `PUBLIC_CALL_TO_ACTION` de la collecte : impératifs et formules de politesse adressés au lecteur. */
const CALL_TO_ACTION = unicodeWordBoundaries(
  /(?:\b(?:contactez|appelez|écrivez|envoyez|cliquez|inscrivez[- ]vous|abonnez[- ]vous|connectez[- ]vous|réservez|achetez|vendez|postulez|rejoignez|visitez|t[ée]l[ée]chargez|renseignez[- ]vous|n['’]h[ée]sitez|profitez|d[ée]couvrez|venez|demandez|saisissez|prenez\s+contact|faites|investissez|participez|d[ée]posez|ench[ée]rissez|veuillez|merci\s+de|rendez[- ]vous\s+sur)\b|\bconsultez\s+(?:notre|le|la)\s+(?:site|lien|page|formulaire)\b|\bpour\s+plus\s+d['’]informations?\b[^.!?\n]{0,80}\b(?:contactez|appelez|cliquez|consultez)\b)/iu,
);
const EXCEPTIONAL = /^exceptionnell?e?s?$/iu;
const PROMOTIONAL = unicodeWordBoundaries(
  /\b(?:exceptionnell?e?s?|id[ée]al(?:e)?\s+pour\s+investir|rentabilit[ée]\s+garantie|sans\s+aucun\s+risque)\b/giu,
);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Mot promotionnel. « Exceptionnel » est le mot de la pièce quand la preuve l'écrit après le même
 * mot que le texte (« appel de fonds exceptionnel » d'un procès-verbal d'assemblée) : `_promotes`.
 */
function promotes(text: string, evidence: string): boolean {
  return [...text.matchAll(PROMOTIONAL)].some((match) => {
    if (!EXCEPTIONAL.test(match[0])) return true;
    const before = /([\p{L}\p{N}]+)\s+$/u.exec(text.slice(0, match.index))?.[1];
    if (!before) return true;
    const quoted = new RegExp(
      `(?<![\\p{L}\\p{N}])${escapeRegExp(before)}\\s+${escapeRegExp(match[0])}(?![\\p{L}\\p{N}])`,
      "iu",
    );
    return !quoted.test(evidence);
  });
}

export type ModelTextRejection = "contact" | "markup" | "wording" | "advice" | "promotional";

/**
 * Pourquoi un texte écrit par un modèle ne peut pas s'afficher, ou `null` : un lien, une adresse
 * email ou un téléphone (`contact`) ; une balise ou une entité HTML (`markup`) ; un mot que le site
 * n'emploie pas : « conseil » (hors « seul un avocat peut vous conseiller »), « recommand… »,
 * « garanti… » hors terme juridique, « décote », « bonne affaire » (`wording`) ; une formule qui dit
 * quoi faire de la vente ou s'adresse au lecteur (`advice`) ; un mot promotionnel (`promotional`).
 * `evidence` : les passages sources du texte, pour la seule tolérance d'« exceptionnel ».
 */
export function modelTextRejection(
  text: string,
  evidence: readonly string[] = [],
): ModelTextRejection | null {
  if (
    PUBLIC_LINK.test(text) ||
    BARE_DOMAIN.test(text) ||
    PUBLIC_EMAIL.test(text) ||
    PUBLIC_PHONE.test(text)
  )
    return "contact";
  if (MARKUP.test(text) || ENTITY_WRITTEN.test(text)) return "markup";
  const wording = text.replace(ALLOWED_ADVICE, " ").replace(LEGAL_GUARANTEE, " ");
  if (FORBIDDEN_WORDING.test(wording)) return "wording";
  if (BIDDING_ADVICE.test(text) || CALL_TO_ACTION.test(text)) return "advice";
  if (promotes(text, evidence.join("\n"))) return "promotional";
  return null;
}

// --- Mots de risque -------------------------------------------------------------------------------

const SQUAT = String.raw`\bsquat\w*`;
/** `RISK_TERMS` de la collecte : le mot affirmé, puis ce qui l'appuie, lus sans accents ni majuscules. */
const RISK_TERMS: readonly (readonly [label: string, claimed: RegExp, proof: RegExp])[] = (
  [
    ["mérule", String.raw`\bmerules?\b`, String.raw`\bmerules?\b`],
    ["amiante", String.raw`\bamiante\b`, String.raw`\bamiante\b`],
    ["plomb", String.raw`\bplombs?\b`, String.raw`\bplombs?\b`],
    ["termites", String.raw`\btermites?\b`, String.raw`\btermites?\b`],
    ["squat", SQUAT, `${SQUAT}|sans droit ni titre|occupation (?:illicite|sans (?:droit|titre))`],
    ["péril", String.raw`\bperils?\b`, String.raw`\bperils?\b`],
    ["insalubrité", String.raw`\binsalubr\w*`, String.raw`\binsalubr\w*`],
    ["zone inondable", String.raw`\bzones?\s+inondables?\b`, String.raw`\binond\w*`],
    ["servitude", String.raw`\bservitudes?\b`, String.raw`\bservitudes?\b`],
    ["expulsion", String.raw`\bexpuls\w*`, String.raw`\bexpuls\w*`],
    ["préemption", String.raw`\bpreempt\w*`, String.raw`\bpreempt\w*`],
    ["procédure", String.raw`\bprocedures?\b`, String.raw`\bprocedures?\b`],
  ] as const
).map(([label, claimed, proof]) => [label, new RegExp(claimed), new RegExp(proof)] as const);

function riskFolded(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/** Mots de risque de `text` (« amiante », « expulsion »…) qu'aucun texte de `evidence` n'écrit. */
export function unsupportedRiskTerms(text: string, evidence: readonly string[]): string[] {
  const claimed = riskFolded(text);
  const proof = riskFolded(evidence.join("\n"));
  return RISK_TERMS.filter(([, claim, support]) => claim.test(claimed) && !support.test(proof)).map(
    ([label]) => label,
  );
}
