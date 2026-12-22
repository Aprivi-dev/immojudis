import "server-only";
import { Parser } from "htmlparser2";

const MAX_HTML_BODY_CHARS = 500_000;
/** Texte reçu lu au plus, avant le retrait de notre propre message : le même pour un message en texte ou en HTML. */
export const MAX_RECEIVED_TEXT_CHARS = 60_000;
const HTML_LINE_BREAK_TAGS = new Set([
  "blockquote",
  "br",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "p",
  "tr",
]);

/** Style qui masque un élément à l'écran : texte caché pour le lecteur, lu par un outil automatique. */
const HIDDEN_STYLE_PATTERN =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:\.0+)?\s*(?:;|$)|font-size\s*:\s*0(?:px|pt|em|rem|%)?\s*(?:;|$)|mso-hide\s*:\s*all|(?:max-)?height\s*:\s*0(?:px|pt|em|rem|%)?\s*(?:;|$)[^]*overflow\s*:\s*hidden|(?:max-)?width\s*:\s*0(?:px|pt|em|rem|%)?\s*(?:;|$)[^]*overflow\s*:\s*hidden|text-indent\s*:\s*-\d{3,})/i;

function isHiddenHtmlElement(tag: string, attributes: Record<string, string>): boolean {
  if (tag === "script" || tag === "style" || tag === "template" || tag === "noscript") return true;
  if (tag === "head" || tag === "title") return true;
  if ("hidden" in attributes) return true;
  return HIDDEN_STYLE_PATTERN.test(attributes.style ?? "");
}

/** Éléments sans contenu : ils ne gardent pas d'état « caché » ouvert. */
const VOID_HTML_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

/** Bornes d'une citation dans le texte en cours d'écriture (caractères de contrôle, absents du texte reçu). */
const QUOTE_OPEN = "\u0001";
const QUOTE_CLOSE = "\u0002";
const QUOTE_BOUNDS = new RegExp(`[${QUOTE_OPEN}${QUOTE_CLOSE}]`, "gu");

/** Remplace les bornes par des chevrons, comme la version texte d'un message. */
function quoteWithChevrons(text: string): string {
  let depth = 0;
  return text
    .split("\n")
    .map((line) => {
      depth += line.split(QUOTE_OPEN).length - line.split(QUOTE_CLOSE).length;
      const content = line.replaceAll(QUOTE_OPEN, "").replaceAll(QUOTE_CLOSE, "");
      return depth > 0 && content.trim() ? `${">".repeat(depth)} ${content.trim()}` : content;
    })
    .join("\n");
}

/**
 * Texte lisible d'un message HTML. Les citations sont retirées, ou gardées avec des chevrons (`keepQuotes`) pour
 * que notre propre message y soit reconnu et que ce qui y est ajouté soit lu.
 */
export function htmlToPlainText(value: string, { keepQuotes = false } = {}) {
  let output = "";
  let suppressedDepth = 0;
  // Pour chaque élément ouvert : a-t-il été masqué (script, style, display:none, hidden…) ?
  const hiddenStack: boolean[] = [];
  let quotedDepth = 0;
  const outlookDivStack: boolean[] = [];
  const append = (text: string) => {
    if (output.length >= MAX_RECEIVED_TEXT_CHARS) return;
    output += text.slice(0, MAX_RECEIVED_TEXT_CHARS - output.length);
  };
  const parser = new Parser(
    {
      onopentag(name, attributes) {
        const tag = name.toLowerCase();
        if (!VOID_HTML_TAGS.has(tag)) {
          const hidden = isHiddenHtmlElement(tag, attributes);
          hiddenStack.push(hidden);
          if (hidden) suppressedDepth += 1;
        }
        if (suppressedDepth > 0 && tag !== "div" && tag !== "blockquote") {
          // Contenu masqué : rien à écrire, mais les piles de citations restent équilibrées.
        } else if (tag === "div") {
          const isOutlookQuote = isQuotedHtmlContainer(attributes);
          outlookDivStack.push(isOutlookQuote);
          if (isOutlookQuote && !keepQuotes) {
            quotedDepth += 1;
          } else if (suppressedDepth === 0 && quotedDepth === 0) {
            append("\n");
          }
        } else if (tag === "blockquote") {
          if (!keepQuotes) quotedDepth += 1;
          else if (suppressedDepth === 0) append(`\n${QUOTE_OPEN}\n`);
        } else if (suppressedDepth === 0 && quotedDepth === 0 && HTML_LINE_BREAK_TAGS.has(tag)) {
          append("\n");
        }
      },
      ontext(text) {
        if (suppressedDepth === 0 && quotedDepth === 0) append(text.replace(QUOTE_BOUNDS, " "));
      },
      onclosetag(name) {
        const tag = name.toLowerCase();
        if (!VOID_HTML_TAGS.has(tag) && hiddenStack.length) {
          if (hiddenStack.pop()) suppressedDepth = Math.max(0, suppressedDepth - 1);
        }
        if (suppressedDepth > 0 && tag !== "div" && tag !== "blockquote") {
          // Fin d'un élément dans une zone masquée : rien à écrire.
        } else if (tag === "div") {
          const wasOutlookQuote = outlookDivStack.pop() ?? false;
          if (wasOutlookQuote && !keepQuotes) {
            quotedDepth = Math.max(0, quotedDepth - 1);
          } else if (suppressedDepth === 0 && quotedDepth === 0) {
            append("\n");
          }
        } else if (tag === "blockquote") {
          if (!keepQuotes) quotedDepth = Math.max(0, quotedDepth - 1);
          else if (suppressedDepth === 0) append(`\n${QUOTE_CLOSE}\n`);
        } else if (suppressedDepth === 0 && quotedDepth === 0 && HTML_LINE_BREAK_TAGS.has(tag)) {
          append("\n");
        }
      },
    },
    { decodeEntities: true },
  );
  parser.end(value.slice(0, MAX_HTML_BODY_CHARS));
  return quoteWithChevrons(output)
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isQuotedHtmlContainer(attributes: Record<string, string>): boolean {
  const id = attributes.id?.trim().toLowerCase() ?? "";
  const classes = new Set(
    (attributes.class?.toLowerCase().match(/[a-z0-9_-]+/g) ?? []).map((value) => value.trim()),
  );
  return (
    id === "divrplyfwdmsg" ||
    classes.has("gmail_quote") ||
    classes.has("gmail_attr") ||
    classes.has("yahoo_quoted") ||
    classes.has("protonmail_quote") ||
    classes.has("moz-cite-prefix")
  );
}
