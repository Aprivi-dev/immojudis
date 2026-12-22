import "server-only";
import type { Json } from "@/integrations/supabase/types";
import { trimmedStringValue } from "@/lib/guards";
import {
  htmlToPlainText,
  MAX_RECEIVED_TEXT_CHARS,
} from "@/lib/information-agent-inbound/html-text";
import { removeOwnMessage } from "@/lib/information-agent-inbound/own-message";

export function jsonObject(value: Json | undefined): Record<string, Json | undefined> {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function asOptionalString(value: Json | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function boundedInboundError(error: unknown): string {
  const value = error instanceof Error ? error.message : "Traitement entrant impossible.";
  return value.replace(/[\r\n]+/g, " ").slice(0, 500);
}

/**
 * Début de l'historique cité : séparateurs des clients de messagerie, « Le … a écrit : » (sur une
 * ou deux lignes), « On … wrote: », et l'en-tête d'un message transféré ou cité, avec ou sans
 * adresse (« De : Jean Dupont », « From: Jean Dupont », suivi de « Envoyé / Sent / Date / Objet /
 * Subject / À / To »). Le texte qui suit n'est pas du professionnel : il porte nos propres valeurs.
 */
const QUOTED_HISTORY_START_PATTERNS: RegExp[] = [
  /^(?:-{2,}\s*(?:message d.origine|original message|forwarded message|message transféré)\s*-{2,}|le .+ a écrit\s*:|on .+ wrote\s*:|de\s*:\s*.+@.+)$/imu,
  // « Le jeu. 15 oct. 2026 à 10:32, Jean <\nj@x.fr> a écrit : » : la ligne est coupée.
  /^le [^\n]{3,200}\n(?!(?:le|on) )[^\n]{0,120}a écrit\s*:\s*$/imu,
  // En-tête Outlook ou Gmail sur plusieurs lignes, sans adresse sur la ligne « De : ».
  /^[ \t]*(?:de|from)\s*:[ \t]*\S[^\n]*\n(?:(?![ \t]*(?:de|from)\s*:)[^\n]*\n){0,4}?[ \t]*(?:envoy[ée]|sent|date|objet|subject|à|to)\s*:/imu,
  // En-tête aplati sur une seule ligne par la conversion du HTML.
  /^[ \t]*(?:de|from)\s*:[^\n]{0,200}?\b(?:envoy[ée]|sent)\s*:/imu,
  // Ligne « Envoyé : … » ou « Sent: … » qui ouvre l'en-tête d'un message cité.
  /^[ \t]*(?:envoy[ée]|sent)\s*:[^\n]{0,160}\n(?:[^\n]*\n){0,3}?[ \t]*(?:à|to|objet|subject|cc)\s*:/imu,
];

function firstIndexOf(patterns: RegExp[], bodyText: string): number {
  return Math.min(
    bodyText.length,
    ...patterns.flatMap((pattern) => pattern.exec(bodyText)?.index ?? []),
  );
}

/** Fin de ce que le professionnel vient d'écrire : historique cité d'un tiers ou signature, le premier venu. */
function replyEndIndex(bodyText: string): number {
  return firstIndexOf(
    [...QUOTED_HISTORY_START_PATTERNS, MOBILE_SIGNATURE_LINE_PATTERN, SIGNATURE_SEPARATOR_PATTERN],
    bodyText,
  );
}

export function replyTextForExtraction(bodyText: string): string {
  return ownLines(bodyText.slice(0, replyEndIndex(bodyText)));
}

/** La réponse et ce qui suit la signature, sans l'historique cité : une plainte peut être écrite sous la signature. */
export function replyTextWithSignature(bodyText: string): string {
  return ownLines(bodyText.slice(0, firstIndexOf(QUOTED_HISTORY_START_PATTERNS, bodyText)));
}

function ownLines(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n")
    .trim();
}

export function normalizeWhitespace(value: string): string {
  return value
    .replace(/[\t ]+/g, " ")
    .replace(/\s*\n\s*/g, " ")
    .trim();
}

/**
 * Caractères sans rendu : espaces de largeur nulle, marques de direction, trait d'union conditionnel,
 * BOM et « caractères de balise » (U+E0000 à U+E007F). Ils servent à couper un mot (« ne\u200b plus »)
 * pour échapper à une détection, ou à cacher des consignes à un modèle. Retirés dès l'entrée.
 */
const INVISIBLE_CHARACTERS =
  // eslint-disable-next-line no-misleading-character-class -- chaque caractère est retiré isolément
  /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\u{e0000}-\u{e007f}]/gu;

export function stripInvisibleCharacters(value: string): string {
  return value.replace(INVISIBLE_CHARACTERS, "");
}

/**
 * Remplace par une espace les caractères de contrôle (dont NUL, que Postgres refuse dans un texte) ; le
 * retour à la ligne et la tabulation sont gardés si `keepLineBreaks`.
 */
export function replaceControlCharacters(value: string, keepLineBreaks = false): string {
  let result = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    const control = code < 0x20 || code === 0x7f;
    result += control && !(keepLineBreaks && (code === 0x09 || code === 0x0a)) ? " " : char;
  }
  return result;
}

