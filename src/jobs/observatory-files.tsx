import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { renderToStaticMarkup } from "react-dom/server";
import { CHART_WIDTHS, observatoryCharts } from "@/components/observatory/observatory-charts";
import { ObservatoryChartSvg } from "@/components/observatory/ObservatoryChartSvg";
import { ObservatoryStudy } from "@/components/observatory/ObservatoryStudy";
import { OBSERVATORY_PATH } from "@/lib/observatory";
import { type Block, inlineText, observatoryStudy } from "@/lib/observatory-study.server";

/**
 * Fichiers à télécharger de l'observatoire, écrits dans `public/observatoire/` par
 * `npm run observatoire:fichiers` et commités. `observatory-files.test.ts` les refait et les compare :
 * un texte, une donnée ou un style changé sans relancer la commande fait échouer le test.
 */
const CONTENT = "src/content/observatoire";

const dataFiles = () => list(`${CONTENT}/donnees`, /^(?:[a-z_]+\.(?:csv|json|py)|LISEZ-MOI\.txt)$/);

const read = (path: string) => readFileSync(join(process.cwd(), path));
/** Les fichiers attendus d'un dossier : un fichier parasite n'entre ni dans le ZIP ni dans l'empreinte. */
const list = (directory: string, expected: RegExp) =>
  readdirSync(join(process.cwd(), directory))
    .filter((name) => expected.test(name))
    .sort()
    .map((name) => `${directory}/${name}`);

/** Chaque graphique en SVG autonome : police incluse, jetons de couleur remplacés par leur valeur. */
export function observatoryChartFiles(): Map<string, string> {
  const stylesheet = read("src/styles.css").toString("utf8");
  const color = (name: string): string => {
    const value = new RegExp(`${name}: (#[0-9a-f]{6});`).exec(stylesheet)?.[1];
    if (!value) throw new Error(`Jeton de couleur introuvable : ${name}`);
    return value;
  };
  const font = read("src/fonts/manrope-latin.woff2").toString("base64");
  const standalone = {
    address: `immojudis.com${OBSERVATORY_PATH}`,
    style: (
      <style>{`@font-face{font-family:Manrope;font-weight:200 800;src:url(data:font/woff2;base64,${font})}`}</style>
    ),
  };
  return new Map(
    observatoryCharts().map((chart) => [
      chart.id,
      `${renderToStaticMarkup(
        <ObservatoryChartSvg chart={chart} width={CHART_WIDTHS.wide} standalone={standalone} />,
      )
        .replaceAll("var(--font-sans)", "Manrope, Arial, sans-serif")
        .replaceAll("var(--surface)", "#ffffff") // Fond blanc : ces images vont dans d'autres pages.
        .replace(/var\((--[\w-]+)\)/g, (_, name: string) => color(name))}\n`,
    ]),
  );
}

/** Le journal des versions du lot : la section du même nom de l'étude, en texte simple. */
function versionsFile(): string {
  const section = observatoryStudy().sections.find(({ id }) => id === "versions-et-corrections");
  if (!section) throw new Error("etude.md : section « Versions et corrections » introuvable");
  const text = (block: Block): string[] => {
    switch (block.kind) {
      case "subheading":
        return [`## ${inlineText(block.content)}`];
      case "paragraph":
        return [inlineText(block.content)];
      case "list":
        return [block.items.map((item) => `- ${inlineText(item)}`).join("\n")];
      case "quote":
        return block.paragraphs.map((paragraph) => `> ${inlineText(paragraph)}`);
      case "table": {
        const row = (cells: Parameters<typeof inlineText>[0][]) =>
          `| ${cells.map(inlineText).join(" | ")} |`;
        const rule = `|${"---|".repeat(block.headers.length)}`;
        return [[row(block.headers), rule, ...block.rows.map(row)].join("\n")];
      }
      default:
        return []; // Graphiques, tableaux et blocs n'existent que sur la page.
    }
  };
  return `# Versions et corrections\n\n${section.blocks.flatMap(text).join("\n\n")}\n`;
}

/**
 * Archive ZIP sans compression ni date du jour : les mêmes fichiers donnent les mêmes octets, quelle que
 * soit la machine (les octets d'un fichier compressé dépendent de la version de zlib).
 */
function zip(files: ReadonlyArray<readonly [name: string, content: Buffer]>): Buffer {
  const DOS_DATE = ((2027 - 1980) << 9) | (1 << 5) | 1;
  const UTF8_NAMES = 0x0800;
  const locals: Buffer[] = [];
  const entries: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const path = Buffer.from(name, "utf8");
    // Champs communs à l'en-tête local et au répertoire central, de la version requise aux longueurs.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(UTF8_NAMES, 2);
    common.writeUInt16LE(DOS_DATE, 8);
    common.writeUInt32LE(crc32(content), 10);
    common.writeUInt32LE(content.length, 14);
    common.writeUInt32LE(content.length, 18);
    common.writeUInt16LE(path.length, 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), common, path, content]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    entries.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), common, tail, path]));
    locals.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(entries);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** Le lot à télécharger : données, programme, LISEZ-MOI et journal des versions. */
export function observatoryDataArchive(): Buffer {
  return zip([
    ["VERSIONS.md", Buffer.from(versionsFile())],
    ...dataFiles().map((path) => [path.split("/").at(-1)!, read(path)] as const),
  ]);
}

/** Balisage de l'étude, sans les classes : leur nom dépend de l'outil qui compile les styles. */
export function studyMarkup(): string {
  return withoutClasses(renderToStaticMarkup(<ObservatoryStudy study={observatoryStudy()} />));
}

export const withoutClasses = (html: string) => html.replace(/ class="[^"]*"/g, "");

/**
 * Empreinte de ce que le PDF et les images montrent, enregistrée avec eux dans `EDITION_FINGERPRINT_PATH`.
 * Le balisage rendu y suit tout ce qui change un texte ou un chiffre, d'où qu'il vienne ; les graphiques
 * autonomes, les couleurs et la police. `styles.css` et `primitives.tsx`, qui changent surtout pour le reste
 * du site, n'y sont pas : un changement de leur mise en forme se relit à la main.
 */
export function editionFingerprint(): string {
  const hash = createHash("sha256").update(studyMarkup());
  for (const svg of observatoryChartFiles().values()) hash.update(svg);
  const sources = [
    ...dataFiles(),
    ...list("src/components/observatory", /^(?!.*\.test\.).+\.(?:tsx?|css)$/),
    "src/app/observatoire-encheres-immobilieres/page.tsx",
  ];
  for (const path of sources) hash.update(`${path}\0`).update(read(path)).update("\0");
  return hash.digest("hex");
}

export const EDITION_FINGERPRINT_PATH = `${CONTENT}/empreinte.txt`;
