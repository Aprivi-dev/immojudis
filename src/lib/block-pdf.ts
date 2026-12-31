import {
  escapePdfString,
  pdfNumber,
  sanitizePdfText,
  textWidthPt,
  wrapPdfText,
  wrapPdfTextClamped,
  writePdfDocument,
  type PdfBookmark,
  type PdfLinkArea,
} from "@/lib/pdf-core";

/**
 * Document PDF composé de blocs, en A4. Les titres, les en-têtes de colonne et les montants du
 * bandeau s'arrêtent à trois lignes (« … ») ; tout autre texte est imprimé en entier.
 */
export type BlockPdfInput = {
  /** Titre du fichier, repris en tête de page à partir de la deuxième. */
  title: string;
  /** En tête de la première page, à la place du titre. */
  firstPageHeader: string;
  /** À droite de l'en-tête, sur toutes les pages. */
  headerRight: string;
  footer: string;
  blocks: PdfBlock[];
};

export type PdfBlock =
  /** Titre du document ou titre de page : chacun crée un signet. */
  | { type: "documentTitle" | "pageTitle"; text: string }
  | { type: "heading"; text: string }
  | { type: "paragraph"; text: string }
  | { type: "note"; text: string }
  | { type: "list"; items: string[] }
  | { type: "pairs"; rows: { label: string; value: string }[] }
  | PdfTable
  | PdfFigure
  /** Adresse imprimée en entier, cliquable si elle est en http ou https. */
  | { type: "link"; url: string }
  | { type: "pageBreak"; dense?: boolean };

export type PdfTable = {
  type: "table";
  title?: string;
  /** Sous le titre, avant l'en-tête : comment lire le tableau. */
  intro?: string;
  /** Largeurs en points, 495 au plus au total. */
  columns: { header: string; width: number; align?: "right" }[];
  rows: PdfCell[][];
  total?: PdfCell[];
  /**
   * Adresse web de chaque rangée, en petit sous ses cellules, sur la largeur du tableau ; `text` :
   * imprimé à la place de l'adresse.
   */
  links?: (PdfRowLink | null)[];
  /** Rangées à garder au moins avec l'en-tête ; 2 par défaut. */
  minRows?: number;
  /** Petits caractères et rangées serrées. */
  compact?: boolean;
};

type PdfRowLink = { url: string; text?: string };

/**
 * `text` en liste : un retour à la ligne avant chaque élément. `mark` : carré plein, à demi plein ou
 * vide avant le texte, lisible sans la couleur.
 */
export type PdfCell = string | { text: string | string[]; bold?: boolean; mark?: PdfMark };
type PdfMark = "full" | "half" | "empty";

/** Bandeau : un montant en grand, d'autres à sa droite, puis des phrases sur toute la largeur. */
type PdfFigure = {
  type: "figure";
  label: string;
  amount?: string;
  asides: { label: string; amount: string }[];
  notes: string[];
};

const LEFT = 50;
const RIGHT = 545;
const WIDTH = RIGHT - LEFT;
const TOP = 780;
const BOTTOM = 72;
const PAGE_HEIGHT = TOP - BOTTOM;
const HEADER_Y = 806;
const FOOTER_Y = 40;

// Palette de `src/styles.css`, en composantes PDF de 0 à 1.
const INK = "0.271 0.125 0.102";
const MUTED = "0.427 0.31 0.263";
const ACCENT = "0.561 0.271 0.149";
const WARNING = "0.541 0.302 0.024";
const RULE = "0.804 0.749 0.639";
const BAND_FILL = "0.961 0.945 0.902";
const TOTAL_FILL = "0.902 0.863 0.769";

