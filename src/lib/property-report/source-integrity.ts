import { createHash } from "node:crypto";
import type { AuctionSale } from "../types";

// A capture timestamp or gallery reorder does not change the report's findings.
const ignoredKeys = new Set(["created_at", "updated_at", "media"]);

const procedureTracking = [
  "verification.verified_at",
  "verification.regulatory_sources[].checked_at",
];
const observationTracking = [
  "evidence[].captured_at",
  "evidence[].processing_at",
  "conflicts[].captured_at",
];

/**
 * Champs de suivi du pipeline : des dates et traces de lecture, jamais des faits de la vente,
 * réécrits quand la source est recontrôlée sans que rien n'ait changé. Ignorés à partir de
 * l'empreinte `v3:` ; avant, un rapport partagé devenait « à actualiser » au premier recontrôle.
 * Chacun est désigné par son chemin dans la ligne de `v_auction_sales_app` (`*` : toute clé,
 * `[]` : tout élément de liste), jamais par son seul nom : une clé inconnue, ou un nom connu placé
 * ailleurs, reste dans l'empreinte. Au pire un rapport demande à tort d'être actualisé ; jamais il
 * ne se dit à tort à jour.
 * - `source_checks` : journal des lectures de la page d'origine (`record_source_checks`,
 *   services/data-pipeline/src/freshness.py) : date, version de l'extracteur, type de capture et
 *   empreintes de la page telle que ce type de capture la lit (elles alternent entre annonce et
 *   page de détail sans changement de la page). Les faits qu'il empreint sont des colonnes de la
 *   ligne, empreintes elles-mêmes. L'exclure n'est sans risque que grâce à `analysis_status` (et à
 *   `llm_display_description`, `about_description`) : quand `record_source_checks` détecte un
 *   changement de la page, `invalidate_analysis` remet l'analyse en attente et retire la
 *   description, ce qui change l'empreinte. Ces colonnes ne doivent donc jamais être exclues.
 * - `source_presence.*` : `availability`, `attempted_at`, `checked_at` et `run_id` décrivent le
 *   dernier passage de la collecte (`record_source_presence`,
 *   services/data-pipeline/src/autonomous_runner.py ; projetés par
 *   `app_private.auction_sale_source_presence_json`, migration 20261008102630). `availability` dit
 *   si ce passage a abouti, pas si la vente est en ligne. `state` (présente ou absente) est le
 *   fait : il reste.
 * - `sale_procedure`, recopiée dans `source_blocks` et, par source, `source_blocks_by_source` :
 *   `verification.verified_at` et le `checked_at` de chaque source réglementaire datent la
 *   classification, refaite à chaque passage (`classify_sale_procedure`,
 *   services/data-pipeline/src/sale_procedure.py).
 * - `listing_completeness.source_field_observations`, dans `source_blocks` et
 *   `source_blocks_by_source` : `captured_at` et `processing_at` des preuves, `captured_at` des
 *   valeurs en conflit, pour chaque champ et chaque canal du contact
 *   (`build_source_field_observations`, services/data-pipeline/src/extraction_profiles.py).
 */
export const TRACKING_PATHS: readonly string[] = [
  "source_checks",
  ...["availability", "attempted_at", "checked_at", "run_id"].map(
    (key) => `source_presence.*.${key}`,
  ),
  ...[
    "sale_procedure",
    "source_blocks.sale_procedure",
    "source_blocks_by_source.*.sale_procedure",
  ].flatMap((block) => procedureTracking.map((path) => `${block}.${path}`)),
  ...["source_blocks", "source_blocks_by_source.*"].flatMap((blocks) =>
    ["source_field_observations.*", "source_field_observations.*.channels.*"].flatMap((field) =>
      observationTracking.map((path) => `${blocks}.listing_completeness.${field}.${path}`),
    ),
  ),
];

/** Un chemin découpé en segments : une clé, `*` (toute clé) ou `ARRAY_ITEM` (tout élément). */
type PathPattern = readonly string[];
const ARRAY_ITEM = "[]";

