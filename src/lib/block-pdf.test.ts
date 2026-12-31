import { describe, expect, it } from "vitest";
import { createBlockPdf, type PdfBlock, type PdfTable } from "@/lib/block-pdf";

const TITLE = "Document d'essai";
const FOOTER = "Mention de pied de page";

function make(blocks: PdfBlock[], overrides: { title?: string; footer?: string } = {}) {
  return createBlockPdf({
    title: TITLE,
    firstPageHeader: "Première page",
    headerRight: "Établi le 31 décembre 2026",
    footer: FOOTER,
    blocks,
    ...overrides,
  });
}

type Item = { text: string; x: number; right: number; y: number; size: number };

/** Le document tel qu'un lecteur le voit : textes placés, liens et signets, page par page. */
async function read(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    stopAtErrors: true,
  });
  const document = await task.promise;
  const pages = [];
  for (let number = 1; number <= document.numPages; number += 1) {
    const page = await document.getPage(number);
    const items: Item[] = (await page.getTextContent()).items.flatMap((item) =>
      "str" in item && item.str.trim()
        ? [
            {
              text: item.str.replace(/\u00a0/g, " "),
              x: item.transform[4],
              right: item.transform[4] + item.width,
              y: item.transform[5],
              size: item.transform[3],
            },
          ]
        : [],
    );
    const body = items.filter((item) => item.y > 71 && item.y < 790);
    const links = (await page.getAnnotations()) as { url?: string; rect: number[] }[];
    pages.push({ items, body, texts: body.map((item) => item.text), links });
  }
  const outline = (await document.getOutline()) ?? [];
  const bookmarks = await Promise.all(
    outline.map(async ({ title, dest }) => ({
      title,
      page: await document.getPageIndex((dest as Parameters<typeof document.getPageIndex>[0][])[0]),
    })),
  );
  await task.destroy();
  return { pages, bookmarks };
}

const paragraphs = (count: number): PdfBlock[] =>
  Array.from({ length: count }, (_, index) => ({ type: "paragraph", text: `Repère ${index}` }));

const table = (rows: number, extra: Partial<PdfTable> = {}): PdfTable => ({
  type: "table",
  title: "Ventes",
  columns: [
    { header: "Sujet", width: 300 },
    { header: "Montant", width: 195, align: "right" },
  ],
  rows: Array.from({ length: rows }, (_, index) => [`Rang ${index}`, `${index} €`]),
  ...extra,
});

/** Décale le bloc essayé sur toute la hauteur d'une page, pour passer par chaque bas de page. */
const FILLERS = Array.from({ length: 40 }, (_, index) => index);