type TextStyle = { size: number; leading: number; bold: boolean; color: string };
const DOCUMENT_TITLE: TextStyle = { size: 20, leading: 24, bold: true, color: INK };
const PAGE_TITLE: TextStyle = { size: 16, leading: 20, bold: true, color: INK };
const HEADING: TextStyle = { size: 12, leading: 16, bold: true, color: INK };
const BODY: TextStyle = { size: 10, leading: 14, bold: false, color: INK };
const NOTE: TextStyle = { size: 9, leading: 12, bold: false, color: MUTED };
const TABLE: TextStyle = { size: 9.5, leading: 13, bold: false, color: INK };
const COMPACT_TABLE: TextStyle = { ...TABLE, size: 9, leading: 11 };
const ROW_LINK: TextStyle = { ...NOTE, size: 7.5, leading: 9.5 };
const FIGURE: TextStyle = { size: 30, leading: 38, bold: true, color: ACCENT };
const ASIDE: TextStyle = { size: 15, leading: 19, bold: true, color: INK };

/** Le corps du texte courant et l'air autour. */
type Density = { body: TextStyle; headingGap: number; paragraphGap: number; rowPadding: number };
const NORMAL: Density = { body: BODY, headingGap: 16, paragraphGap: 6, rowPadding: 2 };
const DENSE: Density = {
  body: { ...BODY, size: 9, leading: 11 },
  headingGap: 11,
  paragraphGap: 4,
  rowPadding: 1.25,
};

const CLAMPED_LINES = 3;
const BULLET_INDENT = 12;
const BAND_PADDING = 14;
const FIGURE_WIDTH = 270;
const MARK_SIZE = 6;
const MARK_INDENT = 11;
const CONTINUED = " (suite)";

/**
 * Tranche horizontale du document, la plus petite chose que la pagination déplace. Entre deux
 * tranches, l'espace est le plus grand de `after` et `before` ; il disparaît en haut de page.
 */
type Strip = {
  height: number;
  before: number;
  after: number;
  draw: (page: Canvas, top: number) => void;
  /** Nombre de tranches suivantes qui doivent rester sur la même page. */
  keepNext: number;
  /** Titre ou en-tête de tableau : n'a de sens que suivi de contenu. */
  lead?: boolean;
  breakBefore?: boolean;
  bookmark?: string;
  /** Sur l'aplat du bandeau. */
  band?: boolean;
  /** Tranches à répéter en haut de la page quand celle-ci y commence. */
  repeat?: Strip[];
  /** Coupe une tranche plus haute qu'une page ; la première partie tient dans `height`. */
  split?: (height: number) => [Strip, Strip] | null;
};

export function createBlockPdf(input: BlockPdfInput): Uint8Array {
  const pages = paginate(layoutBlocks(input.blocks));
  const title = sanitizePdfText(input.title);
  const headerRight = sanitizePdfText(input.headerRight);
  const headerLeftWidth = WIDTH - textWidthPt(headerRight, NOTE.size, NOTE.bold) - 20;
  const bookmarks: PdfBookmark[] = [];

  return writePdfDocument({
    title,
    pages: pages.map((placed, index) => {
      const canvas = new Canvas();
      const header = index === 0 ? sanitizePdfText(input.firstPageHeader) : title;
      canvas.text(LEFT, HEADER_Y, oneLine(header, NOTE, headerLeftWidth), NOTE);
      canvas.textRight(RIGHT, HEADER_Y, headerRight, NOTE);

      drawBands(canvas, placed);
      for (const { strip, top } of placed) {
        strip.draw(canvas, top);
        if (strip.bookmark) bookmarks.push({ title: strip.bookmark, page: index, y: top + 10 });
      }

      const pageNumber = `${index + 1}/${pages.length}`;
      const footerWidth = WIDTH - textWidthPt(pageNumber, NOTE.size, NOTE.bold) - 10;
      const footer = clamped(input.footer, NOTE, footerWidth);
      footer.forEach((line, lineIndex) => {
        canvas.text(LEFT, FOOTER_Y + (footer.length - 1 - lineIndex) * NOTE.leading, line, NOTE);
      });
      canvas.textRight(RIGHT, FOOTER_Y, pageNumber, NOTE);
      return { content: canvas.content(), links: canvas.links };
    }),
    bookmarks,
  });
}

// --- Mise en page des blocs ---------------------------------------------------------------------

