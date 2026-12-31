import type { PdfBlock, PdfTable } from "@/lib/block-pdf";
import { textValue } from "@/lib/guards";

export type Pair = { label: string; value: string };

export function pairIf(label: string, value: string | number | null | undefined | false): Pair[] {
  return value ? [{ label, value: String(value) }] : [];
}

export function section(title: string | null, rows: Pair[], after: PdfBlock[] = []): PdfBlock[] {
  if (!rows.length) return [];
  return [
    ...(title ? [{ type: "heading" as const, text: title }] : []),
    { type: "pairs", rows },
    ...after,
  ];
}

export function tableOf(table: Omit<PdfTable, "type">): PdfBlock[] {
  return table.rows.length ? [{ type: "table", ...table }] : [];
}

export function notes(text: string | null | undefined): PdfBlock[] {
  return text ? [{ type: "note", text }] : [];
}

export function prefixed(prefix: string, value: unknown, suffix = ""): string | null {
  const text = textValue(value);
  return text && text !== "0" ? `${prefix}${text}${suffix}` : null;
}

export function sentence(text: string): string {
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

export function round(value: number, step: number): number {
  return Math.round(value / step) * step;
}

/** La minuscule d'un mot placé après deux-points ; un sigle (« DPE ») garde ses capitales. */
export function lowerWord(text: string): string {
  return /^\p{Lu}\p{Ll}/u.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** « Occupé · 3 indices. » → « Occupé. » : un nombre d'indices ne dit rien au lecteur. */
export function withoutClueCount(text: string | null): string | null {
  return (
    text?.replace(/ · \d+ indices?(?: dans les sources)?(?=\.|$)/, "").replaceAll(" · ", ", ") ??
    null
  );
}

/** Le résumé des travaux : sa fourchette dit d'où elle vient, car aucune pièce ne la donne. */
export function worksSummary(text: string | null): string | null {
  return withoutClueCount(
    text?.replace(
      / · (?=\d[\d\s]*€ à \d)/,
      ", budget estimé par Immojudis au m², pas un devis : ",
    ) ?? null,
  );
}
