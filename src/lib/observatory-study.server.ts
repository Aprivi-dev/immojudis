import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { typeset } from "@/lib/french-typesetting";
import { OBSERVATORY_EDITION } from "@/lib/observatory";

/**
 * Texte de l'étude (`src/content/observatoire/etude.md`) : un Markdown réduit, lu en blocs que la page
 * met en forme. Une écriture non prévue arrête la lecture avec son numéro de ligne, au lieu de s'afficher
 * telle quelle. Les apostrophes et les espaces insécables se posent à la lecture.
 *
 * - `{{valeur affichée|chemin.dans.resultats}}` : un chiffre des résultats ; `{{valeur|externe:source}}`,
 *   un chiffre d'une autre source. Seule la valeur s'affiche ; `observatory-study.server.test.ts` compare
 *   les premières au fichier de résultats.
 * - `{{@edition}}`, `{{@auteur}}`, `{{@editeur}}`, `{{@contact}}`, `{{@licence}}` : les choix de
 *   `OBSERVATORY_EDITION`.
 * - `[[graphique:…]]`, `[[tableau:…]]`, `[[bloc:…]]`, seuls sur leur ligne : ce que la page y place.
 * - `[[dessin:…]]` : le dessin du paragraphe qui précède, à l'écran seulement.
 * - `> [!citer]` : la citation qui suit porte un bouton de copie.
 */
export type Inline =
  | { kind: "text"; text: string }
  | { kind: "strong"; children: Inline[] }
  | { kind: "work"; children: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "link"; href: string; children: Inline[] }
  | { kind: "figure"; text: string; path: string }
  | { kind: "note"; id: string };

export type Block =
  | { kind: "subheading"; id: string; content: Inline[] }
  | { kind: "paragraph"; content: Inline[] }
  | { kind: "list"; ordered: boolean; items: Inline[][] }
  | { kind: "quote"; copyable: boolean; paragraphs: Inline[][] }
  | { kind: "table"; headers: Inline[][]; rows: Inline[][][] }
  | { kind: "graphique" | "tableau" | "bloc" | "dessin"; id: string };

export type StudySection = { id: string; title: string; blocks: Block[] };

export type Study = {
  sections: StudySection[];
  /** Notes de bas de page, dans l'ordre de leur premier appel. */
  notes: Array<{ id: string; content: Inline[] }>;
};

const CONSTANTS: Record<string, string> = {
  edition: OBSERVATORY_EDITION.label,
  auteur: OBSERVATORY_EDITION.author.name,
  editeur: OBSERVATORY_EDITION.publisher,
  contact: OBSERVATORY_EDITION.pressEmail,
  licence: OBSERVATORY_EDITION.licence.name,
};

/** Remplace `{{@edition}}` et les autres choix de l'édition par leur valeur. */
function studyConstants(text: string): string {
  return text.replace(/\{\{@(\w+)\}\}/g, (written, name: string) => CONSTANTS[name] ?? written);
}