function layoutBlocks(blocks: PdfBlock[]): Strip[] {
  const strips: Strip[] = [];
  let breakBefore = false;
  let density = NORMAL;
  for (const block of blocks) {
    if (block.type === "pageBreak") {
      breakBefore = true;
      density = block.dense ? DENSE : NORMAL;
      continue;
    }
    const [first, ...rest] = layoutBlock(block, density);
    if (!first) continue;
    // Une note ou une adresse complète ce qui la précède : elle n'en est pas séparée.
    const previous = strips.at(-1);
    if ((block.type === "note" || block.type === "link") && previous && !breakBefore) {
      strips[strips.length - 1] = { ...previous, keepNext: Math.max(1, previous.keepNext) };
    }
    strips.push(breakBefore ? { ...first, breakBefore } : first, ...rest);
    breakBefore = false;
  }
  return strips;
}

function layoutBlock(
  block: Exclude<PdfBlock, { type: "pageBreak" }>,
  { body, headingGap, paragraphGap, rowPadding }: Density,
): Strip[] {
  switch (block.type) {
    case "documentTitle":
      return titleStrips(block.text, DOCUMENT_TITLE, 24, true);
    case "pageTitle":
      return titleStrips(block.text, PAGE_TITLE, 24, true);
    case "heading":
      return titleStrips(block.text, HEADING, headingGap, false);
    case "paragraph":
      return textStrips(block.text, body, { after: paragraphGap });
    case "note":
      return textStrips(block.text, NOTE);
    case "list":
      return block.items.flatMap((item) => listItemStrips(item, body));
    case "pairs":
      return block.rows.map(({ label, value }, index, rows) => ({
        ...rowStrip({
          cells: [
            { x: LEFT, width: 150, style: { ...body, color: MUTED }, text: label },
            { x: LEFT + 165, width: WIDTH - 165, style: body, text: value },
          ],
          padding: rowPadding,
        }),
        after: index === rows.length - 1 ? paragraphGap : 0,
        // Une fiche se lit d'un bloc : elle change de page entière quand elle y tient.
        keepNext: index === rows.length - 1 ? 0 : 1,
      }));
    case "table":
      return tableStrips(block);
    case "figure":
      return figureStrips(block);
    case "link":
      return linkStrips(block.url);
  }
}

function titleStrips(text: string, style: TextStyle, before: number, bookmark: boolean): Strip[] {
  const clean = sanitizePdfText(text);
  if (!clean) return [];
  const lines = clamped(clean, style, WIDTH);
  return [
    {
      height: lines.length * style.leading,
      before,
      after: 6,
      keepNext: 2,
      lead: true,
      bookmark: bookmark ? clean : undefined,
      draw: (page, top) => page.lines(LEFT, top, lines, style),
    },
  ];
}

type TextFrame = {
  left?: number;
  right?: number;
  after?: number;
  decorate?: (page: Canvas, top: number, line: string, index: number) => void;
};

function textStrips(
  text: string,
  style: TextStyle,
  { left = LEFT, right = RIGHT, after = 6, decorate }: TextFrame = {},
): Strip[] {
  if (!sanitizePdfText(text)) return [];
  return wrapped(text, style, right - left).map((line, index, lines) => ({
    height: style.leading,
    before: 0,
    after: index === lines.length - 1 ? after : 0,
    // Ni première ni dernière ligne isolée.
    keepNext: index < lines.length - 1 && (index === 0 || index === lines.length - 2) ? 1 : 0,
    draw: (page, top) => {
      decorate?.(page, top, line, index);
      page.lines(left, top, [line], style);
    },
  }));
}

function listItemStrips(item: string, body: TextStyle): Strip[] {
  return textStrips(item, body, {
    left: LEFT + BULLET_INDENT,
    after: 3,
    decorate: (page, top, _line, index) => {
      if (index === 0) page.lines(LEFT + 2, top, ["•"], body);
    },
  });
}

function linkStrips(url: string): Strip[] {
  const target = webAddress(url);
  return textStrips(url, NOTE, {
    decorate: (page, top, line) => target && page.linkArea(LEFT, top, line, NOTE, target),
  });
}

