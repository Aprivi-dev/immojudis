import type { AudienceReadinessAnalysis } from "@/lib/audience-readiness-analysis";
import { dedupeStrings } from "@/lib/dedupe-strings";
import type { DemographicAnalysis } from "@/lib/demographic-analysis";
import type { DpeAnalysis } from "@/lib/dpe-analysis";
import {
  formatDate,
  formatPrice,
  formatPricePerM2,
  formatStartingPrice,
  formatSurface,
} from "@/lib/format";
import { asRecord, numberValue, stringOrNumberValue } from "@/lib/guards";
import type { LegalAttentionAnalysis } from "@/lib/legal-attention-analysis";
import type { NearbyServicesAnalysis } from "@/lib/nearby-services";
import type { NeighborhoodAnalysis } from "@/lib/neighborhood-analysis";
import type { RenovationAnalysis } from "@/lib/renovation-analysis";
import type { UrbanPlanningItem } from "@/lib/urban-planning-analysis";
import type { ValuationAudit } from "@/lib/valuation-audit";
import { savedCheckpointLabel, WITHHELD_CHECKPOINT_STATUS } from "./saved-wording";

/**
 * Lecture, pour la page du rapport partagé, des listes de l'analyse figée dans `report_snapshot`
 * (écrite par `./analysis.ts` à partir des modules `*-analysis.ts`). Les clés des tables de
 * libellés sont typées sur ces modules : un code renommé à l'écriture casse la compilation ici.
 *
 * Le PDF lit le même JSON dans `./pdf/`, avec d'autres mots : un champ renommé à l'écriture se corrige
 * aux deux endroits.
 *
 * Un rapport partagé peut être ancien (le lien n'a pas toujours d'échéance et l'instantané est
 * figé à l'enregistrement) : chaque entrée est lue comme un objet quelconque, et un code absent
 * des tables s'affiche tel quel au lieu de faire disparaître la ligne.
 */

type Priority =
  | LegalAttentionAnalysis["items"][number]["priority"]
  | UrbanPlanningItem["priority"]
  | AudienceReadinessAnalysis["checklist"][number]["priority"];

const PRIORITY_LABELS: Record<Priority, string> = {
  high: "Prioritaire",
  medium: "À vérifier",
  low: "Contrôle",
};

const AUDIENCE_CHECKLIST_STATUS_LABELS: Record<
  AudienceReadinessAnalysis["checklist"][number]["status"],
  string
> = {
  done: "OK",
  to_do: "À faire",
  watch: "À vérifier",
};

const URBAN_PLANNING_STATUS_LABELS: Record<UrbanPlanningItem["status"], string> = {
  documented: "Documenté",
  to_verify: "À confirmer",
  missing: "Manquant",
};

const RENOVATION_PRIORITY_LABELS: Record<
  RenovationAnalysis["priority"] | DpeAnalysis["renovationPriority"],
  string | null
> = {
  low: "Faible",
  medium: "À chiffrer",
  high: "Prioritaire",
  unknown: null,
};

const DPE_SOURCE_LABELS: Record<NonNullable<DpeAnalysis["source"]> | "risk_evidence", string> = {
  ademe: "Base ADEME",
  source_blocks: "Annonce",
  documents: "Pièces du dossier",
  /** Rapports enregistrés avant que la classe cesse d'être lue dans les risques. */
  risk_evidence: "Risques relevés pour la vente",
};

const LOCATION_QUALITY_LABELS: Record<NearbyServicesAnalysis["locationQuality"], string | null> = {
  coordinates: "Position du bien connue",
  address: "Adresse connue",
  commune: "Commune seulement",
  missing: null,
};

const NEIGHBORHOOD_SIGNAL_STATUS_LABELS: Record<
  NeighborhoodAnalysis["signals"][number]["status"],
  string
> = {
  positive: "Atout",
  watch: "À vérifier",
  to_enrich: "À confirmer",
};

const DEMOGRAPHIC_SIGNAL_STATUS_LABELS: Record<
  DemographicAnalysis["signals"][number]["status"],
  string
> = {
  source_signal: "D’après l’annonce",
  proxy: "Estimation indirecte",
};

const VALUATION_CHECKPOINT_STATUS_LABELS: Record<
  ValuationAudit["checkpoints"][number]["status"],
  string
> = {
  ok: "OK",
  watch: "À surveiller",
  risk: "Risque",
  missing: "Manquant",
};

function labelOf(labels: Partial<Record<string, string>>, code: string, fallback: string): string {
  return (Object.hasOwn(labels, code) ? labels[code] : undefined) ?? fallback;
}

/** Le libellé d'un code, ou `null` quand il n'y a rien à dire (code absent, inconnu ou sans donnée). */
function knownLabel(labels: Record<string, string | null>, code: unknown): string | null {
  const key = stringOrNumberValue(code, "");
  return Object.hasOwn(labels, key) ? labels[key] : null;
}

function textOf(record: Record<string, unknown>, key: string): string {
  return stringOrNumberValue(record[key], "");
}

/** Une ligne par entrée ; `dedupeStrings` autour d'elle quand deux entrées peuvent se montrer pareil. */
function lines(value: unknown, line: (record: Record<string, unknown>) => string): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => line(asRecord(item))).filter(Boolean);
}

