import { cleanTextDeep } from "@/lib/clean-text";
import { asRecord } from "@/lib/guards";
import {
  redactDocumentLabel,
  redactFileNames,
  redactPersonalText,
} from "@/lib/personal-data-filter";
import type { AuctionSale } from "@/lib/types";

const PAGE_SUFFIX = / · page \d+$/;
const ADDRESS_KEY = /(?:^|_)urls?$|Urls?$/;
const LABEL_KEYS = new Set(["label", "sourceName", "source", "sources", "detail"]);
// Un mot simple (« cahier ») n'est remplacé que s'il occupe tout le champ, jamais au milieu d'une phrase.
const FILE_NAME_SHAPE = /[\s_.-]/;

/**
 * Filtre des textes à la lecture, commun à l'application, au lien partagé, au PDF et à la copie des données du
 * compte. Les adresses restent telles quelles ; un libellé repris d'un nom de fichier devient un libellé générique
 * partout où le rapport le cite.
 */
export function redactReportSnapshot(snapshot: Record<string, unknown>): Record<string, unknown> {
  const traceability = asRecord(snapshot.sourceTraceability);
  const entries = Array.isArray(traceability.entries) ? traceability.entries.map(asRecord) : null;
  const labels = fileNameLabels([...(entries ?? []), ...labelledItems(snapshot.analysis)]);
  const read = entries
    ? { ...snapshot, sourceTraceability: { ...traceability, entries: entries.map(withNeutralId) } }
    : snapshot;
  return redactValue(read, "", labels) as Record<string, unknown>;
}

/**
 * La vente dont un rapport analyse les blocs source, sans les noms qui se reconnaissent au champ où ils
 * sont écrits (« locataire: Kylian DUVALLIER loué »). Les analyses montrent la valeur sans son champ :
 * le filtre à la lecture ne les reconnaîtrait plus.
 */
export function withoutNamesToldByFields(sale: AuctionSale): AuctionSale {
  const bySource = sale.source_blocks_by_source;
  return {
    ...sale,
    source_blocks: redactFields(sale.source_blocks, "") as AuctionSale["source_blocks"],
    source_blocks_by_source:
      bySource &&
      Object.fromEntries(
        Object.entries(bySource).map(([name, blocks]) => [
          name,
          redactFields(blocks, "") as typeof blocks,
        ]),
      ),
  };
}

/** Les chemins sont ceux de `flattenKeyValues` (« occupation.occupant », « lots[0].locataire »). */
function redactFields(value: unknown, path: string): unknown {
  if (typeof value === "string") return redactFieldValue(path, value);
  if (Array.isArray(value))
    return value.map((item, index) => redactFields(item, `${path}[${index}]`));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      redactFields(item, path ? `${path}.${key}` : key),
    ]),
  );
}

/** La valeur telle quelle quand le nom du champ n'apprend rien de plus au filtre. */
function redactFieldValue(path: string, value: string): string {
  const text = cleanTextDeep(value) ?? "";
  const redacted = redactPersonalText(`${path}: ${text}`);
  if (redacted === `${path}: ${redactPersonalText(text)}`) return value;
  if (!redacted.startsWith(path)) return "Un particulier";
  return redacted.slice(path.length).replace(/^[\s:,;.-]+/, "") || "Un particulier";
}

/** L'identifiant d'une entrée est composé de son libellé et de son adresse : il est reconstruit sans eux. */
function withNeutralId(entry: Record<string, unknown>, index: number): Record<string, unknown> {
  return { ...entry, id: `${entry.kind ?? "source"}-${index}` };
}

/** Pièces cadastrales, points d'urbanisme et points juridiques (`source` : le libellé d'une pièce, page comprise). */
function labelledItems(analysis: unknown): Record<string, unknown>[] {
  const { cadastralAnalysis, urbanPlanningAnalysis, legalAttentionAnalysis } = asRecord(analysis);
  return [
    asRecord(cadastralAnalysis).documents,
    asRecord(urbanPlanningAnalysis).items,
    asRecord(legalAttentionAnalysis).items,
  ].flatMap((items) => (Array.isArray(items) ? items.map(asRecord) : []));
}

/** Libellés repris d'un nom de fichier, avec le libellé générique qui les remplace ; les plus longs d'abord. */
function fileNameLabels(items: Record<string, unknown>[]): Map<string, string> {
  const labels = new Map<string, string>();
  for (const { label, sourceName, source, url } of items) {
    for (const value of [label, sourceName, source]) {
      if (typeof value !== "string") continue;
      const text = value.replace(PAGE_SUFFIX, "").trim();
      const shown = redactDocumentLabel(text, url);
      if (text && shown !== redactPersonalText(text)) labels.set(singleSpaced(text), shown);
    }
  }
  return new Map([...labels].sort(([a], [b]) => b.length - a.length));
}

function singleSpaced(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/** Le libellé où qu'il soit dans un texte, quel que soit le nombre d'espaces entre ses mots. */
function anywhere(label: string): RegExp {
  return new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll(" ", "\\s+"), "g");
}

function redactValue(value: unknown, key: string, labels: Map<string, string>): unknown {
  if (typeof value === "string") return redactString(value, key, labels);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, key, labels));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [name, redactValue(item, name, labels)]),
  );
}

function redactString(value: string, key: string, labels: Map<string, string>): string {
  if (ADDRESS_KEY.test(key)) return value;
  const page = PAGE_SUFFIX.exec(value)?.[0] ?? "";
  const whole = LABEL_KEYS.has(key)
    ? labels.get(singleSpaced(value.slice(0, value.length - page.length)))
    : undefined;
  if (whole) return `${whole}${page}`;
  let text = value;
  for (const [name, shown] of labels) {
    if (FILE_NAME_SHAPE.test(name)) text = text.replace(anywhere(name), shown);
  }
  return redactPersonalText(redactFileNames(text));
}
