import {
  escapePdfString,
  sanitizePdfText,
  wrapPdfText,
  wrapPdfTextClamped,
  writePdfDocument,
} from "@/lib/pdf-core";

type TextPdfInput = {
  title: string;
  lines: string[];
  headings?: readonly string[];
  footer?: string;
};

const PAGE_LINE_LIMIT = 42;
// A4 (595 pt) moins 50 pt de marge de chaque côté : largeur utile d'une ligne de texte.
const TEXT_WIDTH_PT = 495;
const BODY_SIZE = 10;
const TITLE_SIZE = 16;
const TITLE_MAX_LINES = 2;
const TITLE_MAX_CHARS = 200;
const FOOTER_SIZE = 8;
// Le numéro de page est écrit à x = 470 (50 + 420) : le pied de page ne doit pas le recouvrir.
const PAGE_NUMBER_OFFSET_PT = 420;
const FOOTER_WIDTH_PT = 410;
const FOOTER_LEADING_PT = 10;

export function createTextPdf({ title, lines, footer, headings = [] }: TextPdfInput): Uint8Array {
  const cleanedTitle = sanitizePdfText(title).slice(0, TITLE_MAX_CHARS);
  const pages = paginatePdfLines(lines, headings);
  if (pages.length === 0) pages.push([{ text: "Rapport Immojudis", heading: false }]);

  return writePdfDocument({
    title: cleanedTitle || "Rapport Immojudis",
    pages: pages.map((pageLines, index) => ({
      content: pageContent({
        title: index === 0 ? cleanedTitle : `${cleanedTitle} - suite`,
        lines: pageLines,
        pageNumber: index + 1,
        pageCount: pages.length,
        footer: footer ? sanitizePdfText(footer) : null,
      }),
    })),
  });
}

function pageContent({
  title,
  lines,
  pageNumber,
  pageCount,
  footer,
}: {
  title: string;
  lines: PdfLine[];
  pageNumber: number;
  pageCount: number;
  footer: string | null;
}): string {
  const out: string[] = [];

  out.push("BT", `/F1 ${TITLE_SIZE} Tf`, "50 792 Td");
  wrapPdfTextClamped(title, TITLE_SIZE, false, TEXT_WIDTH_PT, TITLE_MAX_LINES).forEach(
    (titleLine, index) => {
      if (index > 0) out.push("0 -18 Td");
      out.push(`(${escapePdfString(titleLine)}) Tj`);
    },
  );
  out.push(`/F1 ${BODY_SIZE} Tf`, "0 -28 Td");

  lines.forEach((line, index) => {
    if (index > 0) out.push("0 -15 Td");
    out.push(line.heading ? `/F2 ${BODY_SIZE} Tf` : `/F1 ${BODY_SIZE} Tf`);
    out.push(`(${escapePdfString(line.text)}) Tj`);
  });

  out.push("ET");
  out.push("BT");
  out.push(`/F1 ${FOOTER_SIZE} Tf`);
  out.push("50 36 Td");
  const footerLines = wrapPdfText(
    footer ?? "Immojudis - rapport indicatif, à vérifier dans les pièces officielles.",
    FOOTER_SIZE,
    false,
    FOOTER_WIDTH_PT,
  );
  footerLines.forEach((footerLine, index) => {
    if (index > 0) out.push(`0 -${FOOTER_LEADING_PT} Td`);
    out.push(`(${escapePdfString(footerLine)}) Tj`);
  });
  // Retour sur la première ligne du pied de page, puis décalage jusqu'au numéro de page.
  out.push(`${PAGE_NUMBER_OFFSET_PT} ${(footerLines.length - 1) * FOOTER_LEADING_PT} Td`);
  out.push(`(${pageNumber}/${pageCount}) Tj`);
  out.push("ET");

  return out.join("\n");
}

type PdfLine = { text: string; heading: boolean };

export function paginatePdfLines(lines: string[], headings: readonly string[] = []): PdfLine[][] {
  const headingSet = new Set(headings.map(sanitizePdfText));
  const blocks = lines
    .map(sanitizePdfText)
    .filter(Boolean)
    .map((text) => {
      const heading = headingSet.has(text);
      return { lines: splitLongLine(text, heading), heading };
    });
  const pages: PdfLine[][] = [];
  let page: PdfLine[] = [];
  const nextPage = () => {
    if (page.length) pages.push(page);
    page = [];
  };
  blocks.forEach((block, index) => {
    const following = blocks[index + 1];
    const followingSize =
      block.heading && following
        ? following.lines.length + block.lines.length <= PAGE_LINE_LIMIT
          ? following.lines.length
          : 1
        : 0;
    const gap = block.heading && page.length ? 1 : 0;
    const required =
      block.lines.length > PAGE_LINE_LIMIT && !block.heading
        ? 1
        : Math.min(PAGE_LINE_LIMIT, block.lines.length + followingSize);
    if (page.length && page.length + gap + required > PAGE_LINE_LIMIT) nextPage();
    if (block.heading && page.length) page.push({ text: "", heading: false });
    for (const text of block.lines) {
      if (page.length === PAGE_LINE_LIMIT) nextPage();
      page.push({ text, heading: block.heading });
    }
  });
  nextPage();
  return pages;
}

/** Coupe une ligne de corps de texte selon sa largeur réelle en Helvetica, sur les espaces. */
function splitLongLine(line: string, bold: boolean): string[] {
  return wrapPdfText(line, BODY_SIZE, bold, TEXT_WIDTH_PT);
}