/** Adresse http(s) en ASCII, ou `null` : les autres protocoles ne sont jamais cliquables. */
function webAddress(url: string): string | null {
  const parsed = URL.parse(url.trim());
  return parsed && /^https?:$/.test(parsed.protocol) ? parsed.href : null;
}

function figureStrips({ label, amount, asides, notes }: PdfFigure): Strip[] {
  const left = LEFT + BAND_PADDING;
  const asideLeft = left + FIGURE_WIDTH;
  const asideWidth = RIGHT - BAND_PADDING - asideLeft;
  const mainLines = [
    ...styled(clamped(label, HEADING, FIGURE_WIDTH - 15), HEADING),
    ...(amount ? styled(clamped(amount, FIGURE, FIGURE_WIDTH - 15), FIGURE) : []),
  ];
  const asideGroups = asides.map((aside) => [
    ...styled(clamped(aside.label, NOTE, asideWidth), NOTE),
    ...styled(clamped(aside.amount, ASIDE, asideWidth), ASIDE),
  ]);
  const asideHeights = asideGroups.map(linesHeight);
  const headHeight = Math.max(
    linesHeight(mainLines),
    asideHeights.reduce((sum, height) => sum + height, 0) + Math.max(0, asides.length - 1) * 6,
  );

  const head: Strip = {
    height: BAND_PADDING + headHeight,
    before: 12,
    after: 0,
    keepNext: 0,
    draw: (page, top) => {
      drawStyledLines(page, left, top - BAND_PADDING, mainLines);
      let asideTop = top - BAND_PADDING;
      asideGroups.forEach((group, index) => {
        drawStyledLines(page, asideLeft, asideTop, group);
        asideTop -= asideHeights[index] + 6;
      });
    },
  };
  const noteStrips = notes.flatMap((note) =>
    textStrips(note, BODY, { left, right: RIGHT - BAND_PADDING, after: 3 }),
  );
  return [head, ...noteStrips].map((strip, index, all) => {
    const last = index === all.length - 1;
    return {
      ...strip,
      height: strip.height + (last ? BAND_PADDING - 3 : 0),
      before: index === 1 ? 8 : strip.before,
      after: last ? 14 : strip.after,
      keepNext: last ? 0 : 1,
      band: true,
    };
  });
}

type StyledLine = { text: string; style: TextStyle };

function styled(lines: string[], style: TextStyle): StyledLine[] {
  return lines.map((text) => ({ text, style }));
}

function linesHeight(lines: StyledLine[]): number {
  return lines.reduce((sum, line) => sum + line.style.leading, 0);
}

function drawStyledLines(page: Canvas, x: number, top: number, lines: StyledLine[]) {
  let y = top;
  for (const { text, style } of lines) {
    page.lines(x, y, [text], style);
    y -= style.leading;
  }
}

