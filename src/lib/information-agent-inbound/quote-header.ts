/**
 * En-tête de citation : ce qu'une messagerie écrit au-dessus du message auquel on répond (« Le …, X a écrit : »,
 * « De : / Envoyé : / À : / Objet : », « -----Message d'origine----- »). Seule description, lue de deux façons :
 *   * `text.ts` cherche dans un texte où commence l'historique (`QUOTED_HISTORY_START_PATTERNS`), pour ne pas lire la
 *     suite : dans le doute, il coupe ;
 *   * `own-message.ts` délimite l'en-tête ligne par ligne (`quoteHeader`), pour le retirer avec notre message : dans
 *     le doute, il garde.
 * Dans les deux cas, une phrase ou un champ écrit par le professionnel juste au-dessus n'en fait pas partie.
 */

/**
 * Début de l'historique cité : séparateurs des clients de messagerie, « Le … a écrit : » (sur une
 * ou deux lignes), « On … wrote: », et l'en-tête d'un message transféré ou cité, avec ou sans
 * adresse (« De : Jean Dupont », « From: Jean Dupont », suivi de « Envoyé / Sent / Date / Objet /
 * Subject / À / To »). Le texte qui suit n'est pas du professionnel : il porte nos propres valeurs.
 */
export const QUOTED_HISTORY_START_PATTERNS: RegExp[] = [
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

const QUOTE_FIELD_NAMES = String.raw`(?:de|from|exp[ée]diteur|envoy[ée](?:\s+le)?|sent|date|[àa]|to|cc|objet|subject|r[ée]pondre\s+[àa]|reply-to|importance|pi[èe]ces?\s+jointes?|attachments?)[*_]*\s*:`;
const QUOTE_FIELD_RE = new RegExp(String.raw`^[>\s*_]*${QUOTE_FIELD_NAMES}`, "iu");
const QUOTE_SENDER_RE = /^[>\s*_]*(?:de|from|exp[ée]diteur)[*_]*\s*:/iu;
/** En-tête aplati sur une ligne : un deuxième champ y suit l'expéditeur. */
const QUOTE_FIELD_WITHIN_RE = new RegExp(String.raw`:.*\s[*_]*${QUOTE_FIELD_NAMES}`, "iu");
const QUOTE_SEPARATOR_RE = /^[>\s]*(?:-{2,}[^-\n]{3,40}-{2,}|_{10,})\s*$/u;
const QUOTE_SENTENCE_START_RE = /^[>\s]*(?:le|on)\s/iu;
const QUOTE_SENTENCE_END_RE = /(?:a\s+[ée]crit|wrote)\s*:\s*$/iu;
const QUOTE_SENTENCE_MAX_LINES = 3;
export const QUOTE_HEADER_MAX_LINES = 10;
/** Au-delà, une ligne n'est plus un champ d'en-tête : sa lecture reste bornée en temps. */
export const QUOTE_LINE_MAX_CHARS = 400;

/** Ligne d'une réponse ; `own` : elle est de notre message. */
type QuotedLine = { text: string; own: boolean };

/** Ligne réellement vide, chevrons de citation à part. */
export const isEmpty = (line: QuotedLine) => /^[>\s]*$/u.test(line.text);

type QuoteHeader = { end: number; sender: string };

/**
 * En-tête de citation qui commence à la ligne `at`, ou null : une phrase (« Le …, X a écrit : »), ou un champ
 * d'expéditeur et au moins un autre champ. « Date : … » ou « Objet : … » seuls sont une réponse du professionnel.
 */
export function quoteHeader(lines: QuotedLine[], at: number): QuoteHeader | null {
  if (QUOTE_SENTENCE_START_RE.test(lines[at]!.text)) {
    for (let end = at; end < Math.min(lines.length, at + QUOTE_SENTENCE_MAX_LINES); end += 1) {
      if (lines[end]!.own) return null;
      // L'en-tête coupé par la messagerie continue sans ligne vide ni nouveau début : avant, c'est la réponse.
      if (end > at && (isEmpty(lines[end]!) || QUOTE_SENTENCE_START_RE.test(lines[end]!.text)))
        return null;
      if (QUOTE_SENTENCE_END_RE.test(lines[end]!.text)) {
        const sentence = lines.slice(at, end + 1).map((line) => line.text);
        return { end: end + 1, sender: sentence.join(" ") };
      }
    }
    return null;
  }
  const limit = Math.min(lines.length, at + QUOTE_HEADER_MAX_LINES);
  let sender: string | null = null;
  let fields = 0;
  let end = at;
  for (let next = at; next < limit; next += 1) {
    const { text, own } = lines[next]!;
    // L'en-tête s'arrête à notre première ligne.
    if (own) break;
    if (QUOTE_FIELD_RE.test(text)) {
      // L'en-tête s'ouvre par son expéditeur, nommé une seule fois : un champ écrit au-dessus est la réponse.
      if (QUOTE_SENDER_RE.test(text) ? sender !== null : sender === null) return null;
      fields += QUOTE_FIELD_WITHIN_RE.test(text.slice(0, QUOTE_LINE_MAX_CHARS)) ? 2 : 1;
      if (sender === null && QUOTE_SENDER_RE.test(text)) sender = text;
      end = next + 1;
    } else if (!isEmpty(lines[next]!) && !(fields === 0 && QUOTE_SEPARATOR_RE.test(text))) {
      break;
    }
  }
  return sender !== null && fields > 1 ? { end, sender } : null;
}