const trackingPatterns: PathPattern[] = TRACKING_PATHS.map((path) =>
  path
    .split(".")
    .flatMap((segment) =>
      segment.endsWith(ARRAY_ITEM) ? [segment.slice(0, -ARRAY_ITEM.length), ARRAY_ITEM] : [segment],
    ),
);

/** Les chemins qui passent par la clé `key` (`null` : un élément), à la profondeur `depth`. */
function descend(
  patterns: readonly PathPattern[],
  depth: number,
  key: string | null,
): PathPattern[] {
  return patterns.filter((pattern) => {
    const segment = pattern[depth];
    if (segment === ARRAY_ITEM) return key === null;
    return key !== null && (segment === "*" || segment === key);
  });
}

/**
 * Mise en production de la colonne `sale_conditions` (migration 20261103110000). Une empreinte `v1:`
 * enregistrée avant cet instant a été calculée sans la colonne ; après, une valeur nulle ne doit
 * plus être acceptée comme « inchangée » quand les conditions se remplissent.
 */
const SALE_CONDITIONS_COLUMN_SINCE = Date.parse("2026-11-03T11:00:00Z");

/**
 * Colonnes booléennes de la vue qui ne disent un fait que quand elles valent `true` : toute autre valeur vaut une
 * colonne absente, dans les trois versions.
 *
 * L'empreinte couvre TOUTE la ligne de `v_auction_sales_app`, lue par `select("*")` : une colonne ajoutée à la vue y
 * entre sans que rien ne le dise. Vide (`null`), elle ne change rien en `v3`. Avec une valeur sur chaque vente (un
 * booléen `not null default false`), elle périmerait d'un coup tous les rapports enregistrés et leurs liens
 * partagés : l'inscrire ici, et mettre ce code en ligne AVANT la migration de la vue.
 * - `partial_rights` : droit partiel mentionné par l'annonce (migration 20270103200100). `false` ne dit que « aucune
 *   mention lue » ; `true` est un fait nouveau, qui périme le rapport.
 */
const factOnlyWhenTrueColumns: ReadonlySet<string> = new Set(["partial_rights"]);

/**
 * Colonnes ajoutées à la vue après les formats `v1` et `v2`, qui comptent une valeur vide : vides, elles y valent une
 * colonne absente, comme en `v3`. Remplies, elles sont un fait nouveau, qui périme le rapport.
 * - `postponed_new_date` : nouvelle date d'une vente reportée (migration 20270104234500).
 */
const factOnlyWhenFilledColumns: ReadonlySet<string> = new Set(["postponed_new_date"]);

/**
 * - `v1` laisse de côté `sale_conditions` quand elle est vide ;
 * - `v2` l'inclut toujours, même nulle : un rapport enregistré conditions vides n'est plus « à jour »
 *   une fois les conditions remplies ;
 * - `v3` (empreinte écrite aujourd'hui) diffère de `v2` en trois points :
 *   - les champs de suivi (`TRACKING_PATHS`) en sont exclus ;
 *   - une clé nulle ou `undefined` vaut une clé absente, à tout niveau : une colonne ajoutée à la
 *     vue ne périme pas les rapports tant qu'elle est vide (une valeur qui devient nulle reste un
 *     changement) ;
 *   - clés et éléments de liste sont triés par l'opérateur `<` (unités de code), sans locale :
 *     `localeCompare` tient pour égales des chaînes canoniquement équivalentes (NFC et NFD), dont
 *     l'ordre dépendait alors de l'ordre d'arrivée.
 */
type FingerprintVersion = "v1" | "v2" | "v3";

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byLocale = (a: string, b: string) => a.localeCompare(b);