function tableStrips({
  title,
  intro = "",
  columns,
  rows,
  total,
  links = [],
  minRows = 2,
  compact = false,
}: PdfTable): Strip[] {
  if (columns.reduce((sum, column) => sum + column.width, 0) > WIDTH) {
    throw new RangeError(`Tableau plus large que la page (${WIDTH} pt)`);
  }
  if (!rows.length && !total) return [];

  const style = compact ? COMPACT_TABLE : TABLE;
  const padding = compact ? 3 : 5;
  let x = LEFT;
  const slots = columns.map(({ width, align }) => {
    const slot = { x: x + 6, width: width - 12, right: align === "right" };
    x += width;
    return slot;
  });
  const row = (cells: PdfCell[], bold: boolean) =>
    slots.map((slot, index) => {
      const cell = cells[index] ?? "";
      const content = typeof cell === "string" ? { text: cell } : cell;
      return { ...slot, ...content, style: { ...style, bold: bold || Boolean(content.bold) } };
    });

  const headerCells = row(
    columns.map(({ header }) => header),
    true,
  ).map((cell) => ({ ...cell, clamp: true }));
  const header: Strip = {
    ...rowStrip({ cells: headerCells, padding, ruleBelow: INK }),
    // Les tranches du tableau seulement : jamais le bloc qui le suit.
    keepNext: Math.min(minRows, rows.length),
    lead: true,
  };
  const titles = title ? titleStrips(title, HEADING, 16, false) : [];
  // `lead` : comme le titre, sans intérêt loin de l'en-tête.
  const introStrips = textStrips(intro, NOTE).map((strip) => ({
    ...strip,
    keepNext: 1,
    lead: true,
  }));
  const continuedTitle = title
    ? oneLine(
        sanitizePdfText(title),
        HEADING,
        WIDTH - textWidthPt(CONTINUED, HEADING.size, HEADING.bold),
      ) + CONTINUED
    : "";
  const repeat = [...titleStrips(continuedTitle, HEADING, 16, false), header];

  const body = rows.map((cells, index) =>
    rowStrip({
      cells: row(cells, false),
      padding,
      ruleBelow: RULE,
      link: links[index] ?? undefined,
    }),
  );
  if (total) {
    // Une addition se lit d'un bloc : elle change de page entière quand elle y tient.
    for (const strip of [header, ...body]) strip.keepNext = Math.max(1, strip.keepNext);
    body.push(rowStrip({ cells: row(total, true), padding, ruleAbove: INK, fill: TOTAL_FILL }));
  }
  body[body.length - 1].after = 12;
  return [...titles, ...introStrips, header, ...body.map((strip) => ({ ...strip, repeat }))];
}

type RowCell = {
  x: number;
  width: number;
  style: TextStyle;
  text: string | string[];
  right?: boolean;
  mark?: PdfMark;
  clamp?: boolean;
};
type RowFrame = {
  padding: number;
  ruleBelow?: string;
  ruleAbove?: string;
  fill?: string;
  link?: PdfRowLink;
};

function rowStrip({ cells, ...frame }: RowFrame & { cells: RowCell[] }): Strip {
  return rowLinesStrip(
    cells.map((cell) => {
      const indent = cell.mark ? MARK_INDENT : 0;
      const wrap = cell.clamp ? clamped : wrapped;
      const color = cell.mark && cell.mark !== "empty" ? WARNING : cell.style.color;
      return {
        ...cell,
        x: cell.x + indent,
        width: cell.width - indent,
        style: { ...cell.style, color },
        lines: [cell.text].flat().flatMap((text) => wrap(text, cell.style, cell.width - indent)),
      };
    }),
    frame,
  );
}

function rowLinesStrip(cells: (RowCell & { lines: string[] })[], frame: RowFrame): Strip {
  const leading = Math.max(...cells.map((cell) => cell.style.leading));
  const lineCount = Math.max(...cells.map((cell) => cell.lines.length));
  const linkLeft = LEFT + 6;
  const linkLines = frame.link
    ? wrapped(frame.link.text ?? frame.link.url, ROW_LINK, RIGHT - 6 - linkLeft)
    : [];
  const linkTarget = frame.link ? webAddress(frame.link.url) : null;
  const height = lineCount * leading + linkLines.length * ROW_LINK.leading + 2 * frame.padding;
  return {
    height,
    before: 0,
    after: 0,
    keepNext: 0,
    draw: (page, top) => {
      if (frame.fill) page.rect(LEFT, top - height, WIDTH, height, frame.fill);
      if (frame.ruleAbove) page.rule(LEFT, RIGHT, top, 1, frame.ruleAbove);
      if (frame.ruleBelow) page.rule(LEFT, RIGHT, top - height, 0.5, frame.ruleBelow);
      for (const { x, width, lines, style, right, mark } of cells) {
        const cellTop = top - frame.padding;
        if (mark) page.mark(x - MARK_INDENT, cellTop, mark, style);
        if (right) page.linesRight(x + width, cellTop, lines, style);
        else page.lines(x, cellTop, lines, style);
      }
      linkLines.forEach((line, index) => {
        const lineTop = top - frame.padding - lineCount * leading - index * ROW_LINK.leading;
        page.lines(linkLeft, lineTop, [line], ROW_LINK);
        if (linkTarget) page.linkArea(linkLeft, lineTop, line, ROW_LINK, linkTarget);
      });
    },
    split: (available) => {
      const kept = Math.floor((available - 2 * frame.padding) / leading);
      if (kept < 1 || kept >= lineCount) return null;
      const part = (start: number, end?: number) =>
        rowLinesStrip(
          cells.map((cell) => ({
            ...cell,
            mark: start === 0 ? cell.mark : undefined,
            lines: cell.lines.slice(start, end),
          })),
          // L'adresse suit la fin de la rangée.
          end == null ? frame : { ...frame, link: undefined },
        );
      return [part(0, kept), part(kept)];
    },
  };
}