export const EMPTY_REPLY_TEXT = "Réponse reçue sans corps de texte.";
const MAX_BODY_CHARS = 16_000;

export type CleanedInboundReply = {
  /** Corps gardé et lu par toute la chaîne (règles, IA, arbitre, garde-fous de publication). */
  bodyText: string;
  /**
   * Tout ce qui a été reçu, texte et HTML, sauf nos propres phrases. Jamais gardé : on y cherche une opposition, un
   * refus de publier, une erreur de destinataire ou un report que le corps gardé ne montrerait pas.
   */
  receivedText: string;
};

/**
 * Réponse sans caractère invisible et, quand `sentText` (le corps de notre message) est connu, sans notre propre
 * message (`own-message.ts`).
 */
export function cleanInboundReply(
  text: string | null,
  html: string | null,
  sentText: string | null = null,
): CleanedInboundReply {
  const withoutOwnMessage = (body: string) =>
    sentText?.trim() ? removeOwnMessage(body, sentText, replyEndIndex) : body;
  const plainText = withoutOwnMessage(
    stripInvisibleCharacters(text?.replace(/\r\n?/g, "\n") ?? "")
      .slice(0, MAX_RECEIVED_TEXT_CHARS)
      .trim(),
  );
  const htmlText = stripInvisibleCharacters(htmlToPlainText(html ?? "", { keepQuotes: true }));
  const htmlReply = withoutOwnMessage(htmlText);
  const usesPlainText = Boolean(plainText && replyTextForExtraction(plainText));
  // Notre message n'est pas reconnu dans le HTML : ses citations sont celles d'un tiers, retirées.
  const htmlBody = () =>
    htmlReply === htmlText ? stripInvisibleCharacters(htmlToPlainText(html ?? "")) : htmlReply;
  const bodyText = (usesPlainText && plainText) || htmlBody() || plainText || EMPTY_REPLY_TEXT;
  return {
    bodyText: bodyText.slice(0, MAX_BODY_CHARS),
    receivedText: [plainText, htmlReply].filter(Boolean).join("\n\n"),
  };
}

export function cleanInboundBody(
  text: string | null,
  html: string | null,
  sentText: string | null = null,
): string {
  return cleanInboundReply(text, html, sentText).bodyText;
}

export function safeFilename(value: string) {
  const safe = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  return safe || "piece-jointe";
}

export function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    const string = trimmedStringValue(value);
    return string ? [string] : [];
  }
  return value.flatMap((item) => {
    const string = trimmedStringValue(item);
    return string ? [string] : [];
  });
}

export function excerptAround(value: string, index: number) {
  return value.slice(Math.max(0, index - 80), Math.min(value.length, index + 240)).trim();
}

export function normalizeEmail(value: string) {
  const input = value.trim();
  if (!input) return "";

  const angleStart = input.indexOf("<");
  const angleEnd = input.indexOf(">");
  if (angleStart !== -1 || angleEnd !== -1) {
    if (
      angleStart < 0 ||
      angleEnd !== input.length - 1 ||
      input.indexOf("<", angleStart + 1) !== -1 ||
      input.indexOf(">", angleEnd + 1) !== -1 ||
      /[<>;,]/.test(input.slice(0, angleStart))
    ) {
      return "";
    }
    const address = input.slice(angleStart + 1, angleEnd).trim();
    return SIMPLE_EMAIL_PATTERN.test(address) ? address.toLowerCase() : "";
  }
  return SIMPLE_EMAIL_PATTERN.test(input) ? input.toLowerCase() : "";
}

const SIMPLE_EMAIL_PATTERN =
  /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)*$/i;

const MOBILE_SIGNATURE_LINE_PATTERN =
  /^[ \t]*(?:sent from (?:my )?(?:iphone|ipad|android(?: phone)?|(?:mobile )?phone|mobile device|galaxy)|sent from mail for windows|get outlook for (?:android|ios)|envoy[ée] (?:de|depuis) mon (?:iphone|ipad|smartphone|t[ée]l[ée]phone(?: mobile)?|appareil(?: mobile)?(?: [^\r\n]+)*|application[^\r\n]*)|envoy[ée] avec l['’]application[^\r\n]*)[ \t]*$/imu;

const SIGNATURE_SEPARATOR_PATTERN = /^[ \t]*--[ \t]*$/mu;

export function mergeJsonObject(current: Json, extra: Record<string, Json>): Json {
  const base = current && typeof current === "object" && !Array.isArray(current) ? current : {};
  return { ...base, ...extra };
}