const INLINE =
  /\{\{([^{}|]+)\|([^{}]+)\}\}|\*\*(.+?)\*\*|\*([^*]+)\*|`([^`]+)`|\[\^([\w-]+)\]|\[([^\]]+)\]\(([^()\s]+)\)|<(https?:\/\/[^>\s]+)>/g;

function parseInline(source: string): Inline[] {
  const parts: Inline[] = [];
  let at = 0;
  const text = (value: string) => {
    if (value) parts.push({ kind: "text", text: typeset(value) });
  };
  for (const match of source.matchAll(INLINE)) {
    text(source.slice(at, match.index));
    at = match.index + match[0].length;
    const [, figure, path, strong, work, code, note, label, href, address] = match;
    if (figure) parts.push({ kind: "figure", text: typeset(figure.trim()), path: path.trim() });
    else if (strong) parts.push({ kind: "strong", children: parseInline(strong) });
    // Titre d'un ouvrage cité : le site n'emploie pas d'italique, la page le balise sans le pencher.
    else if (work) parts.push({ kind: "work", children: parseInline(work) });
    else if (code) parts.push({ kind: "code", text: code });
    else if (note) parts.push({ kind: "note", id: note });
    else if (label) parts.push({ kind: "link", href, children: parseInline(label) });
    else parts.push({ kind: "link", href: address, children: [{ kind: "text", text: address }] });
  }
  text(source.slice(at));
  return parts;
}

export function inlineText(content: readonly Inline[]): string {
  return content
    .map((part) => {
      if ("children" in part) return inlineText(part.children);
      return part.kind === "note" ? "" : part.text;
    })
    .join("");
}

/** Ancre d'un titre : ce qui précède « ? » ou « : », pour qu'elle survive à un chiffre qui change. */
function slug(title: string): string {
  return title
    .split(/\s*[?:]/)[0]
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function tableCells(line: string): string[] {
  // Le « | » d'un chiffre `{{…|…}}` ne sépare pas deux cellules.
  const cells = line
    .trim()
    .replace(/^\||\|$/g, "")
    .match(/(?:\{\{[^{}]*\}\}|[^|])+/g);
  return (cells ?? []).map((cell) => cell.trim());
}

const BULLET = /^[-*] +/;
const NUMBER = /^\d+[.)] +/;

export function parseStudy(markdown: string): Study {
  // Un commentaire s'efface sans décaler les numéros de ligne.
  const visible = studyConstants(
    markdown.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, "")),
  );
  // Les notes portent un nom dans le texte, et sur la page leur rang d'appel.
  const called = [
    ...new Set([...visible.matchAll(/\[\^([\w-]+)\](?!:)/g)].map(([, name]) => name)),
  ];
  const source = visible.replace(/\[\^([\w-]+)\]/g, (written, name: string) =>
    called.includes(name) ? `[^${called.indexOf(name) + 1}]` : written,
  );
  const lines = source.split(/\r?\n/);
  const sections: StudySection[] = [];
  const definitions = new Map<string, Inline[]>();
  const refuse = (index: number, reason: string): never => {
    throw new Error(`etude.md, ligne ${index + 1} : ${reason}`);
  };
  /** Lit un texte, et refuse un balisage non prévu ou mal fermé au lieu de l'afficher tel quel. */
  const inline = (text: string, index: number): Inline[] => {
    const content = parseInline(text);
    const leftover = (parts: readonly Inline[]): boolean =>
      parts.some((part) => {
        if ("children" in part) return leftover(part.children);
        return part.kind === "text" && /\{\{|\}\}|\[\[|\]\(|\[\^|[*`]/.test(part.text);
      });
    if (text.includes("![") || leftover(content)) {
      refuse(index, `balisage non prévu ou mal fermé dans « ${text} »`);
    }
    return content;
  };
  const isOther = (line: string) =>
    !line.trim() ||
    /^(#|>|\||\[\^[\w-]+\]:|\[\[)/.test(line) ||
    BULLET.test(line) ||
    NUMBER.test(line);

  for (let index = 0; index < lines.length; ) {
    const line = lines[index].trimEnd();
    if (!line) {
      index += 1;
      continue;
    }
    // Les lignes suivantes d'un même paragraphe ou d'une même puce. Une première ligne tout en gras (une
    // question) garde son retour à la ligne.
    const wrapped = (first: string) => {
      const start = index;
      let content = first;
      for (index += 1; index < lines.length && !isOther(lines[index]); index += 1) {
        content += /^\*\*[^*]+\*\*$/.test(content) ? "\n" : " ";
        content += lines[index].trim();
      }
      return inline(content, start);
    };
    const title = /^(#{1,6}) +(.+)$/.exec(line);
    const note = /^\[\^([\w-]+)\]: +(.+)$/.exec(line);
    if (title?.[1] === "##") {
      const text = inlineText(inline(title[2], index));
      sections.push({ id: slug(text), title: text, blocks: [] });
      index += 1;
      continue;
    }
    if (note) {
      definitions.set(note[1], wrapped(note[2]));
      continue;
    }
    const blocks = sections.at(-1)?.blocks ?? refuse(index, "texte avant le premier titre « ## »");
    if (title) {
      if (title[1] !== "###") refuse(index, "seuls les titres « ## » et « ### » sont prévus");
      const content = inline(title[2], index);
      blocks.push({ kind: "subheading", id: slug(inlineText(content)), content });
      index += 1;
    } else if (line.startsWith("[[")) {
      const slot = /^\[\[(graphique|tableau|bloc|dessin):([\w-]+)\]\]$/.exec(line);
      if (!slot) return refuse(index, "emplacement inconnu");
      blocks.push({ kind: slot[1] as "graphique" | "tableau" | "bloc" | "dessin", id: slot[2] });
      index += 1;
    } else if (/^([-*_])\1{2,}$/.test(line)) {
      refuse(index, "trait de séparation non prévu");
    } else if (line.startsWith(">")) {
      const start = index;
      const quoted: string[] = [];
      for (; index < lines.length && lines[index].startsWith(">"); index += 1) {
        quoted.push(lines[index].replace(/^> ?/, "").trim());
      }
      const copyable = quoted[0] === "[!citer]";
      if (copyable) quoted.shift();
      blocks.push({
        kind: "quote",
        copyable,
        paragraphs: quoted
          .join("\n")
          .split(/\n\n+/)
          .map((paragraph) => inline(paragraph.replaceAll("\n", " "), start)),
      });
    } else if (line.startsWith("|")) {
      const start = index;
      const rows: string[] = [];
      for (; index < lines.length && lines[index].startsWith("|"); index += 1) {
        rows.push(lines[index]);
      }
      if (!/^\|[\s:|-]+$/.test(rows[1] ?? "")) refuse(start, "tableau sans ligne de séparation");
      const [headers, , ...body] = rows.map((row, offset) =>
        tableCells(row).map((cell) => inline(cell, start + offset)),
      );
      if (body.some((cells) => cells.length !== headers.length)) {
        refuse(start, "tableau dont une ligne n'a pas le bon nombre de cellules");
      }
      blocks.push({ kind: "table", headers, rows: body });
    } else if (BULLET.test(line) || NUMBER.test(line)) {
      const marker = BULLET.test(line) ? BULLET : NUMBER;
      const items: Inline[][] = [];
      while (index < lines.length && marker.test(lines[index])) {
        items.push(wrapped(lines[index].replace(marker, "")));
      }
      blocks.push({ kind: "list", ordered: marker === NUMBER, items });
    } else {
      blocks.push({ kind: "paragraph", content: wrapped(line) });
    }
  }

  for (const id of definitions.keys()) {
    if (Number(id) > called.length || Number.isNaN(Number(id))) {
      throw new Error(`etude.md : note [^${id}] écrite mais jamais appelée`);
    }
  }
  const notes = called.map((name, index) => {
    const id = String(index + 1);
    const content = definitions.get(id);
    if (!content) throw new Error(`etude.md : note [^${name}] appelée mais jamais écrite`);
    return { id, content };
  });
  return { sections, notes };
}

export function studySource(): string {
  return readFileSync(join(process.cwd(), "src/content/observatoire/etude.md"), "utf8");
}

let study: Study | undefined;

export function observatoryStudy(): Study {
  return (study ??= parseStudy(studySource()));
}
