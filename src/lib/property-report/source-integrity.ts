import { createHash } from "node:crypto";
import type { AuctionSale } from "../types";

// A capture timestamp or gallery reorder does not change the report's findings.
const ignoredKeys = new Set(["created_at", "updated_at", "media"]);

/**
 * Champs de suivi du pipeline, à toute profondeur de la ligne : des dates et traces de lecture, jamais
 * des faits de la vente, réécrits quand la source est recontrôlée sans que rien n'ait changé. Ignorés à
 * partir de l'empreinte `v3:` ; avant, un rapport partagé devenait « à actualiser » au premier recontrôle.
 * - `source_checks` : journal des lectures de la page d'origine (`record_source_checks`,
 *   services/data-pipeline/src/freshness.py) : date, version de l'extracteur, type de capture et empreintes
 *   de la page telle que ce type de capture la lit (elles alternent entre annonce et page de détail sans
 *   changement de la page). Les faits qu'il empreint sont des colonnes de la ligne, empreintes elles-mêmes.
 * - `checked_at`, `attempted_at`, `run_id` : dates et run de chaque passage d'une source dans
 *   `source_presence` (`record_source_presence`, services/data-pipeline/src/autonomous_runner.py) ;
 *   `checked_at` aussi sur les sources réglementaires de `sale_procedure`.
 * - `verified_at` : date de la classification de `sale_procedure`, refaite à chaque passage
 *   (`classify_sale_procedure`, services/data-pipeline/src/sale_procedure.py).
 * - `captured_at`, `processing_at` : dates de capture et de traitement des preuves des observations de
 *   `source_blocks.listing_completeness` (services/data-pipeline/src/extraction_profiles.py).
 */
const trackingKeys = new Set([
  "source_checks",
  "checked_at",
  "attempted_at",
  "run_id",
  "verified_at",
  "captured_at",
  "processing_at",
]);

/**
 * Mise en production de la colonne `sale_conditions` (migration 20261103110000). Une empreinte `v1:`
 * enregistrée avant cet instant a été calculée sans la colonne ; après, une valeur nulle ne doit
 * plus être acceptée comme « inchangée » quand les conditions se remplissent.
 */
const SALE_CONDITIONS_COLUMN_SINCE = Date.parse("2026-11-03T11:00:00Z");

/**
 * - `v1` laisse de côté `sale_conditions` quand elle est vide ;
 * - `v2` l'inclut toujours, même nulle : un rapport enregistré conditions vides n'est plus « à jour »
 *   une fois les conditions remplies ;
 * - `v3` (empreinte écrite aujourd'hui) est `v2` sans les champs de suivi (`trackingKeys`).
 */
type FingerprintVersion = "v1" | "v2" | "v3";

function canonical(value: unknown, version: FingerprintVersion, root = true): unknown {
  if (Array.isArray(value)) {
    return value
      .map((item) => canonical(item, version, false))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([key]) => !ignoredKeys.has(key))
      .filter(([key]) => version !== "v3" || !trackingKeys.has(key))
      .filter(([key, item]) => version !== "v1" || key !== "sale_conditions" || item != null);
    if (version !== "v1" && root && !entries.some(([key]) => key === "sale_conditions")) {
      entries.push(["sale_conditions", null]);
    }
    return Object.fromEntries(
      entries
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonical(item, version, false)]),
    );
  }
  return value ?? null;
}

/** L'empreinte de `sale` sous `version` ; les versions antérieures à `v3` ne servent qu'à relire. */
export function fingerprintAtVersion(version: FingerprintVersion, sale: AuctionSale): string {
  const digest = createHash("sha256")
    .update(JSON.stringify(canonical(sale, version)))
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
  if (fingerprint === fingerprintAtVersion("v2", sale)) return;
  if (typeof fingerprint === "string" && fingerprint.startsWith("v1:")) {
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