// --- Pagination ---------------------------------------------------------------------------------

type PlacedStrip = { strip: Strip; top: number };

function paginate(source: Strip[]): PlacedStrip[][] {
  const strips = [...source];
  let page: PlacedStrip[] = [];
  const pages = [page];
  let cursor = TOP;
  /** Rien d'autre sur la page que des tranches répétées : en changer ne gagnerait pas de place. */
  let fresh = true;

  const place = (strip: Strip) => {
    const previous = page.at(-1)?.strip;
    const top = cursor - (previous ? gapBetween(previous, strip) : 0);
    page.push({ strip, top });
    cursor = top - strip.height;
  };
  const startPage = (next: Strip) => {
    page = [];
    pages.push(page);
    cursor = TOP;
    next.repeat?.forEach(place);
    fresh = true;
  };
  const heightAfter = (previous: Strip | undefined, group: Strip[]) =>
    group.reduce((sum, strip, index) => {
      const before = index ? group[index - 1] : previous;
      return sum + (before ? gapBetween(before, strip) : 0) + strip.height;
    }, 0);
  const fits = (group: Strip[]) =>
    heightAfter(page.at(-1)?.strip, group) <= cursor - BOTTOM + 0.001;

  let index = 0;
  while (index < strips.length) {
    const strip = strips[index];
    if (strip.breakBefore && !fresh) startPage(strip);
    const group = strips.slice(index, keptTogetherEnd(strips, index) + 1);
    const fitsOnOnePage =
      heightAfter(undefined, [...(strip.repeat ?? []), ...group]) <= PAGE_HEIGHT;
    if (!fits(group) && !fresh && fitsOnOnePage) startPage(strip);

    let count = 1;
    if (!fits(group)) {
      // Groupe plus haut qu'une page : au moins les titres avec le premier contenu, coupé au besoin.
      while (strips[index + count - 1].lead && index + count < strips.length) count += 1;
      if (!fits(strips.slice(index, index + count)) && !fresh) startPage(strip);
      const last = index + count - 1;
      if (!fits(strips.slice(index, last + 1))) {
        const taken = heightAfter(page.at(-1)?.strip, strips.slice(index, last + 1));
        const tall = strips[last];
        const parts = tall.split?.(cursor - BOTTOM - (taken - tall.height));
        if (parts) {
          const { before, after, keepNext, repeat } = tall;
          strips.splice(last, 1, { ...parts[0], before }, { ...parts[1], after, keepNext, repeat });
        }
      }
    }
    strips.slice(index, index + count).forEach(place);
    fresh = false;
    index += count;
  }
  return pages;
}

function gapBetween(previous: Strip, next: Strip): number {
  return Math.max(previous.after, next.before);
}

/** Dernière tranche à garder sur la même page que `start`, de proche en proche. */
function keptTogetherEnd(strips: Strip[], start: number): number {
  let end = start;
  for (let index = start; index <= end; index += 1) {
    let seenContent = false;
    for (let next = index + 1; next <= index + strips[index].keepNext; next += 1) {
      const strip = strips[next];
      // Une section plus courte que la règle s'arrête au titre suivant.
      if (!strip || strip.breakBefore || (strip.lead && seenContent)) break;
      seenContent ||= !strip.lead;
      end = Math.max(end, next);
    }
  }
  return end;
}

