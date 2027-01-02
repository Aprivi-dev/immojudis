import {
  isOccupiedOccupancyStatus,
  isVacantOccupancyStatus,
  occupancyClass,
  occupancyDetail,
} from "@/lib/occupancy-status";
import { lowerFirst } from "@/lib/format/text";
import type { VisitToPrepare } from "@/lib/sale-key-facts";
import {
  SALE_LEGAL_FRAMEWORKS,
  getSaleProcedure,
  type SaleProcedurePresentation,
} from "@/lib/sale-procedure";
import { saleLegalFrameworkLabel } from "@/lib/sale-procedure-labels";
import {
  EXCLUDED_POINT_LABELS,
  excludedPointsInOrder,
  type ExcludedPoint,
} from "@/lib/excluded-points-list";
import { isMajorWorksRisk, isRiskAbout } from "@/lib/pipeline-risks";
import type { AuctionSale, SaleRisk } from "@/lib/types";

/**
 * « Mes points à écarter » : ce qu'un utilisateur ne retient pas dans une vente, et pour chaque vente
 * l'état de chaque point coché. « Compatible avec vos choix » : la vente ne présente pas ce point ;
 * « contraire à vos choix » : elle le présente ; « inconnu » : rien ne permet de le dire. Distinct
 * des critères de sélection des Pépites (`pepite-policy.ts`). Chaque point lit une règle existante,
 * jamais une copie : l'occupation (`occupancy-status.ts`), la visite à préparer (`visitToPrepare`),
 * la procédure lue comme la fiche la lit (`getSaleProcedure`) et les risques qualifiés par le
 * pipeline (`risks`). Module sans dépendance lourde : ni React, ni Supabase. La liste des points et
 * leurs libellés sont dans `excluded-points-list.ts`.
 */

export type ExcludedPointState = "compatible" | "contrary" | "unknown";

const STATE_LABELS: Record<ExcludedPointState, string> = {
  compatible: "Compatible avec vos choix",
  contrary: "Contraire à vos choix",
  unknown: "Inconnu",
};

/** L'état d'un point suivi de sa raison : « Contraire à vos choix : Bien loué selon l’annonce ». */
export function excludedPointVerdictLabel({
  state,
  reason,
}: Pick<ExcludedPointJudgement, "state" | "reason">): string {
  return `${STATE_LABELS[state]} : ${reason}`;
}

/**
 * Ce que la règle lit d'une vente. Chaque clé est due : `undefined` dit « non chargé » et donne
 * « Donnée non disponible », jamais « compatible ».
 */
export type ExcludedPointsSale = {
  /** La colonne `occupancy_status`. */
  occupancyStatus: string | null | undefined;
  /** La procédure telle que `getSaleProcedure` la lit (cadre de `sale_procedure` d'abord). */
  procedure: Pick<SaleProcedurePresentation, "legalFramework"> | undefined;
  /**
   * `visitToPrepare(vente)`. `null` (vente passée, reportée ou annulée, dont la fiche n'affiche pas
   * le bilan) donne « Donnée non disponible ». Vente lue sans `visit_dates` ni `source_blocks`
   * (cartes de la liste) : passer `undefined`, pas `visitToPrepare(carte)`, qui lirait « aucune
   * visite ».
   */
  visit: VisitToPrepare | null | undefined;
  /**
   * Les risques qualifiés par le pipeline. Compte qui ne les reçoit pas (Découverte, vente
   * débloquée) : passer `undefined`, pas le `[]` que la vue sert, qui lirait « aucune mention ».
   */
  risks: readonly Pick<SaleRisk, "risk_label" | "severity">[] | null | undefined;
};

/**
 * Ce que la règle lit d'une vente telle qu'un écran l'a chargée : la fiche et la carte de résultat
 * passent par ici, pour un même verdict. `occupancyBlocked` : l'occupation est en cours de
 * vérification et n'est pas lue. `visit` : voir `ExcludedPointsSale.visit`. Des risques absents de
 * la ligne (lecture complète de la recherche) donnent « Donnée non disponible ».
 */
