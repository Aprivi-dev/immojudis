/** Zone cliquable d'une page, en points depuis le coin inférieur gauche. */
export type PdfLinkArea = { url: string; x: number; y: number; width: number; height: number };
export type PdfPage = { content: string; links?: PdfLinkArea[] };
/** Signet : `page` compte à partir de 0, `y` est le haut de la zone à montrer. */
export type PdfBookmark = { title: string; page: number; y: number };

/**
 * Fichier PDF complet. Les contenus de page nomment les polices `/F1` (Helvetica) et `/F2`
 * (Helvetica-Bold) et n'ont que de l'ASCII (`escapePdfString`). Ni date de création ni producteur
 * variable : à contenu égal, le fichier reste identique octet pour octet.
 */
export function writePdfDocument({
  title,
  pages,
  bookmarks = [],
}: {
  title: string;
  pages: PdfPage[];
  bookmarks?: PdfBookmark[];
}): Uint8Array {
  const pageId = (index: number) => 5 + index * 2;
  const infoId = pageId(pages.length);
  const outlinesId = infoId + 1;
  const objects: string[] = [];
  const outlines = bookmarks.length ? ` /Outlines ${outlinesId} 0 R` : "";
  objects[1] = `<< /Type /Catalog /Pages 2 0 R /Lang (fr-FR)${outlines} >>`;
  objects[2] = `<< /Type /Pages /Count ${pages.length} /Kids [${pages
    .map((_, index) => `${pageId(index)} 0 R`)
    .join(" ")}] >>`;
  objects[3] = fontObject("Helvetica");
  objects[4] = fontObject("Helvetica-Bold");
  pages.forEach(({ content, links = [] }, index) => {
    const id = pageId(index);
    const annots = links.length ? ` /Annots [${links.map(linkAnnotation).join(" ")}]` : "";
    objects[id] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${id + 1} 0 R${annots} >>`;
    objects[id + 1] = `<< /Length ${byteLength(content)} >>\nstream\n${content}\nendstream`;
  });
  objects[infoId] = `<< /Title ${pdfTextString(title)} >>`;
  if (bookmarks.length) {
    const first = outlinesId + 1;
    const last = outlinesId + bookmarks.length;
    objects[outlinesId] =
      `<< /Type /Outlines /First ${first} 0 R /Last ${last} 0 R /Count ${bookmarks.length} >>`;
    bookmarks.forEach((bookmark, index) => {
      const id = first + index;
      const previous = id > first ? ` /Prev ${id - 1} 0 R` : "";
      const next = id < last ? ` /Next ${id + 1} 0 R` : "";
      objects[id] =
        `<< /Title ${pdfTextString(bookmark.title)} /Parent ${outlinesId} 0 R${previous}${next} /Dest [${pageId(bookmark.page)} 0 R /XYZ null ${pdfNumber(bookmark.y)} null] >>`;
    });
  }
  return writePdf(objects, infoId);
}

function fontObject(name: string): string {
  return `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`;
}

function linkAnnotation({ url, x, y, width, height }: PdfLinkArea): string {
  const rect = [x, y, x + width, y + height].map(pdfNumber).join(" ");
  return `<< /Type /Annot /Subtype /Link /Rect [${rect}] /Border [0 0 0] /A << /S /URI /URI (${escapePdfString(url)}) >> >>`;
}

/** Nombre PDF au centième, sans notation exponentielle. */
export function pdfNumber(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function writePdf(objects: string[], infoObjectId: number): Uint8Array {
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = byteLength(pdf);
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = byteLength(pdf);
  pdf += `xref\n0 ${objects.length}\n`;
  pdf += "0000000000 65535 f \n";
  for (let id = 1; id < objects.length; id += 1) {
    pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info ${infoObjectId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

/** Coupe un texte selon sa largeur réelle en Helvetica, sur les espaces ; toujours une ligne au moins. */
export function wrapPdfText(text: string, size: number, bold: boolean, maxWidth: number): string[] {
  const clean = text.trim();
  if (!clean) return [clean];
  const widthOf = (value: string) => textWidthPt(value, size, bold);
  const lines: string[] = [];
  let current = "";
  // Seule l'espace ordinaire (U+0020) autorise une coupure : une espace insécable lie un montant
  // à son unité.
  for (const word of clean.split(" ").filter(Boolean)) {
    const candidate = current ? `${current} ${word}` : word;
    if (widthOf(candidate) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = word;
    // Mot plus large qu'une ligne (URL, suite de chiffres) : coupe au caractère.
    while (current.length > 1 && widthOf(current) > maxWidth) {
      let end = 1;
      while (end < current.length - 1 && widthOf(current.slice(0, end + 1)) <= maxWidth) end += 1;
      lines.push(current.slice(0, end));
      current = current.slice(end);
    }
  }
  if (current) lines.push(current);
  return lines;
}

/** Au plus `maxLines` lignes, la fin remplacée par « … » si elle ne tient pas. */
export function wrapPdfTextClamped(
  text: string,
  size: number,
  bold: boolean,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines = wrapPdfText(text, size, bold, maxWidth);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last && textWidthPt(`${last}…`, size, bold) > maxWidth) {
    last = last.slice(0, -1).trimEnd();
  }
  kept[maxLines - 1] = `${last}…`;
  return kept;
}

/**
 * Largeur d'un texte en points, d'après les métriques Helvetica / Helvetica-Bold (AFM Adobe, en
 * millièmes de corps). Une lettre accentuée a la largeur de sa lettre de base.
 */
export function textWidthPt(text: string, size: number, bold: boolean): number {
  let units = 0;
  for (const character of text) {
    units += glyphWidth(character, bold);
  }
  return (units * size) / 1000;
}

function glyphWidth(character: string, bold: boolean): number {
  const table = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
  const code = character.charCodeAt(0);
  if (code >= 0x20 && code <= 0x7e) return table[code - 0x20];
  const special = SPECIAL_WIDTHS[character];
  if (special) return special[bold ? 1 : 0];
  const base = character.normalize("NFD").charCodeAt(0);
  if (base >= 0x20 && base <= 0x7e) return table[base - 0x20];
  // Caractère inconnu : largeur d'une capitale large, par prudence.
  return 778;
}

// Largeurs des codes 0x20 (espace) à 0x7E (tilde).
const HELVETICA_WIDTHS: readonly number[] = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const HELVETICA_BOLD_WIDTHS: readonly number[] = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667,
  611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
  278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
// [Helvetica, Helvetica-Bold] des signes hors ASCII qui n'ont pas de lettre de base.
const SPECIAL_WIDTHS: Record<string, readonly [number, number]> = {
  "\u00A0": [278, 278],
  "€": [556, 556],
  Œ: [1000, 1000],
  œ: [944, 944],
  Æ: [1000, 1000],
  æ: [889, 889],
  ß: [611, 611],
  "‘": [222, 278],
  "’": [222, 278],
  "“": [333, 500],
  "”": [333, 500],
  "–": [556, 556],
  "—": [1000, 1000],
  "…": [1000, 1000],
  "•": [350, 350],
  "°": [400, 400],
  "²": [333, 333],
  "³": [333, 333],
  "«": [556, 556],
  "»": [556, 556],
  "×": [584, 584],
  "÷": [584, 584],
  "±": [584, 584],
  "©": [737, 737],
  "®": [737, 737],
};

export function sanitizePdfText(value: string): string {
  return (
    value
      .normalize("NFC")
      // Les espaces fines et insécables restent liées : U+202F et U+00A0 deviennent U+00A0, qui
      // existe en WinAnsi (0xA0). Un montant « 123 456 € » ne se coupe plus avant son unité.
      .replace(/[\u202F\u00A0]/g, "\u00A0")
      // Trait d'union insécable et signe moins : absents de WinAnsi.
      .replace(/[\u2011\u2212]/g, "-")
      // WinAnsi has neither ≤ nor ≥; dropping them would reverse the meaning of « hauteur ≤ 9 m ».
      .replace(/≤\s*/g, "au plus ")
      .replace(/≥\s*/g, "au moins ")
      .replace(/\s*≠\s*/g, " différent de ")
      .replace(/\s*≈\s*/g, " environ ")
      .replace(/\s*→\s*/g, " vers ")
      .replace(/[^\x20-\x7E\u00A0-\u00FF€ŒœŸŠšŽž‘’“”–—…•]/g, " ")
      // Toute espace sauf l'insécable : seule U+0020 permet une coupure de ligne.
      .replace(/[^\S\u00A0]+/g, " ")
      .replace(/^[ \u00A0]+|[ \u00A0]+$/g, "")
  );
}

/** Chaîne de texte PDF en hexadécimal UTF-16BE avec BOM, pour le dictionnaire /Info. */
function pdfTextString(value: string): string {
  let hex = "FEFF";
  for (let index = 0; index < value.length; index += 1) {
    hex += value.charCodeAt(index).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

export function escapePdfString(value: string): string {
  return Array.from(value, (character) => {
    if (/[\\()]/.test(character)) return `\\${character}`;
    const code = WIN_ANSI_SPECIAL[character] ?? character.charCodeAt(0);
    return code > 0x7e ? `\\${code.toString(8).padStart(3, "0")}` : character;
  }).join("");
}

// Standard PDF Helvetica uses single-byte WinAnsi, not UTF-8. Octal escapes
// preserve the glyphs while keeping streams and cross-reference offsets ASCII.
const WIN_ANSI_SPECIAL: Record<string, number> = {
  "€": 0x80,
  Œ: 0x8c,
  œ: 0x9c,
  Ÿ: 0x9f,
  Š: 0x8a,
  š: 0x9a,
  Ž: 0x8e,
  ž: 0x9e,
  "‘": 0x91,
  "’": 0x92,
  "“": 0x93,
  "”": 0x94,
  "–": 0x96,
  "—": 0x97,
  "…": 0x85,
  "•": 0x95,
};

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}