describe("createBlockPdf", () => {
  const word = "W".repeat(300);
  const long = "Relire la clause particulière du cahier. ".repeat(75);

  it.each<[string, PdfBlock[]]>([
    [
      "titles",
      ["documentTitle", "pageTitle", "heading"].map((type) => ({ type, text: word }) as PdfBlock),
    ],
    ["texts", ["paragraph", "note"].map((type) => ({ type, text: `${word} ${long}` }) as PdfBlock)],
    ["list", [{ type: "list", items: [word, long] }]],
    [
      "pairs",
      [
        {
          type: "pairs",
          rows: [
            { label: word, value: word },
            { label: "Long", value: long },
          ],
        },
      ],
    ],
    [
      "figure",
      [
        {
          type: "figure",
          label: word,
          amount: word,
          asides: [{ label: word, amount: word }],
          notes: [word, long, long],
        },
      ],
    ],
    [
      "table",
      [
        table(0, {
          title: word,
          columns: [
            { header: word, width: 75 },
            { header: long, width: 75, align: "right" },
            { header: "À faire", width: 345 },
          ],
          rows: [
            [{ text: word, mark: "half" }, word, long],
            ["Court", long, word],
          ],
          total: [word, "1 €", long],
        }),
      ],
    ],
    ["link", [{ type: "link", url: `https://exemple.fr/${"w".repeat(300)}` }]],
  ])("keeps oversized %s inside the margins", async (_name, blocks) => {
    const { pages } = await read(make(blocks, { title: word, footer: long }));
    for (const { items, links } of pages) {
      for (const item of items) {
        expect(item.x, item.text).toBeGreaterThanOrEqual(49.9);
        expect(item.right, item.text).toBeLessThanOrEqual(545.1);
        expect(item.y, item.text).toBeGreaterThanOrEqual(39.9);
        expect(item.y, item.text).toBeLessThanOrEqual(810);
        expect(item.size, item.text).toBeGreaterThanOrEqual(9);
      }
      for (const { rect } of links) expect(rect[2]).toBeLessThanOrEqual(545.1);
    }
  });

  it("never overlaps two columns, nor the footer and the text around it", async () => {
    const rows = Array.from({ length: 60 }, () => [word, "9".repeat(80)]);
    const { pages } = await read(make([table(0, { rows })], { footer: "m".repeat(400) }));
    for (const { items } of pages) {
      for (const item of items) {
        const next = items.filter(({ x, y }) => Math.abs(y - item.y) < 1 && x > item.x);
        for (const { x } of next) expect(x, item.text).toBeGreaterThan(item.right);
      }
      const matching = (pattern: RegExp) => items.filter((item) => pattern.test(item.text));
      const contentBottom = Math.min(...matching(/^[W9]+$/).map((item) => item.y));
      const footerTop = Math.max(...matching(/^m+/).map((item) => item.y));
      expect(contentBottom).toBeGreaterThan(footerTop + 9);
    }
  });

  it("prints a cell taller than a page in full, across pages", async () => {
    const words = Array.from({ length: 900 }, (_, index) => `mot${index}`);
    const { pages } = await read(
      make([
        { type: "pageTitle", text: "Titre" },
        table(0, {
          columns: [
            { header: "Sujet", width: 100 },
            { header: "Texte", width: 120 },
          ],
          rows: [["Cadastre", words.join(" ")]],
        }),
      ]),
    );
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0].texts).toEqual(expect.arrayContaining(["Titre", "Cadastre"]));
    const printed = pages.flatMap((page) => page.texts.join(" ").match(/mot\d+/g) ?? []);
    expect(printed).toEqual(words);
  });

  it("never cuts a row that fits on a page", async () => {
    for (const filler of FILLERS) {
      const text = Array.from({ length: 60 }, (_, index) => `bloc${index}`).join(" ");
      const { pages } = await read(
        make([
          ...paragraphs(filler),
          table(0, {
            columns: [
              { header: "Sujet", width: 100 },
              { header: "Texte", width: 100 },
            ],
            rows: [
              ["A", "a"],
              ["B", "b"],
              ["C", text],
              ["D", "d"],
            ],
          }),
        ]),
      );
      const holding = pages.filter((page) => page.texts.some((entry) => entry.includes("bloc")));
      expect(holding, `décalage ${filler}`).toHaveLength(1);
    }
  });

  it("repeats the title and the header above every part of a split table", async () => {
    const { pages } = await read(make([table(80)]));
    expect(pages.length).toBeGreaterThan(2);
    expect(pages[0].texts.slice(0, 3)).toEqual(["Ventes", "Sujet", "Montant"]);
    for (const page of pages.slice(1)) {
      expect(page.texts.slice(0, 3)).toEqual(["Ventes (suite)", "Sujet", "Montant"]);
      expect(page.texts[3]).toMatch(/^Rang/);
    }
    const rows = pages.flatMap((page) => page.texts.filter((text) => text.startsWith("Rang")));
    expect(rows).toEqual(Array.from({ length: 80 }, (_, index) => `Rang ${index}`));
  });

  it("keeps a title with two lines of text, or with the header and two rows", async () => {
    const text = "Phrase de contrôle assez longue pour occuper plusieurs lignes. ".repeat(6);
    for (const filler of FILLERS) {
      const withText = await read(
        make([
          ...paragraphs(filler),
          { type: "pageTitle", text: "Partie" },
          { type: "heading", text: "Section" },
          { type: "paragraph", text },
        ]),
      );
      const page = withText.pages.find(({ texts }) => texts.includes("Partie"));
      const after = page?.texts.slice(page.texts.indexOf("Partie") + 1) ?? [];
      expect(after[0], `décalage ${filler}`).toBe("Section");
      expect(after.length, `décalage ${filler}`).toBeGreaterThanOrEqual(3);

      const withTable = await read(make([...paragraphs(filler), table(10)]));
      const first = withTable.pages.find(({ texts }) => texts.includes("Ventes"));
      expect(first?.texts, `décalage ${filler}`).toEqual(
        expect.arrayContaining(["Sujet", "Rang 0", "Rang 1"]),
      );
    }
  });

  it("does not hold back short sections as if they were one", async () => {
    const sections = FILLERS.flatMap((index): PdfBlock[] => [
      { type: "heading", text: `Section ${index}` },
      { type: "paragraph", text: `Texte ${index}` },
    ]);
    const { pages } = await read(make([...paragraphs(5), ...sections]));
    for (const page of pages.slice(0, -1)) {
      expect(Math.min(...page.body.map((item) => item.y))).toBeLessThan(150);
    }
    for (const index of FILLERS) {
      const page = pages.find(({ texts }) => texts.includes(`Section ${index}`));
      expect(page?.texts).toContain(`Texte ${index}`);
    }
  });

  it("keeps a table that adds up on one page", async () => {
    for (const filler of FILLERS) {
      const { pages } = await read(
        make([...paragraphs(filler), table(12, { total: ["Total", "66 €"] })]),
      );
      const page = pages.find(({ texts }) => texts.includes("Total"));
      expect(page?.texts, `décalage ${filler}`).toEqual(
        expect.arrayContaining(["Rang 0", "Rang 11", "Total"]),
      );
    }
  });

  it("writes the text in reading order", async () => {
    const { pages } = await read(
      make([
        {
          type: "figure",
          label: "Libellé",
          amount: "10 €",
          asides: [{ label: "Autre", amount: "20 €" }],
          notes: ["Réserve"],
        },
        {
          type: "pairs",
          rows: [
            { label: "Type", value: "Maison" },
            { label: "Surface", value: "68 m²" },
          ],
        },
        table(2, { total: ["Total", "1 €"] }),
        { type: "list", items: ["Premier"] },
      ]),
    );
    expect(pages[0].texts).toEqual(
      [
        ["Libellé", "10 €", "Autre", "20 €", "Réserve"],
        ["Type", "Maison", "Surface", "68 m²"],
        ["Ventes", "Sujet", "Montant", "Rang 0", "0 €", "Rang 1", "1 €", "Total", "1 €"],
        ["•", "Premier"],
      ].flat(),
    );
  });

  it("aligns the header, the rows and the total on the right edge of a column", async () => {
    const rows = [
      ["A", "1 €"],
      ["B", "172\u202F000 €"],
    ];
    const { pages } = await read(make([table(0, { rows, total: ["C", "207 000 € au maximum"] })]));
    const edges = pages[0].body.filter((item) => item.x > 350).map((item) => item.right);
    expect(edges).toHaveLength(4);
    for (const edge of edges) expect(edge).toBeCloseTo(edges[0], 1);
  });

  it("extracts accents, currency and units, and never parts an amount from its unit", async () => {
    const text = "Œuvre à Évry (lot n° 3) \\ 58 m² : 1\u202F234\u202F567\u00A0€, « bâti »… ≤ 9 m";
    const { pages } = await read(make([{ type: "paragraph", text }]));
    expect(pages[0].texts.join(" ")).toBe(
      "Œuvre à Évry (lot n° 3) \\ 58 m² : 1 234 567 €, « bâti »… au plus 9 m",
    );
    for (const filler of FILLERS) {
      const padded = `${"x".repeat(filler)} ${"mot ".repeat(20)}1\u202F234\u00A0€ fin`;
      const result = await read(make([{ type: "paragraph", text: padded }]));
      expect(result.pages[0].texts.some((line) => line.includes("1 234 €"))).toBe(true);
    }
  });

  it("makes web addresses clickable on every line, and nothing else", async () => {
    const url = `https://exemple.fr/été(1)?q=${"a".repeat(150)}`;
    const { pages } = await read(
      make([
        { type: "link", url },
        { type: "link", url: "javascript:alert(1)" },
        { type: "link", url: "adresse non renseignée" },
      ]),
    );
    const [{ links, texts, body }] = pages;
    expect(links).toHaveLength(2);
    for (const [index, link] of links.entries()) {
      expect(link.url).toBe(new URL(url).href);
      expect(link.rect[1]).toBeLessThan(body[index].y);
      expect(link.rect[3]).toBeGreaterThan(body[index].y);
    }
    expect(texts.slice(0, 2).join("")).toBe(url);
    expect(texts.slice(2)).toEqual(["javascript:alert(1)", "adresse non renseignée"]);
  });

  it("prints a row's address under its cells, clickable only when it is a web address", async () => {
    const url = "https://exemple.fr/piece";
    const { pages } = await read(
      make([table(3, { compact: true, links: [{ url }, null, { url: "javascript:alert(1)" }] })]),
    );
    const [{ body, links }] = pages;
    const at = (text: string) => body.find((item) => item.text === text)!;
    expect(links.map((link) => link.url)).toEqual([url]);
    expect(at(url).y).toBeLessThan(at("Rang 0").y);
    expect(at(url).y).toBeGreaterThan(at("Rang 1").y);
    expect(at(url).size).toBeLessThan(at("Rang 0").size);
    expect(at("javascript:alert(1)").y).toBeLessThan(at("Rang 2").y);
  });

  it("starts a table on a new page rather than leave fewer rows than asked", async () => {
    for (const filler of FILLERS) {
      const { pages } = await read(
        make([
          ...paragraphs(filler),
          { type: "pageTitle", text: "Section" },
          table(6, { minRows: 4 }),
          ...paragraphs(1),
        ]),
      );
      const page = pages.find(({ texts }) => texts.includes("Section"))!;
      expect(page.texts.filter((text) => text.startsWith("Rang ")).length).toBeGreaterThanOrEqual(
        4,
      );
    }
  });

  it("numbers every page and names the document from the second one", async () => {
    const { pages } = await read(
      make([
        { type: "pageBreak" },
        ...paragraphs(1),
        { type: "pageBreak" },
        { type: "pageBreak" },
        ...paragraphs(1),
        { type: "pageBreak" },
      ]),
    );
    const texts = pages.map((page) => page.items.map((item) => item.text));
    expect(texts).toHaveLength(2);
    expect(texts[0]).toEqual(expect.arrayContaining(["Première page", FOOTER, "1/2"]));
    expect(texts[0]).not.toContain(TITLE);
    expect(texts[1]).toEqual(expect.arrayContaining([TITLE, FOOTER, "2/2"]));
  });

  it("bookmarks document and page titles on their page", async () => {
    const { bookmarks } = await read(
      make([
        { type: "documentTitle", text: "Évry" },
        { type: "heading", text: "Section" },
        { type: "pageBreak" },
        { type: "pageTitle", text: "Limites" },
      ]),
    );
    expect(bookmarks).toEqual([
      { title: "Évry", page: 0 },
      { title: "Limites", page: 1 },
    ]);
  });

  it("writes an identical file for identical data, with exact offsets and lengths", () => {
    const blocks: PdfBlock[] = [
      { type: "pageTitle", text: "Évry" },
      table(60, { total: ["Total", "1 €"] }),
      { type: "link", url: "https://exemple.fr/" },
    ];
    const pdf = new TextDecoder("latin1").decode(make(blocks));
    expect(new TextDecoder("latin1").decode(make(blocks))).toBe(pdf);
    expect(pdf).toContain("/Lang (fr-FR)");

    const xref = Number(pdf.match(/startxref\n(\d+)/)?.[1]);
    const entries = [...pdf.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)];
    expect(pdf.slice(xref)).toMatch(new RegExp(`^xref\\n0 ${entries.length + 1}\\n`));
    entries.forEach(([, offset], index) => {
      expect(pdf.slice(Number(offset)).startsWith(`${index + 1} 0 obj\n`)).toBe(true);
    });
    const streams = [...pdf.matchAll(/\/Length (\d+) >>\nstream\n/g)];
    expect(streams.length).toBeGreaterThan(1);
    for (const stream of streams) {
      const end = stream.index + stream[0].length + Number(stream[1]);
      expect(pdf.slice(end, end + 10)).toBe("\nendstream");
    }
  });

  it("sets the page after a dense break in smaller type, until the next break", async () => {
    const { pages } = await read(
      make([
        ...paragraphs(1),
        { type: "pageBreak", dense: true },
        ...paragraphs(1),
        { type: "list", items: ["Point"] },
        { type: "pairs", rows: [{ label: "Sujet", value: "Valeur" }] },
        { type: "pageBreak" },
        ...paragraphs(1),
      ]),
    );
    expect(pages.map(({ body }) => [...new Set(body.map(({ size }) => size))])).toEqual([
      [10],
      [9],
      [10],
    ]);
  });

  it("starts every text of a cell on its own line", async () => {
    const { pages } = await read(make([table(0, { rows: [[{ text: ["Un", "Deux"] }, "1 €"]] })]));
    const [first, second] = ["Un", "Deux"].map((text) =>
      pages[0].body.find((item) => item.text === text),
    );
    expect(second?.x).toBe(first?.x);
    expect(second?.y).toBeLessThan(first?.y ?? 0);
  });

  it("keeps pairs together, and a note or a link with what it completes", async () => {
    const pairs: PdfBlock = {
      type: "pairs",
      rows: Array.from({ length: 5 }, (_, index) => ({ label: `Fiche ${index}`, value: "x" })),
    };
    for (const filler of FILLERS) {
      const { pages } = await read(
        make([
          ...paragraphs(filler),
          pairs,
          ...paragraphs(8),
          table(3),
          { type: "note", text: "Commentaire" },
          ...paragraphs(filler),
          { type: "paragraph", text: "Source" },
          { type: "link", url: "https://exemple.fr/" },
        ]),
      );
      const pageOf = (text: string) => pages.findIndex(({ texts }) => texts.includes(text));
      expect(pageOf("Fiche 0"), `${filler}`).toBe(pageOf("Fiche 4"));
      expect(pageOf("Commentaire"), `${filler}`).toBe(pageOf("Rang 2"));
      expect(pageOf("https://exemple.fr/"), `${filler}`).toBe(pageOf("Source"));
    }
  });

  it("refuses a table wider than the page", () => {
    expect(() => make([table(1, { columns: [{ header: "Sujet", width: 496 }] })])).toThrow(
      RangeError,
    );
  });
});