export function excludedPointsSaleOf(
  sale: AuctionSale,
  {
    occupancyBlocked,
    visit,
  }: { occupancyBlocked: boolean; visit: VisitToPrepare | null | undefined },
): ExcludedPointsSale {
  return {
    occupancyStatus: occupancyBlocked ? undefined : sale.occupancy_status,
    procedure: getSaleProcedure(sale),
    visit,
    risks: sale.risks,
  };
}

export type ExcludedPointJudgement = {
  key: ExcludedPoint;
  state: ExcludedPointState;
  reason: string;
};

type Verdict = Omit<ExcludedPointJudgement, "key">;

const NOT_AVAILABLE: Verdict = { state: "unknown", reason: "Donnée non disponible" };
/** Une lecture partielle de l'annonce et des pièces ne prouve pas une absence. */
const NO_MENTION: Verdict = { state: "unknown", reason: "Aucune mention relevée" };
const OCCUPANCY_NOT_STATED: Verdict = { state: "unknown", reason: "Occupation non précisée" };
const VACANT: Verdict = { state: "compatible", reason: "Bien libre selon l’annonce" };
const RENTED: Verdict = { state: "contrary", reason: "Bien loué selon l’annonce" };

function occupancyOf(sale: ExcludedPointsSale): string | null | undefined {
  const status = sale.occupancyStatus;
  return status === undefined ? undefined : typeof status === "string" ? status : null;
}

function judgeOccupied(sale: ExcludedPointsSale): Verdict {
  const status = occupancyOf(sale);
  if (status === undefined) return NOT_AVAILABLE;
  if (isOccupiedOccupancyStatus(status)) {
    // Un bien loué n'est pas libre : il compte comme occupé, comme partout ailleurs.
    return occupancyClass(status) === "rented"
      ? RENTED
      : { state: "contrary", reason: "Bien occupé selon l’annonce" };
  }
  return isVacantOccupancyStatus(status) ? VACANT : OCCUPANCY_NOT_STATED;
}

function judgeRented(sale: ExcludedPointsSale): Verdict {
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
          return { state: "compatible", reason: "Bien occupé sans droit ni titre selon l’annonce" };
        case "owner_occupied":
          return {
            state: "compatible",
            reason: "Bien occupé par son propriétaire selon l’annonce",
          };
        default:
          return { state: "unknown", reason: "Bien occupé, sans précision sur un bail" };
      }
    default:
      return OCCUPANCY_NOT_STATED;
  }
}

/**
 * Une licitation relevée suffit à rendre la vente contraire. Rien ne confirme un autre cadre : le
 * statut de vérification de la procédure porte sur le lieu de la vente, pas sur son cadre, et le
 * pipeline retient la saisie immobilière avant la licitation quand les deux sont écrites. Ce point
 * n'est donc jamais « compatible ».
 */
function judgePartition({ procedure }: ExcludedPointsSale): Verdict {
  if (!procedure) return NOT_AVAILABLE;
  const framework = SALE_LEGAL_FRAMEWORKS.find((value) => value === procedure.legalFramework);
  if (framework === "judicial_partition")
    return { state: "contrary", reason: "Licitation relevée" };
  if (!framework || framework === "unknown") {
    return { state: "unknown", reason: "Cadre de la vente non précisé" };
  }
  return {
    state: "unknown",
    reason: `Type de vente relevé : ${lowerFirst(saleLegalFrameworkLabel(framework))}`,
  };
}

/**
 * Seule une visite que `visitToPrepare` annonce comme prochaine (`next`) est compatible. Une absence
 * de visite annoncée ne prouve pas qu'il n'y en aura pas : le point n'est jamais « contraire ».
 */
function judgeNoVisit({ visit }: ExcludedPointsSale): Verdict {
  if (!visit) return NOT_AVAILABLE;
  switch (visit.kind) {
    case "next":
      return { state: "compatible", reason: "Visite à venir annoncée" };
    case "toConfirm":
      return { state: "unknown", reason: "Mention de visite sans date à venir confirmée" };
    default:
      return {
        state: "unknown",
        reason: "Aucune visite publiée pour l’instant ; une visite peut encore être annoncée",
      };
  }
}

