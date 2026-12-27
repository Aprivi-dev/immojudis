import { asRecord } from "@/lib/guards";
import { redactDocumentLabel, redactPersonalText } from "@/lib/personal-data-filter";

const PAGE_SUFFIX = / · page \d+$/;
const ADDRESS_KEY = /(?:^|_)url$|Url$/;
const ABSOLUTE_ADDRESS = /^https?:\/\//i;
const LABEL_KEYS = new Set(["label", "sourceName", "source", "detail"]);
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
  const labels = fileNameLabels([...(entries ?? []), ...analysisItems(snapshot.analysis)]);
  const read = entries
    ? { ...snapshot, sourceTraceability: { ...traceability, entries: entries.map(withNeutralId) } }
    : snapshot;
  return redactValue(read, "", labels) as Record<string, unknown>;
}

/** L'identifiant d'une entrée est composé de son libellé et de son adresse : il est reconstruit sans eux. */
function withNeutralId(entry: Record<string, unknown>, index: number): Record<string, unknown> {
  return { ...entry, id: `${entry.kind ?? "source"}-${index}` };
}

/** Points d'urbanisme et points juridiques : leur `source` est le libellé d'une pièce, page comprise. */
function analysisItems(analysis: unknown): Record<string, unknown>[] {
  const { urbanPlanningAnalysis, legalAttentionAnalysis } = asRecord(analysis);
  return [urbanPlanningAnalysis, legalAttentionAnalysis].flatMap((part) => {
    const { items } = asRecord(part);
    return Array.isArray(items) ? items.map(asRecord) : [];
  });
}

/** Libellés repris d'un nom de fichier, avec le libellé générique qui les remplace ; les plus longs d'abord. */
function fileNameLabels(items: Record<string, unknown>[]): Map<string, string> {
  const labels = new Map<string, string>();
  for (const { label, sourceName, source, url } of items) {
    for (const value of [label, sourceName, source]) {
      if (typeof value !== "string") continue;
      const text = value.replace(PAGE_SUFFIX, "").trim();
      const shown = redactDocumentLabel(text, url);
      if (text && shown !== redactPersonalText(text)) labels.set(text, shown);
    }
  }
  return new Map([...labels].sort(([a], [b]) => b.length - a.length));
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
  if (ADDRESS_KEY.test(key) && ABSOLUTE_ADDRESS.test(value)) return value;
  const page = PAGE_SUFFIX.exec(value)?.[0] ?? "";
  const whole = LABEL_KEYS.has(key)
    ? labels.get(value.slice(0, value.length - page.length).trim())
    : undefined;
  if (whole) return `${whole}${page}`;
  let text = value;
  for (const [name, shown] of labels) {
    if (FILE_NAME_SHAPE.test(name)) text = text.replaceAll(name, shown);
  }
  return redactPersonalText(text);
}
