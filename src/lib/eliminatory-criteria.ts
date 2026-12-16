import {
  isOccupiedOccupancyStatus,
  isVacantOccupancyStatus,
  occupancyClass,
  occupancyDetail,
} from "@/lib/occupancy-status";
import type { VisitToPrepare } from "@/lib/sale-key-facts";
import type { SaleProcedurePresentation } from "@/lib/sale-procedure";
import { saleLegalFrameworkLabel, saleProcedureIsConfirmed } from "@/lib/sale-procedure-labels";
import type { SaleRisk } from "@/lib/types";

/**
 * Critères éliminatoires : ce qu'un utilisateur ne retient pas dans une vente, et pour chaque vente
 * l'état de chaque critère coché. « Respecté » : la vente ne présente pas ce que l'utilisateur
 * écarte ; « non respecté » : elle le présente ; « inconnu » : rien ne permet de le dire. Chaque
 * critère lit une règle existante, jamais une copie : l'occupation (`occupancy-status.ts`), la
 * visite à préparer (`visitToPrepare`), la procédure lue comme la fiche la lit (`getSaleProcedure`)
 * et les risques qualifiés par le pipeline (`risks`). Module sans dépendance lourde : ni React, ni
 * Supabase.
 */

/** Liste fermée des critères, dans l'ordre d'affichage. */
export const ELIMINATORY_CRITERIA = [
  "occupied",
  "rented",
  "judicial_partition",
  "no_visit",
  "major_works_or_defects",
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
  major_works_or_defects: "Travaux importants ou désordres signalés",
  easement: "Servitude",
  asbestos: "Amiante",
};

const STATE_LABELS: Record<CriterionState, string> = {
  met: "respecté",
  unmet: "non respecté",
  unknown: "inconnu",
};

export function criterionStateLabel(key: EliminatoryCriterion, state: CriterionState): string {
  return `${ELIMINATORY_CRITERION_LABELS[key]} : ${STATE_LABELS[state]}`;
}

/**
 * Ce que la règle lit d'une vente. Chaque clé est due : `undefined` dit « non chargé » (colonne
 * absente des cartes de la liste, droit non ouvert) et donne « inconnu » avec la raison « Donnée non
 * disponible », jamais « respecté ».
 */
export type EliminatoryCriteriaSale = {
  /** La colonne `occupancy_status`. */
  occupancyStatus: string | null | undefined;
  /** La procédure telle que `getSaleProcedure` la lit (cadre de `sale_procedure` d'abord). */
  procedure: Pick<SaleProcedurePresentation, "legalFramework" | "verificationStatus"> | undefined;
  /**
   * La visite telle que `visitToPrepare` la lit : `null` pour une vente passée, reportée ou annulée.
   * `undefined` sans les visites (`visit_dates`, `source_blocks`), absentes des cartes de la liste.
   */
  visit: VisitToPrepare | null | undefined;
  /**
   * Les risques qualifiés par le pipeline. `undefined` quand ce compte ne les reçoit pas : les vues
   * d'un compte Découverte et d'une vente débloquée les servent vides (`[]`), ce qui se lirait
   * « aucune mention relevée ».
   */
  risks: readonly Pick<SaleRisk, "risk_label" | "severity">[] | null | undefined;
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
const RENTED: Verdict = { state: "unmet", reason: "Bien loué selon l’annonce" };

function occupancyOf(sale: EliminatoryCriteriaSale): string | null | undefined {
  const status = sale.occupancyStatus;
  return status === undefined ? undefined : typeof status === "string" ? status : null;
}

function judgeOccupied(sale: EliminatoryCriteriaSale): Verdict {
  const status = occupancyOf(sale);
  if (status === undefined) return NOT_AVAILABLE;
  if (isOccupiedOccupancyStatus(status)) {
    // Un bien loué n'est pas libre : il compte comme occupé, comme partout ailleurs.
    return occupancyClass(status) === "rented"
      ? RENTED
      : { state: "unmet", reason: "Bien occupé selon l’annonce" };
  }
  return isVacantOccupancyStatus(status) ? VACANT : OCCUPANCY_NOT_STATED;
}

function judgeRented(sale: EliminatoryCriteriaSale): Verdict {
  const status = occupancyOf(sale);
  if (status === undefined) return NOT_AVAILABLE;
  switch (occupancyClass(status)) {
    case "rented":
      return RENTED;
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

/**
 * Une licitation relevée suffit à écarter la vente. Un autre type de vente ne l'écarte que confirmé :
 * le pipeline cherche la saisie immobilière avant la licitation, une licitation peut donc être lue
 * comme une saisie.
 */
function judgePartition({ procedure }: EliminatoryCriteriaSale): Verdict {
  if (!procedure) return NOT_AVAILABLE;
  const confirmed = saleProcedureIsConfirmed(procedure);
  if (procedure.legalFramework === "judicial_partition") {
    return {
      state: "unmet",
      reason: confirmed ? "Vente sur licitation" : "Licitation relevée, non confirmée",
    };
  }
  if (procedure.legalFramework === "unknown") {
    return { state: "unknown", reason: "Cadre de la vente non précisé" };
  }
  return confirmed
    ? { state: "met", reason: "Vente hors licitation" }
    : {
        state: "unknown",
        reason: `Type de vente relevé : ${saleLegalFrameworkLabel(procedure.legalFramework)}, non confirmé`,
      };
}

/**
 * Seule une visite à venir dont le jour se lit respecte le critère (`next`) : un texte de visite sans
 * tel jour (« Pas de visite », date passée, illisible ou en cours de vérification) n'en est pas une.
 * Une absence de visite annoncée ne prouve pas qu'il n'y en aura pas : le critère n'est jamais « non
 * respecté ».
 */
function judgeNoVisit({ visit }: EliminatoryCriteriaSale): Verdict {
  if (visit === undefined) return NOT_AVAILABLE;
  switch (visit?.kind) {
    case "next":
      return { state: "met", reason: "Visite à venir annoncée" };
    case "toConfirm":
      return { state: "unknown", reason: "Mention de visite sans date à venir confirmée" };
    default:
      return { state: "unknown", reason: "Aucune visite à venir annoncée à ce jour" };
  }
}

/**
 * Libellés de risques du pipeline lus par les critères (`RISK_PATTERNS`, `asset_normalization.py`) ;
 * un test lit ce fichier et tombe s'ils changent.
 */
export const PIPELINE_RISK_LABELS = {
  works: "travaux",
  easement: "servitude",
  asbestos: "amiante",
} as const;

/**
 * Gravité la plus haute que le pipeline donne aux travaux (`_works_severity`) : gros travaux, ruine,
 * insalubrité, dégât des eaux, infiltrations.
 */
export const MAJOR_WORKS_SEVERITY = 5;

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

function judgeMajorWorks(sale: EliminatoryCriteriaSale): Verdict {
  const works = risksLabelled(sale, PIPELINE_RISK_LABELS.works);
  if (!works) return NOT_AVAILABLE;
  if (
    works.some((risk) => typeof risk.severity === "number" && risk.severity >= MAJOR_WORKS_SEVERITY)
  ) {
    return { state: "unmet", reason: "Travaux importants ou désordres mentionnés" };
  }
  return works.length
    ? {
        state: "unknown",
        reason: "Travaux mentionnés, sans gros travaux ni dégât des eaux relevés",
      }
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
  major_works_or_defects: judgeMajorWorks,
  easement: judgeMention(PIPELINE_RISK_LABELS.easement, "Servitude mentionnée"),
  asbestos: judgeMention(PIPELINE_RISK_LABELS.asbestos, "Présence d’amiante mentionnée"),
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
