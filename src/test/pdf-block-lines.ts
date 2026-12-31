import type { PdfBlock, PdfCell } from "@/lib/block-pdf";
import { reportDocument } from "@/lib/property-report/pdf/document";

export const PAGE_BREAK_LINE = "[saut de page]";

/** Le texte du PDF d'un rapport enregistré, ligne par ligne. */
export function reportPdfLines(...args: Parameters<typeof reportDocument>): string[] {
  return pdfBlockLines(reportDocument(...args).blocks);
}

/** Le texte d'un document par blocs, ligne par ligne : « libellé: valeur », « cellule | cellule ». */
export function pdfBlockLines(blocks: PdfBlock[]): string[] {
  return blocks.flatMap((block) => {
    switch (block.type) {
      case "pageBreak":
        return [PAGE_BREAK_LINE];
      case "list":
        return block.items.map((item) => `- ${item}`);
      case "pairs":
        return block.rows.map(({ label, value }) => `${label}: ${value}`);
      case "figure":
        return [
          block.amount ? `${block.label}: ${block.amount}` : block.label,
          ...block.asides.map(({ label, amount }) => `${label}: ${amount}`),
          ...block.notes,
        ];
      case "table":
        return [
          ...(block.title ? [block.title] : []),
          ...(block.intro ? [block.intro] : []),
          block.columns.map(({ header }) => header).join(" | "),
          ...block.rows.flatMap((cells, index) => [
            cells.map(cellText).join(" | "),
            ...linkText(block.links?.[index]),
          ]),
          ...(block.total ? [block.total.map(cellText).join(" | ")] : []),
        ];
      case "link":
        return [block.url];
      default:
        return [block.text];
    }
  });
}

function linkText(link: { url: string; text?: string } | null | undefined): string[] {
  return link ? [link.text ?? link.url] : [];
}

function cellText(cell: PdfCell): string {
  return typeof cell === "string" ? cell : [cell.text].flat().join(" ");
}
