import { occupancyClass, occupancyDetail } from "@/lib/occupancy-status";
import type { SaleLegalFramework, SaleRisk } from "@/lib/types";

/**
 * Critères éliminatoires : ce qu'un utilisateur ne retient pas dans une vente, et pour chaque vente
 * l'état de chaque critère coché. « Respecté » : la vente ne présente pas ce que l'utilisateur
 * écarte ; « non respecté » : elle le présente ; « inconnu » : rien ne permet de le dire. Chaque
 * critère lit une règle existante, jamais une copie : l'occupation (`occupancyClass`), les visites
 * (`listingVisits`), le cadre de la vente (`sale_legal_framework`) et les risques qualifiés par le
 * pipeline (`risks`). Module sans dépendance lourde : ni React, ni Supabase.
 */

/** Liste fermée des critères, dans l'ordre d'affichage. */
export const ELIMINATORY_CRITERIA = [
  "occupied",
  "rented",
  "judicial_partition",
  "no_visit",
  "heavy_works",
  "easement",
  "asbestos",
] as const;

export type EliminatoryCriterion = (typeof ELIMINATORY_CRITERIA)[number];

export type CriterionState = "met" | "unmet" | "unknown";

export const ELIMINATORY_CRITERION_LABELS: Record<EliminatoryCriterion, string> = {
  occupied: "Bien occupé",
  rented: "Bien loué",
  judicial_partition: "Licitation (indivision)",
  no_visit: "Aucune visite annoncée",
  heavy_works: "Travaux lourds",
  easement: "Servitude",
  asbestos: "Amiante",
};

const STATE_LABELS: Record<CriterionState, string> = {
  met: "respecté",
  unmet: "non respecté",
  unknown: "inconnu",
};

/** « Bien occupé : non respecté ». */
export function criterionStateLabel(key: EliminatoryCriterion, state: CriterionState): string {
  return `${ELIMINATORY_CRITERION_LABELS[key]} : ${STATE_LABELS[state]}`;
}

/**
 * Ce que la règle lit d'une vente. Un champ absent (colonne non chargée, droit non ouvert) donne
 * « inconnu » avec la raison « Donnée non disponible », jamais « respecté ».
 */
export type EliminatoryCriteriaSale = {
  occupancy_status?: string | null;
  sale_legal_framework?: string | null;
  /** Les visites annoncées, telles que `listingVisits` (`sale-listing.ts`) les lit dans la vente. */
  visits?: readonly string[];
  /**
   * Les risques qualifiés par le pipeline. À omettre quand ce compte ne les reçoit pas : les vues
   * d'un compte Découverte et d'une vente débloquée les servent vides (`[]`), ce qui se lirait
   * « aucune mention relevée ».
   */
  risks?: readonly Pick<SaleRisk, "risk_label" | "severity">[] | null;
};

export type CriterionJudgement = {
  key: EliminatoryCriterion;
  state: CriterionState;
  reason: string;
};

type Verdict = Omit<CriterionJudgement, "key">;

const NOT_AVAILABLE: Verdict = { state: "unknown", reason: "Donnée non disponible" };
/** Une lecture partielle de l'annonce et des pièces ne prouve pas une absence. */
const NO_MENTION: Verdict = { state: "unknown", reason: "Aucune mention relevée" };
const OCCUPANCY_NOT_STATED: Verdict = { state: "unknown", reason: "Occupation non précisée" };
const VACANT: Verdict = { state: "met", reason: "Bien libre selon l’annonce" };

function occupancyOf(sale: EliminatoryCriteriaSale): string | null | undefined {
  const status = sale.occupancy_status;
  return status === undefined ? undefined : typeof status === "string" ? status : null;
}

function judgeOccupied(sale: EliminatoryCriteriaSale): Verdict {
  const status = occupancyOf(sale);
  if (status === undefined) return NOT_AVAILABLE;
  switch (occupancyClass(status)) {
    case "occupied":
      return { state: "unmet", reason: "Bien occupé selon l’annonce" };
    case "rented":
      return {
        state: "met",
        reason: "Bien loué selon l’annonce : relève du critère « Bien loué »",
      };
    case "vacant":
      return VACANT;
    default:
      return OCCUPANCY_NOT_STATED;
  }
}

