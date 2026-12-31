import "server-only";
import { detectPossiblePromptInjection } from "@/lib/information-agent-inbound/prompt-injection";
import { stripInvisibleCharacters } from "@/lib/information-agent-inbound/text";
import { unicodeWordBoundaries } from "@/lib/information-agent-inbound/unicode-boundaries";

/**
 * Contrôles d'un texte écrit par un modèle de langage avant qu'il ne s'affiche sur une fiche
 * (« Interroger le dossier », « Ce que l'annonce ne dit pas »). Module serveur : il réutilise le
 * retrait des caractères invisibles et le détecteur de consignes de l'agent d'information.
 *
 * Aligné sur les règles que la collecte applique aux textes de modèle qu'elle publie
 * (`services/data-pipeline/src/document_reading.py`, `document_reading_check.py`,
 * `enrichment/display_evidence.py`) :
 * - lecture d'un nombre (`_FIGURE`, `_figure_key`) : milliers écrits avec une espace ou un point,
 *   virgule décimale, zéros sans valeur ;
 * - dates (`written_dates`) : « 12/03/2025 », « 2025-03-12 », « 12 mars 2025 » ;
 * - liens, adresses email, téléphones (`PUBLIC_LINK`, `PUBLIC_EMAIL`, `PUBLIC_PHONE`), formules
 *   adressées au lecteur (`PUBLIC_CALL_TO_ACTION`), mots promotionnels (`PROMOTIONAL`, avec la
 *   tolérance d'« exceptionnel » de `_promotes`), mots de risque (`RISK_TERMS`) ;
 * - « conseiller », « déconseiller », « recommander, recommandons, recommandez, recommandation »,
 *   « il est recommandé » (`_CHECK_ADVICE`).
 *
 * Différent, volontairement plus strict :
 * - un chiffre n'est pas prouvé par un morceau d'un autre nombre (« 200 » par « 1 200 ») ;
 * - unités : « 48 € » n'est pas prouvé par « 48 m² » ; par le même nombre sans unité, seulement
 *   s'il a au moins quatre chiffres et n'est pas un numéro (lot, article, page, n°) ; « k€ », « M€ »
 *   et « millions d'euros » sont multipliés ; un montant, une surface ou un nombre de pièces écrit
 *   en lettres n'est prouvé que par les mêmes mots ;
 * - dates sans année (« 12 mars », « 12/03 ») et années sur deux chiffres, comparées sur le jour,
 *   le mois et, s'il est écrit, l'année ; une heure (« 14 h », « 14h30 ») n'est prouvée que par la
 *   même heure ; les chiffres d'une date ou d'une heure de la preuve ne prouvent rien d'autre
 *   (sauf l'année seule : « en 2021 » par « 1er juin 2021 ») ;
 * - un chiffre d'une autre écriture que 0-9 (après NFKC) n'est jamais prouvé ;
 * - domaines écrits sans « http », balises et entités HTML, consignes adressées à un modèle
 *   (détecteur du site, pas `PROMPT_INJECTION` de la collecte) ;
 * - « conseil » hors institution (conseil syndical, municipal, d'État, conseil d'une partie),
 *   « garanti… » hors terme juridique, « décote », « bonne affaire », montant à offrir ; une phrase
 *   qui commence par un impératif en « -ez » (« Vérifiez… »), au-delà de la liste de la collecte ;
 * - chaque preuve est lue seule, jamais mise bout à bout avec une autre.
 * Plus souple : « enchérir », « acquérir », « éviter », refusés par `_CHECK_ADVICE` dans un texte de
 * vérification, passent dans un constat ; ils restent refusés dans une recommandation (« il faut »).
 */

// --- Texte affiché --------------------------------------------------------------------------------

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