function joinParts(parts: Array<string | null>): string {
  return parts.filter(Boolean).join(" · ");
}

function actionPart(record: Record<string, unknown>): string | null {
  const action = textOf(record, "action");
  return action ? `Action : ${action}` : null;
}

function priorityLabel(code: string): string {
  return labelOf(PRIORITY_LABELS, code, code);
}

export function renovationPriorityLabel(code: unknown): string | null {
  return knownLabel(RENOVATION_PRIORITY_LABELS, code);
}

export function dpeSourceLabel(code: unknown): string | null {
  return knownLabel(DPE_SOURCE_LABELS, code);
}

export function locationQualityLabel(code: unknown): string | null {
  return knownLabel(LOCATION_QUALITY_LABELS, code);
}

/** Indices d'occupation, de DPE ou de travaux : `{ label, source, excerpt }`. */
export function evidenceLines(value: unknown): string[] {
  return dedupeStrings(
    lines(value, (record) =>
      joinParts([textOf(record, "label"), textOf(record, "source"), textOf(record, "excerpt")]),
    ),
  );
}

export function neighborhoodSignalLines(value: unknown): string[] {
  return dedupeStrings(
    lines(value, (record) => {
      const status = textOf(record, "status");
      return joinParts([
        labelOf(NEIGHBORHOOD_SIGNAL_STATUS_LABELS, status, status),
        textOf(record, "label"),
        textOf(record, "source"),
        textOf(record, "detail"),
      ]);
    }),
  );
}

export function demographicSignalLines(value: unknown): string[] {
  return dedupeStrings(
    lines(value, (record) => {
      const status = textOf(record, "status");
      return joinParts([
        labelOf(DEMOGRAPHIC_SIGNAL_STATUS_LABELS, status, status),
        textOf(record, "label"),
        textOf(record, "source"),
        textOf(record, "detail"),
        textOf(record, "impact"),
      ]);
    }),
  );
}

export function legalAttentionLines(value: unknown): string[] {
  return lines(value, (record) =>
    joinParts([
      priorityLabel(textOf(record, "priority")),
      textOf(record, "label"),
      textOf(record, "reason"),
      actionPart(record),
    ]),
  );
}

export function urbanPlanningLines(value: unknown): string[] {
  return dedupeStrings(
    lines(value, (record) => {
      const status = textOf(record, "status");
      return joinParts([
        priorityLabel(textOf(record, "priority")),
        labelOf(URBAN_PLANNING_STATUS_LABELS, status, status),
        textOf(record, "label"),
        textOf(record, "source"),
        textOf(record, "detail"),
        actionPart(record),
      ]);
    }),
  );
}

/** Transactions DVF retenues et historique de l'adresse. */
export function marketComparableLines(value: unknown): string[] {
  return lines(value, (record) => {
    const date = textOf(record, "date");
    const totalPrice = numberValue(record.totalPriceEur);
    const pricePerM2 = numberValue(record.pricePerM2);
    const surface = numberValue(record.surfaceM2);
    const distance = numberValue(record.distanceM);
    return joinParts([
      date ? formatDate(date) : null,
      stringOrNumberValue(record.type, "Bien"),
      totalPrice != null ? formatPrice(totalPrice) : null,
      pricePerM2 != null ? formatPricePerM2(pricePerM2) : null,
      surface != null ? formatSurface(surface) : null,
      distance != null ? `${Math.round(distance)} m` : null,
    ]);
  });
}

export function valuationCheckpointLines(value: unknown): string[] {
  return lines(value, (record) => {
    const status = textOf(record, "status");
    return joinParts([
      record.withheld === true
        ? WITHHELD_CHECKPOINT_STATUS
        : labelOf(VALUATION_CHECKPOINT_STATUS_LABELS, status, status),
      savedCheckpointLabel(record),
      textOf(record, "detail"),
      actionPart(record),
    ]);
  });
}

/** Biens comparables encore en vente. */
export function activeComparableLines(value: unknown): string[] {
  return lines(value, (record) => {
    const saleDate = textOf(record, "saleDate");
    const startingPrice = numberValue(record.startingPriceEur);
    const pricePerM2 = numberValue(record.pricePerM2);
    const surface = numberValue(record.surfaceM2);
    return joinParts([
      textOf(record, "matchLabel"),
      stringOrNumberValue(record.title, "Bien actif"),
      textOf(record, "city"),
      saleDate ? formatDate(saleDate) : null,
      startingPrice != null ? formatStartingPrice(startingPrice) : null,
      pricePerM2 != null ? formatPricePerM2(pricePerM2) : null,
      surface != null ? formatSurface(surface) : null,
    ]);
  });
}

export function audienceChecklistLines(value: unknown): string[] {
  return lines(value, (record) => {
    const status = textOf(record, "status");
    return joinParts([
      labelOf(AUDIENCE_CHECKLIST_STATUS_LABELS, status, status),
      priorityLabel(textOf(record, "priority")),
      textOf(record, "label"),
      textOf(record, "detail"),
      actionPart(record),
    ]);
  });
}