type RiskSubject = Parameters<typeof isRiskAbout>[1];

/** Les risques retenus sur ce sujet ; `null` quand les risques ne sont pas lus. */
function risksAbout(
  sale: ExcludedPointsSale,
  subject: RiskSubject,
): Pick<SaleRisk, "risk_label" | "severity">[] | null {
  if (!Array.isArray(sale.risks)) return null;
  return sale.risks.filter((risk) => isRiskAbout(risk, subject));
}

function judgeMajorWorks(sale: ExcludedPointsSale): Verdict {
  const works = risksAbout(sale, "works");
  if (!works) return NOT_AVAILABLE;
  if (works.some(isMajorWorksRisk)) {
    return { state: "contrary", reason: "Travaux importants ou désordres mentionnés" };
  }
  return works.length
    ? {
        state: "unknown",
        reason: "Travaux mentionnés, sans gros travaux ni dégât des eaux relevés",
      }
    : NO_MENTION;
}

function judgeMention(subject: RiskSubject, mentioned: string) {
  return (sale: ExcludedPointsSale): Verdict => {
    const risks = risksAbout(sale, subject);
    if (!risks) return NOT_AVAILABLE;
    return risks.length ? { state: "contrary", reason: mentioned } : NO_MENTION;
  };
}

/** La donnée de la vente qu'un point lit (voir `ExcludedPointsSale`). */
type Reading = "occupancy" | "procedure" | "visit" | "risks";

const RULES: Record<
  ExcludedPoint,
  { reads: Reading; judge: (sale: ExcludedPointsSale) => Verdict }
> = {
  occupied: { reads: "occupancy", judge: judgeOccupied },
  rented: { reads: "occupancy", judge: judgeRented },
  judicial_partition: { reads: "procedure", judge: judgePartition },
  no_visit: { reads: "visit", judge: judgeNoVisit },
  major_works_or_defects: { reads: "risks", judge: judgeMajorWorks },
  easement: {
    reads: "risks",
    judge: judgeMention("easement", "Servitude mentionnée"),
  },
  asbestos: {
    reads: "risks",
    judge: judgeMention("asbestos", "Présence d’amiante mentionnée"),
  },
};

/** Un de ces points lit cette donnée de la vente (la recherche ne relit les risques que dans ce cas). */
export function excludedPointsRead(points: readonly ExcludedPoint[], reading: Reading): boolean {
  return excludedPointsInOrder(points).some((key) => RULES[key].reads === reading);
}

/**
 * L'état de chaque point coché pour une vente, dans l'ordre de la liste ; une clé inconnue ou
 * répétée est ignorée.
 */
export function judgeExcludedPoints(
  sale: ExcludedPointsSale,
  points: readonly ExcludedPoint[],
): ExcludedPointJudgement[] {
  return excludedPointsInOrder(points).map((key) => ({
    key,
    ...RULES[key].judge(sale),
  }));
}

/**
 * Filtre de la recherche : une vente est masquée dès qu'un point est contraire. Avec
 * `"contrary-or-unknown-occupancy"`, aussi quand un point d'occupation est inconnu (occupation non
 * précisée, en cours de vérification ou non disponible) ; un autre point inconnu ne masque jamais.
 */
export function excludedPointsHides(
  judgements: readonly ExcludedPointJudgement[],
  mode: "contrary" | "contrary-or-unknown-occupancy",
): boolean {
  return judgements.some(
    ({ key, state }) =>
      state === "contrary" ||
      (mode === "contrary-or-unknown-occupancy" &&
        state === "unknown" &&
        RULES[key].reads === "occupancy"),
  );
}

/** « Contraire à vos choix : Bien occupé, Servitude », dans l'ordre de la liste ; `null` sinon. */
export function contraryPointsNote(judgements: readonly ExcludedPointJudgement[]): string | null {
  const labels = judgements
    .filter(({ state }) => state === "contrary")
    .map(({ key }) => EXCLUDED_POINT_LABELS[key]);
  return labels.length ? `${STATE_LABELS.contrary} : ${labels.join(", ")}` : null;
}