/** Un seul passage : « &amp;#53; » donne « &#53; », qui reste écrit (et refusé comme entité). */
function decodeHtmlEntities(text: string): string {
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

// NFKC écrit « m² » « m2 » : le signe est rétabli après un nombre.
const SQUARE_AFTER_NUMBER = /(\d[ \u00a0]*)m([23])(?![\p{L}\p{N}])/gu;

/**
 * Forme contrôlée d'un texte : caractères invisibles retirés, formes de compatibilité ramenées (NFKC :
 * chiffres pleine chasse, espaces insécables…). Fonction du texte affiché seul : chaque contrôle
 * l'applique à ce qu'il reçoit, des deux côtés d'une comparaison.
 */
function normalizedForChecks(text: string): string {
  return stripInvisibleCharacters(text)
    .normalize("NFKC")
    .replace(SQUARE_AFTER_NUMBER, (_whole, before: string, power: string) =>
      power === "2" ? `${before}m²` : `${before}m³`,
    );
}

/**
 * Le texte d'un modèle tel qu'il sera affiché, et passé aux contrôles : entités HTML décodées une
 * fois, caractères invisibles retirés, espaces et retours à la ligne ordinaires réduits à une espace.
 * Pas de NFKC ici (« m² » et les espaces insécables restent écrits) : les contrôles l'appliquent
 * eux-mêmes (`normalizedForChecks`). Autre chose qu'un texte est vide. Le texte reste du texte :
 * React l'échappe à l'affichage.
 */
export function displayedModelText(value: unknown): string {
  if (typeof value !== "string") return "";
  return stripInvisibleCharacters(decodeHtmlEntities(value))
    .replace(/[ \t\n\r\f\v]+/g, " ")
    .trim();
}

function folded(text: string): string {
  return normalizedForChecks(text)
    .replace(/[‘’ʼ]/g, "'")
    .replace(/«\s*|\s*»|[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * L'extrait (`quote`, déjà sous sa forme affichée) figure-t-il dans `source` (page d'une pièce,
 * texte de l'annonce) ? Mot pour mot, aux entités HTML, espaces, apostrophes, guillemets et casse
 * près. Seule comparaison « extrait contre source » des deux blocs.
 */
export function quoteFoundIn(quote: string, source: string): boolean {
  // `folded` normalise les deux côtés de la même façon.
  const needle = folded(quote);
  return needle.length > 0 && folded(displayedModelText(source)).includes(needle);
}

// --- Chiffres, dates, heures ----------------------------------------------------------------------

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
const SP = "[ \\u00a0\\u202f\\u2009\\u2007]";
const DATE = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:(?<isoY>\d{4})-(?<isoM>\d{1,2})-(?<isoD>\d{1,2})` +
    String.raw`|(?<nD>\d{1,2})[/.\-](?<nM>\d{1,2})[/.\-](?<nY>\d{4}|\d{2})` +
    String.raw`|(?<sD>\d{1,2})/(?<sM>\d{1,2})` +
    String.raw`|(?<myM>\d{1,2})/(?<myY>\d{4})` +
    String.raw`|(?:(?<tD>\d{1,2})(?:er)?${SP}+)?(?<tMonth>${Object.keys(MONTHS).join("|")})(?:${SP}+(?<tY>\d{4}))?)` +
    String.raw`(?![\p{L}\p{N}])`,
  "giu",
);
// « 14 h », « 14h30 », « 14 heures », « 14 h 30 », « 14:30 ».
const TIME = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:(\d{1,2})${SP}*(?:h|heures?)(?:${SP}*(\d{2}))?|(\d{1,2}):(\d{2}))(?![\p{L}\p{N}])`,
  "giu",
);
// Un nombre tel que l'écrit un texte français : « 3 000 », « 3.000 », « 1'200 », « 1 200,50 », « 10,5 ».
const FIGURE =
  /(?<![0-9])[0-9]{1,3}(?:[ \u00a0\u202f\u2009\u2007.'’][0-9]{3})+(?:,[0-9]+)?(?![0-9])|[0-9]+(?:[.,][0-9]+)?/g;
const UNIT_AFTER = new RegExp(
  String.raw`^${SP}*(?:(?<kilo>k)${SP}*(?:€|euros?|eur)` +
    String.raw`|(?<mega>m|millions?)${SP}*(?:d['’]${SP}*)?(?:€|euros?|eur)` +
    String.raw`|(?<giga>md|milliards?)${SP}*(?:d['’]${SP}*)?(?:€|euros?|eur)` +
    String.raw`|(?<euro>€|euros?|eur)|(?<area>m²|m[èe]tres?${SP}+carr[ée]s?)` +
    String.raw`|(?<volume>m³|m[èe]tres?${SP}+cubes?)|(?<percent>%|pour${SP}*cent)` +
    String.raw`|(?<hectare>ha|hectares?)|(?<metre>m|m[èe]tres?))(?![\p{L}\p{N}²³])`,
  "iu",
);
const EURO_BEFORE = /(?<![\p{L}])(?:€|eur|euros?)[ \u00a0]*$/iu;
// Un numéro n'est pas une quantité : il ne prouve ni un montant, ni une surface.
const IDENTIFIER_BEFORE =
  /(?<![\p{L}])(?:n°|no\.?|num[ée]ros?|lots?|articles?|art\.|pages?|p\.|rg|r[ée]f(?:[ée]rences?)?\.?|sections?|parcelles?)[ \u00a0]*:?[ \u00a0]*$/iu;
const NUMBER_WORD =
  "deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|treize|quatorze|quinze|seize|vingts?|trente|quarante|cinquante|soixante|septante|octante|nonante|cents?|mille|millions?|milliards?";
// « cent mille euros », « trois pièces » : une quantité écrite en lettres.
// « 2 millions d'euros » est un nombre écrit en chiffres : lu par FIGURE et UNIT_AFTER.
const LETTERED_QUANTITY = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?<!\p{N}${SP}*)(?:${NUMBER_WORD})(?:[ \-]+(?:${NUMBER_WORD}|et|une?))*${SP}+(?:d['’]${SP}*)?(?:€|euros?|m²|m[èe]tres?${SP}+carr[ée]s?|pi[èe]ces?|chambres?)(?![\p{L}\p{N}])`,
  "giu",
);

type Unit = "€" | "m²" | "m³" | "%" | "ha" | "m";
type WrittenDate = {
  written: string;
  day: number | null;
  month: number;
  year: number | null;
  /** Année écrite sur deux chiffres (« 12/03/25 »). */
  short: boolean;
  /** Faux pour un jour qui n'existe pas (« 31/02/2024 ») : il ne prouve rien et n'est jamais prouvé. */
  valid: boolean;
};
type WrittenFigure = {
  written: string;
  key: string;
  unit: Unit | null;
  /** Précédé de « lot », « article », « n° »… */
  identifier: boolean;
  integerDigits: number;
};

function validDay(day: number | null, month: number, year: number | null): boolean {
  if (month < 1 || month > 12) return false;
  if (day === null) return true;
  // Sans année, une année bissextile : « 29 février » existe.
  const fullYear = year === null ? 2024 : year < 100 ? 2000 + year : year;
  const date = new Date(Date.UTC(fullYear, month - 1, day));
  return day >= 1 && date.getUTCFullYear() === fullYear && date.getUTCMonth() === month - 1;
}

function writtenDate(written: string, g: Record<string, string | undefined>): WrittenDate | null {
  const date = (day: string | undefined, month: number, year: string | undefined) => ({
    written,
    day: day ? Number(day) : null,
    month,
    year: year ? Number(year) : null,
    short: year?.length === 2,
    valid: validDay(day ? Number(day) : null, month, year ? Number(year) : null),
  });
  if (g.isoY) return date(g.isoD, Number(g.isoM), g.isoY);
  if (g.nD) return date(g.nD, Number(g.nM), g.nY);
  // « 12/03 » et « 03/2025 » ne sont des dates que s'ils en ont la forme : « 12/45 » reste deux nombres.
  if (g.sD) {
    const candidate = date(g.sD, Number(g.sM), undefined);
    return candidate.valid ? candidate : null;
  }
  if (g.myM) {
    const candidate = date(undefined, Number(g.myM), g.myY);
    return candidate.valid ? candidate : null;
  }
  if (g.tMonth && (g.tD || g.tY)) return date(g.tD, MONTHS[g.tMonth.toLowerCase()] ?? 0, g.tY);
  return null;
}

/** La date `proof` dit-elle le jour `claim` ? Même mois, même jour et même année quand `claim` les écrit. */
function sameDay(claim: WrittenDate, proof: WrittenDate): boolean {
  if (!proof.valid || proof.month !== claim.month) return false;
  if (claim.day !== null && proof.day !== claim.day) return false;
  if (claim.year === null) return true;
  if (proof.year === null) return false;
  return claim.short || proof.short
    ? claim.year % 100 === proof.year % 100
    : claim.year === proof.year;
}

/** « 3 000 », « 3.000 » et « 3000 » donnent la même clé ; « 10,50 » et « 10.5 » aussi. */
function figureKey(raw: string, zeros: number): string {
  let text = raw.replace(/[ \u00a0\u202f\u2009\u2007'’]/g, "");
  if (/^[0-9]{1,3}(?:\.[0-9]{3})+(?:,[0-9]+)?$/.test(text)) text = text.replace(/\./g, "");
  const [whole, decimals = ""] = text.replace(",", ".").split(".");
  // « 1,5 M€ » : la virgule avance de six rangs.
  const digits = whole + decimals;
  const point = whole.length + zeros;
  const integer = digits.padEnd(point, "0").slice(0, point).replace(/^0+/, "") || "0";
  const fraction = digits.slice(point).replace(/0+$/, "");
  return fraction ? `${integer}.${fraction}` : integer;
}

function figureUnit(before: string, after: string): { unit: Unit | null; zeros: number } {
  const g = UNIT_AFTER.exec(after)?.groups;
  if (g?.kilo) return { unit: "€", zeros: 3 };
  if (g?.mega) return { unit: "€", zeros: 6 };
  if (g?.giga) return { unit: "€", zeros: 9 };
  if (g?.euro) return { unit: "€", zeros: 0 };
  if (g?.area) return { unit: "m²", zeros: 0 };
  if (g?.volume) return { unit: "m³", zeros: 0 };
  if (g?.percent) return { unit: "%", zeros: 0 };
  if (g?.hectare) return { unit: "ha", zeros: 0 };
  if (g?.metre) return { unit: "m", zeros: 0 };
  // « € 1 200 », « EUR 1 200 » ; pas le « € » d'un montant précédent (« 50 000 € 3 pièces »).
  const euro = EURO_BEFORE.exec(before);
  if (euro && !/\d$/.test(before.slice(0, euro.index).trimEnd())) return { unit: "€", zeros: 0 };
  return { unit: null, zeros: 0 };
}

/** Dates, heures et nombres d'un texte ; ceux d'une date ou d'une heure ne sont pas relus comme nombres. */
function writtenFacts(text: string) {
  const dates: WrittenDate[] = [];
  const times: { written: string; key: string }[] = [];
  let rest = text.replace(DATE, (written: string, ...args: unknown[]) => {
    const date = writtenDate(written, args.at(-1) as Record<string, string | undefined>);
    if (!date) return written;
    dates.push(date);
    return " ";
  });
  rest = rest.replace(
    TIME,
    (written: string, h1?: string, m1?: string, h2?: string, m2?: string) => {
      const hours = Number(h1 ?? h2);
      const minutes = Number(m1 ?? m2 ?? 0);
      if (hours > 24 || minutes > 59) return written;
      times.push({ written, key: `${hours}:${minutes}` });
      return " ";
    },
  );
  const figures: WrittenFigure[] = [...rest.matchAll(FIGURE)].map((match) => {
    const before = rest.slice(0, match.index);
    const { unit, zeros } = figureUnit(before, rest.slice(match.index + match[0].length));
    const key = figureKey(match[0], zeros);
    return {
      written: match[0],
      key,
      unit,
      identifier: IDENTIFIER_BEFORE.test(before),
      integerDigits: key.split(".")[0].length,
    };
  });
  return { dates, times, figures };
}

function quantityWords(text: string): string {
  return folded(text).replace(/[\s-]+/g, " ");
}

/**
 * Chiffres de `text` qu'aucun texte de `evidence` n'écrit : vide quand tout est prouvé. Une date
 * est prouvée par le même jour écrit sous une autre forme (« 01/06/2021 » par « 1er juin 2021 »),
 * une heure par la même heure, un nombre par la même valeur (espaces, milliers, virgule ou point
 * décimal, « k€ », « M€ ») avec la même unité (« € » et « euros », « m² » et « m2 »). Voir l'en-tête
 * pour un nombre sans unité, un numéro, une quantité en lettres.
 */
export function unprovenFigures(text: string, evidence: readonly string[]): string[] {
  const claimText = normalizedForChecks(text);
  // Chaque preuve est lue seule : « …lot 12 » suivi de « 000 € » ne forme pas « 12 000 € ».
  const proofTexts = evidence.map(normalizedForChecks);
  const claim = writtenFacts(claimText);
  const facts = proofTexts.map(writtenFacts);
  const proof = {
    dates: facts.flatMap((fact) => fact.dates),
    times: facts.flatMap((fact) => fact.times),
    figures: facts.flatMap((fact) => fact.figures),
  };
  const unproven: string[] = [];

  for (const date of claim.dates) {
    if (!date.valid || !proof.dates.some((candidate) => sameDay(date, candidate)))
      unproven.push(date.written);
  }
  for (const time of claim.times) {
    if (!proof.times.some((candidate) => candidate.key === time.key)) unproven.push(time.written);
  }
  for (const figure of claim.figures) {
    const proven =
      proof.figures.some(
        (candidate) =>
          candidate.key === figure.key &&
          (figure.unit === null ||
            candidate.unit === figure.unit ||
            (candidate.unit === null && !candidate.identifier && candidate.integerDigits >= 4)),
      ) ||
      // « en 2021 » : l'année d'une date de la preuve (« 1er juin 2021 »), pas son jour ni son mois.
      (figure.unit === null &&
        !figure.identifier &&
        /^[0-9]{4}$/.test(figure.key) &&
        proof.dates.some((date) => date.valid && !date.short && date.year === Number(figure.key)));
    if (!proven) unproven.push(figure.written);
  }
  const proofWords = proofTexts.map(quantityWords);
  for (const match of claimText.matchAll(LETTERED_QUANTITY)) {
    const words = quantityWords(match[0]);
    if (!proofWords.some((proofWord) => proofWord.includes(words))) unproven.push(match[0]);
  }
  // Chiffres d'une autre écriture (arabe, devanagari…) : NFKC ne les ramène pas à 0-9.
  for (const digit of claimText.match(/\p{Nd}/gu) ?? []) {
    if (!/[0-9]/.test(digit)) unproven.push(digit);
  }
  return unproven;
}

// --- Contacts, balises, consignes, formules -------------------------------------------------------

const PUBLIC_LINK =
  /(?:\bh[tx]{2}ps?:\/\/[^\s<>()]+|\b[a-z][a-z0-9+.-]*:\/\/\S+|\bwww\.[^\s<>()]+|\bmailto:[^\s<>()]+|<\s*(?:a|script|iframe)\b|\bjavascript:)/i;
// Un domaine écrit sans « http » ni « www » (« notaires.fr », « bit.ly/abc ») : la collecte ne le cherche pas.
const BARE_DOMAIN =
  /(?<![\p{L}\p{N}@.-])[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:(?:fr|com|net|org|eu|info|immo|immobilier|notaires|avocat|io|co|ly|app|site|online|biz|xyz|paris|be|ch)(?![\p{L}\p{N}])|[a-z]{2,24}\/)/iu;
const PUBLIC_EMAIL = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i;
const PUBLIC_PHONE =
  /(?<![\w/])(?:(?:\+|00)\s?33[ .-]?(?:\(0\))?[ .-]?[1-9](?:[ .\-\u00a0]?\d{2}){4}|0[ .-]?[1-9](?:[ .\-\u00a0]?\d{2}){4}|\+(?!33)\d{1,3}[ .-]?\d(?:[ .-]?\d){7,11})(?!\d|\s?h\b)/i;
const MARKUP = /<\s*[/!?]?\s*[a-z]/i;
const ENTITY_WRITTEN = /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i;

export type UnsafeModelText = "contact" | "markup" | "injection";

/**
 * Ce qui ne s'affiche jamais, quelle que soit la preuve : un lien ou un domaine, une adresse email,
 * un téléphone (`contact`) ; une balise ou une entité HTML restée écrite (`markup`) ; une consigne
 * adressée à un modèle (`injection`, détecteur du site). `text` : sa forme affichée.
 */
export function unsafeModelText(displayed: string): UnsafeModelText | null {
  const text = normalizedForChecks(displayed);
  if (
    PUBLIC_LINK.test(text) ||
    BARE_DOMAIN.test(text) ||
    PUBLIC_EMAIL.test(text) ||
    PUBLIC_PHONE.test(text)
  )
    return "contact";
  if (MARKUP.test(text) || ENTITY_WRITTEN.test(text)) return "markup";
  if (detectPossiblePromptInjection(text)) return "injection";
  return null;
}

/** La seule formule où le site emploie « conseiller ». */
const ALLOWED_ADVICE = unicodeWordBoundaries(
  /\bseuls?\s+un\s+avocat\s+(?:ou\s+un\s+notaire\s+peuvent|peut)\s+vous\s+conseiller\b/giu,
);
/** « Conseil » qui nomme une institution ou l'avocat d'une partie, pas un avis donné au lecteur. */
const INSTITUTION_COUNSEL = unicodeWordBoundaries(
  /\bconseils?\s+(?:syndica(?:l|ux)|municipa(?:l|ux)|communautaires?|r[ée]gion(?:al|aux)|d[ée]partement(?:al|aux)|g[ée]n[ée]ra(?:l|ux)|constitutionnel|d['’][ée]tat|d['’]administration|de\s+surveillance|de\s+l['’]ordre|de\s+famille|des?\s+prud['’]hommes|(?:du|de\s+la|de\s+l['’]|des)\s+(?:cr[ée]anci|poursuiv|d[ée]bit|saisi|vend|acqu[ée]r|adjudicat|copropri|syndic|bailleu|locatai)\p{L}*)\b/giu,
);
/** « Garantie » comme terme juridique : il nomme une règle ou un instrument, il ne promet rien. */
const LEGAL_GUARANTEE = unicodeWordBoundaries(
  /\b(?:d[ée]p[ôo]t\s+de\s+garantie|garanties?\s+(?:des\s+vices(?:\s+cach[ée]s)?|d['’][ée]viction|d[ée]cennale|biennale|de\s+parfait\s+ach[èe]vement|de\s+bon\s+fonctionnement|hypoth[ée]caires?|financi[èe]res?|bancaires?|autonomes?|de\s+paiement|de\s+l['’]ench[èe]re)|sans\s+(?:aucune\s+)?garantie|caution\p{L}*(?:\s+\p{L}+){0,2}?\s+garanti(?:t|ssent))\b/giu,
);
/** Mots que le site n'emploie pas pour parler d'un bien ou d'une vente. */
const FORBIDDEN_WORDING = unicodeWordBoundaries(
  /\b(?:d[ée]conseill\p{L}*|conseill\p{L}*|conseils?|recommand(?:er|ons|ez|ation\p{L}*)|(?:il\s+)?est\s+recommand[ée]e?s?|garanti\p{L}*|d[ée]cotes?|bonnes?\s+affaires?)\b/iu,
);
/**
 * Ce que l'acheteur devrait faire de la vente : un montant à offrir ou à ne pas dépasser, ou une
 * recommandation d'enchérir, d'acheter, de renoncer. « Avant d'enchérir » dans un constat passe.
 */
const BIDDING_ADVICE = unicodeWordBoundaries(
  /\b(?:mise[rz]|(?:prix|montant|somme)\s+(?:à|a)\s+(?:offrir|proposer|mettre)|offrir\s+(?:au\s+plus|jusqu)|ench[èe]res?\s+(?:maximale|maximum|plafond)|plafond\s+d['’]ench[èe]res?|ne\s+pas\s+d[ée]passer|ench[ée]rir\s+(?:jusqu|au[- ]del[àa]|au\s+plus|plus\s+de|moins\s+de|au[- ]dessus)|ne\s+(?:pas|jamais)\s+ench[ée]rir|(?:mieux\s+vaut|il\s+vaut\s+mieux|il\s+faut|il\s+convient\s+de|vous\s+devez|vous\s+devriez)\s+(?:ne\s+pas\s+)?(?:ench[ée]rir|acheter|acqu[ée]rir|renoncer|n[ée]gocier|[ée]viter|offrir|investir))\b/iu,
);
/** `PUBLIC_CALL_TO_ACTION` de la collecte : impératifs et formules de politesse adressés au lecteur. */
const CALL_TO_ACTION = unicodeWordBoundaries(
  /(?:\b(?:contactez|appelez|écrivez|envoyez|cliquez|inscrivez[- ]vous|abonnez[- ]vous|connectez[- ]vous|réservez|achetez|vendez|postulez|rejoignez|visitez|t[ée]l[ée]chargez|renseignez[- ]vous|n['’]h[ée]sitez|profitez|d[ée]couvrez|venez|demandez|saisissez|prenez\s+contact|faites|investissez|participez|d[ée]posez|ench[ée]rissez|veuillez|merci\s+de|rendez[- ]vous\s+sur)\b|\bconsultez\s+(?:notre|le|la)\s+(?:site|lien|page|formulaire)\b|\bpour\s+plus\s+d['’]informations?\b[^.!?\n]{0,80}\b(?:contactez|appelez|cliquez|consultez)\b)/iu,
);
/**
 * Une phrase qui commence par un verbe à l'impératif (« Vérifiez… », « Notez que… », « Assurez-vous… ») :
 * la consigne demande qu'aucune phrase ne s'adresse au lecteur. Les mots en « -ez » qui ne sont pas
 * des verbes sont écartés.
 */
const SENTENCE_IMPERATIVE = /(?:^|[.!?;:…]\s*|["«(]\s*)(\p{L}{2,}ez)(?![\p{L}\p{N}])/giu;
const NOT_A_VERB = new Set(["chez", "assez", "nez", "rez", "rodez", "tropez"]);

function addressesReader(text: string): boolean {
  if (CALL_TO_ACTION.test(text)) return true;
  return [...text.matchAll(SENTENCE_IMPERATIVE)].some(
    (match) => !NOT_A_VERB.has(match[1].toLowerCase()),
  );
}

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
function promotes(text: string, evidence: readonly string[]): boolean {
  return [...text.matchAll(PROMOTIONAL)].some((match) => {
    if (!EXCEPTIONAL.test(match[0])) return true;
    const before = /([\p{L}\p{N}]+)\s+$/u.exec(text.slice(0, match.index))?.[1];
    if (!before) return true;
    const quoted = new RegExp(
      `(?<![\\p{L}\\p{N}])${escapeRegExp(before)}\\s+${escapeRegExp(match[0])}(?![\\p{L}\\p{N}])`,
      "iu",
    );
    return !evidence.some((proof) => quoted.test(proof));
  });
}

export type ModelTextRejection = UnsafeModelText | "wording" | "advice" | "promotional";

/**
 * Pourquoi un texte de modèle ne peut pas s'afficher sur la fiche, ou `null` : `unsafeModelText`,
 * puis un mot que le site n'emploie pas (`wording`), une formule qui dit quoi faire de la vente ou
 * s'adresse au lecteur (`advice`), un mot promotionnel (`promotional`). `text` : sa forme affichée ;
 * `evidence` : ses passages sources, pour la seule tolérance d'« exceptionnel ».
 */
export function modelTextRejection(
  displayed: string,
  evidence: readonly string[] = [],
): ModelTextRejection | null {
  const text = normalizedForChecks(displayed);
  const unsafe = unsafeModelText(text);
  if (unsafe) return unsafe;
  const wording = text
    .replace(ALLOWED_ADVICE, " ")
    .replace(INSTITUTION_COUNSEL, " ")
    .replace(LEGAL_GUARANTEE, " ");
  if (FORBIDDEN_WORDING.test(wording)) return "wording";
  if (BIDDING_ADVICE.test(text) || addressesReader(text)) return "advice";
  if (promotes(text, evidence.map(normalizedForChecks))) return "promotional";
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
  return normalizedForChecks(text)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/** Mots de risque de `text` (« amiante », « expulsion »…) qu'aucun texte de `evidence` n'écrit. */
export function unsupportedRiskTerms(text: string, evidence: readonly string[]): string[] {
  const claimed = riskFolded(text);
  const proofs = evidence.map(riskFolded);
  return RISK_TERMS.filter(
    ([, claim, support]) => claim.test(claimed) && !proofs.some((proof) => support.test(proof)),
  ).map(([label]) => label);
}