// --- Dessin -------------------------------------------------------------------------------------

/** Un aplat par suite de tranches du bandeau, entre deux filets : sans joint entre elles. */
function drawBands(canvas: Canvas, placed: PlacedStrip[]) {
  placed.forEach(({ strip, top }, index) => {
    if (!strip.band || placed[index - 1]?.strip.band) return;
    let last = index;
    while (placed[last + 1]?.strip.band) last += 1;
    const bottom = placed[last].top - placed[last].strip.height;
    canvas.rect(LEFT, bottom, WIDTH, top - bottom, BAND_FILL);
    canvas.rule(LEFT, RIGHT, top, 1, INK);
    canvas.rule(LEFT, RIGHT, bottom, 1, INK);
  });
}

class Canvas {
  readonly links: PdfLinkArea[] = [];
  private readonly operators: string[] = [];

  content(): string {
    return this.operators.join("\n");
  }

  text(x: number, baseline: number, text: string, { size, bold, color }: TextStyle) {
    if (!text) return;
    this.operators.push(
      `BT /${bold ? "F2" : "F1"} ${size} Tf ${color} rg ${pdfNumber(x)} ${pdfNumber(baseline)} Td (${escapePdfString(text)}) Tj ET`,
    );
  }

  textRight(right: number, baseline: number, text: string, style: TextStyle) {
    this.text(right - textWidthPt(text, style.size, style.bold), baseline, text, style);
  }

  /** Lignes empilées sous `top`. */
  lines(x: number, top: number, lines: string[], style: TextStyle) {
    lines.forEach((line, index) => this.text(x, baselineOf(top, index, style), line, style));
  }

  linesRight(right: number, top: number, lines: string[], style: TextStyle) {
    lines.forEach((line, index) =>
      this.textRight(right, baselineOf(top, index, style), line, style),
    );
  }

  /** Souligne une ligne posée sous `top` et la rend cliquable. */
  linkArea(x: number, top: number, line: string, style: TextStyle, url: string) {
    const { size, leading, bold, color } = style;
    const width = textWidthPt(line, size, bold);
    this.rule(x, x + width, top - leading + 2, 0.5, color);
    this.links.push({ url, x, y: top - leading, width, height: leading });
  }

  rect(x: number, y: number, width: number, height: number, color: string) {
    this.operators.push(`${color} rg ${[x, y, width, height].map(pdfNumber).join(" ")} re f`);
  }

  rule(from: number, to: number, y: number, thickness: number, color: string) {
    this.rect(from, y - thickness / 2, to - from, thickness, color);
  }

  /** Carré posé sur la ligne de base de la première ligne sous `top`. */
  mark(x: number, top: number, mark: PdfMark, style: TextStyle) {
    const y = baselineOf(top, 0, style);
    if (mark === "full") this.rect(x, y, MARK_SIZE, MARK_SIZE, style.color);
    if (mark === "half") this.rect(x, y, MARK_SIZE / 2, MARK_SIZE, style.color);
    if (mark !== "full") {
      const inner = MARK_SIZE - 0.8;
      this.operators.push(
        `${style.color} RG 0.8 w ${[x + 0.4, y + 0.4, inner, inner].map(pdfNumber).join(" ")} re S`,
      );
    }
  }
}

/** Ligne de base d'une ligne : majuscules et jambages centrés dans l'interligne (Helvetica). */
function baselineOf(top: number, index: number, { size, leading }: TextStyle): number {
  return top - index * leading - (leading - 0.925 * size) / 2 - 0.718 * size;
}

function wrapped(text: string, style: TextStyle, width: number): string[] {
  return wrapPdfText(sanitizePdfText(text), style.size, style.bold, width);
}

function clamped(text: string, style: TextStyle, width: number): string[] {
  return wrapPdfTextClamped(sanitizePdfText(text), style.size, style.bold, width, CLAMPED_LINES);
}

function oneLine(text: string, style: TextStyle, width: number): string {
  return wrapPdfTextClamped(text, style.size, style.bold, width, 1)[0];
}