/** `patterns` : les chemins de `TRACKING_PATHS` passant par `value`, à la profondeur `depth`. */
function canonical(
  value: unknown,
  version: FingerprintVersion,
  patterns: readonly PathPattern[],
  depth: number,
): unknown {
  const order = version === "v3" ? byCodeUnit : byLocale;
  if (Array.isArray(value)) {
    const itemPatterns = descend(patterns, depth, null);
    return value
      .map((item) => canonical(item, version, itemPatterns, depth + 1))
      .sort((a, b) => order(JSON.stringify(a), JSON.stringify(b)));
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([key]) => !ignoredKeys.has(key))
      .filter(([key, item]) => depth > 0 || item === true || !factOnlyWhenTrueColumns.has(key))
      .filter(([key, item]) => depth > 0 || item != null || !factOnlyWhenFilledColumns.has(key))
      .filter(([key, item]) => version !== "v1" || key !== "sale_conditions" || item != null)
      .filter(([, item]) => version !== "v3" || item != null)
      .map(([key, item]): [string, unknown, PathPattern[]] => [
        key,
        item,
        descend(patterns, depth, key),
      ])
      .filter(([, , below]) => !below.some((pattern) => pattern.length === depth + 1));
    if (version === "v2" && depth === 0 && !entries.some(([key]) => key === "sale_conditions")) {
      entries.push(["sale_conditions", null, []]);
    }
    return Object.fromEntries(
      entries
        .sort(([a], [b]) => order(a, b))
        .map(([key, item, below]) => [key, canonical(item, version, below, depth + 1)]),
    );
  }
  return value ?? null;
}

/** L'empreinte de `sale` sous `version` ; les versions antérieures à `v3` ne servent qu'à relire. */
export function fingerprintAtVersion(version: FingerprintVersion, sale: AuctionSale): string {
  const patterns = version === "v3" ? trackingPatterns : [];
  const digest = createHash("sha256")
    .update(JSON.stringify(canonical(sale, version, patterns, 0)))
    .digest("hex");
  return `${version}:${digest}`;
}

export function reportSourceFingerprint(sale: AuctionSale): string {
  return fingerprintAtVersion("v3", sale);
}

export class ReportSourceChangedError extends Error {
  constructor() {
    super(
      "Les données de ce rapport doivent être actualisées. Ouvrez l’annonce et sauvegardez à nouveau votre analyse avant de l’exporter ou de la partager.",
    );
    this.name = "ReportSourceChangedError";
  }
}

export function assertReportSourceCurrent(snapshot: unknown, sale: AuctionSale): void {
  const record =
    snapshot && typeof snapshot === "object" ? (snapshot as Record<string, unknown>) : {};
  const fingerprint = record.sourceFingerprint;
  if (fingerprint === reportSourceFingerprint(sale)) return;
  // Un rapport `v2:` a été empreint avec les champs de suivi : seule l'égalité de toute la ligne prouve
  // qu'il est à jour. Après un recontrôle, l'empreinte ne dit plus si un fait a changé ; le rapport est
  // alors à actualiser, et sa nouvelle sauvegarde l'empreint en `v3:`.
  if (typeof fingerprint !== "string") throw new ReportSourceChangedError();
  if (fingerprint.startsWith("v2:") && fingerprint === fingerprintAtVersion("v2", sale)) return;
  if (fingerprint.startsWith("v1:")) {
    if (fingerprint === fingerprintAtVersion("v1", sale)) return;
    // Un rapport notarial enregistré avant la migration 20261103110000 a été empreint sans la
    // colonne `sale_conditions` (elle n'existait pas) : l'empreinte calculée avec
    // `sale_conditions: null` reste valide, pour qu'il ne demande pas d'être sauvegardé à nouveau
    // à cause de la seule colonne. Ce repli ne vaut que pour ces rapports antérieurs : ensuite,
    // des conditions ajoutées après l'enregistrement rendent le rapport périmé.
    const generatedAt = Date.parse(String(record.generatedAt ?? ""));
    if (
      sale.sale_conditions != null &&
      Number.isFinite(generatedAt) &&
      generatedAt < SALE_CONDITIONS_COLUMN_SINCE &&
      fingerprint === fingerprintAtVersion("v1", { ...sale, sale_conditions: null })
    ) {
      return;
    }
  }
  throw new ReportSourceChangedError();
}