function judgeRented(sale: EliminatoryCriteriaSale): Verdict {
  const status = occupancyOf(sale);
  if (status === undefined) return NOT_AVAILABLE;
  switch (occupancyClass(status)) {
    case "rented":
      return { state: "unmet", reason: "Bien loué selon l’annonce" };
    case "vacant":
      return VACANT;
    case "occupied":
      // Un bien dit seulement « occupé » peut l'être par un locataire.
      switch (occupancyDetail(status)) {
        case "squatted":
          return { state: "met", reason: "Bien occupé sans droit ni titre selon l’annonce" };
        case "owner_occupied":
          return { state: "met", reason: "Bien occupé par son propriétaire selon l’annonce" };
        default:
          return { state: "unknown", reason: "Bien occupé, sans précision sur un bail" };
      }
    default:
      return OCCUPANCY_NOT_STATED;
  }
}

/** Les autres cadres connus : un cadre ajouté au type doit être classé ici. */
const OTHER_LEGAL_FRAMEWORKS: Record<
  Exclude<SaleLegalFramework, "judicial_partition" | "unknown">,
  true
> = {
  judicial_seizure: true,
  insolvency: true,
  voluntary_notarial: true,
  state_sale: true,
};

function judgePartition(sale: EliminatoryCriteriaSale): Verdict {
  const framework = sale.sale_legal_framework;
  if (framework === undefined) return NOT_AVAILABLE;
  if (framework === "judicial_partition") {
    return { state: "unmet", reason: "Vente sur licitation" };
  }
  if (typeof framework === "string" && Object.hasOwn(OTHER_LEGAL_FRAMEWORKS, framework)) {
    return { state: "met", reason: "Vente hors licitation" };
  }
  return { state: "unknown", reason: "Cadre de la vente non précisé" };
}

function judgeNoVisit(sale: EliminatoryCriteriaSale): Verdict {
  if (!Array.isArray(sale.visits)) return NOT_AVAILABLE;
  return sale.visits.length > 0
    ? { state: "met", reason: "Visite annoncée" }
    : { state: "unmet", reason: "Aucune visite relevée dans l’annonce" };
}

/** Gravité que le pipeline donne aux gros travaux (`_works_severity`, `asset_normalization.py`). */
const HEAVY_WORKS_SEVERITY = 5;

/** Les risques retenus sous ce libellé du pipeline ; `null` quand les risques ne sont pas lus. */
function risksLabelled(
  sale: EliminatoryCriteriaSale,
  label: string,
): Pick<SaleRisk, "risk_label" | "severity">[] | null {
  if (!Array.isArray(sale.risks)) return null;
  return sale.risks.filter(
    (risk) =>
      typeof risk?.risk_label === "string" &&
      risk.risk_label.trim().toLocaleLowerCase("fr-FR") === label,
  );
}

function judgeHeavyWorks(sale: EliminatoryCriteriaSale): Verdict {
  const works = risksLabelled(sale, "travaux");
  if (!works) return NOT_AVAILABLE;
  if (
    works.some((risk) => typeof risk.severity === "number" && risk.severity >= HEAVY_WORKS_SEVERITY)
  ) {
    return { state: "unmet", reason: "Travaux lourds mentionnés" };
  }
  return works.length
    ? { state: "unknown", reason: "Travaux mentionnés, sans mention de travaux lourds" }
    : NO_MENTION;
}

function judgeMention(label: string, mentioned: string) {
  return (sale: EliminatoryCriteriaSale): Verdict => {
    const risks = risksLabelled(sale, label);
    if (!risks) return NOT_AVAILABLE;
    return risks.length ? { state: "unmet", reason: mentioned } : NO_MENTION;
  };
}

const JUDGES: Record<EliminatoryCriterion, (sale: EliminatoryCriteriaSale) => Verdict> = {
  occupied: judgeOccupied,
  rented: judgeRented,
  judicial_partition: judgePartition,
  no_visit: judgeNoVisit,
  heavy_works: judgeHeavyWorks,
  easement: judgeMention("servitude", "Servitude mentionnée"),
  asbestos: judgeMention("amiante", "Présence d’amiante mentionnée"),
};

/**
 * L'état de chaque critère coché pour une vente, dans l'ordre de `ELIMINATORY_CRITERIA` ; une clé
 * inconnue ou répétée est ignorée.
 */
export function judgeCriteria(
  sale: EliminatoryCriteriaSale,
  criteria: readonly EliminatoryCriterion[],
): CriterionJudgement[] {
  return ELIMINATORY_CRITERIA.filter((key) => criteria.includes(key)).map((key) => ({
    key,
    ...JUDGES[key](sale),
  }));
}

/** Nombre de critères par état : un filtre écarte une vente dès un « non respecté », ou un « inconnu ». */
export function countByState(
  judgements: readonly CriterionJudgement[],
): Record<CriterionState, number> {
  const counts: Record<CriterionState, number> = { met: 0, unmet: 0, unknown: 0 };
  for (const { state } of judgements) counts[state] += 1;
  return counts;
}
