import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  OBSERVATORY_DATA_PATH,
  OBSERVATORY_EDITION,
  OBSERVATORY_PATH,
  OBSERVATORY_PDF_PATH,
  OBSERVATORY_TITLE,
  observatoryChartPath,
} from "@/lib/observatory";
import {
  EDITION_FINGERPRINT_PATH,
  editionFingerprint,
  observatoryChartFiles,
  observatoryDataArchive,
  studyMarkup,
  withoutClasses,
} from "./observatory-files";

/**
 * Refait les fichiers à télécharger de l'observatoire : ZIP, graphiques (SVG et PNG) et PDF.
 *
 *     npm run build && npm start            (dans un autre terminal)
 *     npm run observatoire:fichiers         (ou suivi de l'adresse du site local)
 *
 * Le PDF est l'impression de la page servie à cette adresse : la compiler avant avec les mêmes sources. La
 * commande s'arrête si le contenu servi diffère ; elle ne voit pas une feuille de style périmée.
 * `CHROMIUM_PATH` désigne un Chromium déjà installé ; sinon, celui de Playwright.
 */
const SITE = "https://immojudis.com";
const MAX_PAGES = 16;
/** Les PNG font 1 840 px de large. */
const PNG_SCALE = 2.5;

function writePublic(path: string, content: string | Uint8Array) {
  const file = join(process.cwd(), "public", path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  console.log(`${path} : ${Math.ceil(content.length / 1024)} Ko`);
}

async function writeCharts(page: Page) {
  for (const [id, svg] of observatoryChartFiles()) {
    writePublic(observatoryChartPath(id, "svg"), svg);
    await page.setContent(`<body style="margin:0"><div style="width:736px">${svg}</div>`);
    await page.evaluate(() => document.fonts.ready);
    writePublic(observatoryChartPath(id, "png"), await page.locator("svg").screenshot());
  }
}

const print = (page: Page) =>
  page.pdf({ preferCSSPageSize: true, printBackground: true, tagged: true, outline: true });

const readPdf = (pdf: Buffer) => getDocument({ data: new Uint8Array(pdf), verbosity: 0 }).promise;

/** Page où tombe chacune de ces ancres. */
async function readPages(pdf: Buffer, ids: readonly string[]): Promise<Record<string, number>> {
  const document = await readPdf(pdf);
  const pages: Record<string, number> = {};
  for (const id of ids) {
    const target = await document.getDestination(id);
    if (!target) throw new Error(`Titre introuvable dans le PDF : ${id}`);
    pages[id] = (await document.getPageIndex(target[0])) + 1;
  }
  return pages;
}

/**
 * Titre et auteur dans les propriétés du PDF : Chromium n'écrit que le titre de l'onglet. Ajoute à la fin du
 * fichier un dictionnaire d'informations et la table qui y renvoie, comme le prévoit le format.
 */
function withProperties(pdf: Buffer, properties: Record<string, string>): Buffer {
  const text = pdf.toString("latin1");
  const trailer = text.slice(text.lastIndexOf("trailer"));
  const size = /\/Size (\d+)/.exec(trailer)?.[1];
  const root = /\/Root \d+ \d+ R/.exec(trailer)?.[0];
  const previous = /startxref\s+(\d+)/.exec(trailer)?.[1];
  if (!size || !root || !previous) throw new Error("PDF de Chromium : fin de fichier inattendue");
  const utf16 = (value: string) =>
    `<FEFF${Buffer.from(value, "utf16le").swap16().toString("hex").toUpperCase()}>`;
  const entries = Object.entries(properties).map(([key, value]) => `/${key} ${utf16(value)}`);
  const object = `\n${size} 0 obj\n<<${entries.join("\n")}>>\nendobj\n`;
  const table = `xref\n${size} 1\n${String(pdf.length + 1).padStart(10, "0")} 00000 n \ntrailer\n<</Size ${Number(size) + 1}\n${root}\n/Info ${size} 0 R\n/Prev ${previous}>>\nstartxref\n${pdf.length + object.length}\n%%EOF\n`;
  return Buffer.concat([pdf, Buffer.from(object + table, "latin1")]);
}

/** Refuse d'imprimer une page compilée avec un autre texte, d'autres données ou d'autres composants. */
async function checkServedStudy(address: string) {
  const response = await fetch(address + OBSERVATORY_PATH);
  const html = withoutClasses(await response.text()).replaceAll("<!-- -->", "");
  if (!html.includes(studyMarkup())) {
    throw new Error("Le site servi ne vient pas des sources actuelles : le recompiler d'abord.");
  }
}

async function writePdf(page: Page, address: string) {
  await page.goto(address + OBSERVATORY_PATH, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  const contents = page.locator("nav[aria-labelledby=sommaire] a");
  const ids = await contents.evaluateAll((links) =>
    links.map((link) => link.getAttribute("href")!.slice(1)),
  );
  // Un lien du site mène au site public, pas à l'adresse locale imprimée.
  await page.locator('main a[href^="/"]').evaluateAll((links, site) => {
    for (const link of links) link.setAttribute("href", site + link.getAttribute("href"));
  }, SITE);
  // Le sommaire imprime ces numéros (`data-page`, dans la feuille d'impression).
  await contents.evaluateAll(
    (links, pages) => {
      for (const link of links) {
        link.setAttribute("data-page", String(pages[link.getAttribute("href")!.slice(1)]));
      }
    },
    await readPages(await print(page), ids),
  );
  const pdf = await print(page);
  const count = (await readPdf(pdf)).numPages;
  writePublic(
    OBSERVATORY_PDF_PATH,
    withProperties(pdf, {
      Title: `${OBSERVATORY_TITLE}, édition de ${OBSERVATORY_EDITION.label}`,
      Author: OBSERVATORY_EDITION.author.name,
      Subject: "Adjudications immobilières en France, 2014-2024 : nombre, prix et territoires",
    }),
  );
  if (count > MAX_PAGES) throw new Error(`Le PDF fait ${count} pages, ${MAX_PAGES} au plus.`);
  console.log(`${count} pages`);
}

const address = process.argv[2] ?? "http://localhost:3000";
await checkServedStudy(address);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  writePublic(OBSERVATORY_DATA_PATH, observatoryDataArchive());
  await writeCharts(await browser.newPage({ deviceScaleFactor: PNG_SCALE }));
  await writePdf(await browser.newPage(), address);
  writeFileSync(join(process.cwd(), EDITION_FINGERPRINT_PATH), `${editionFingerprint()}\n`);
} finally {
  await browser.close();
}
