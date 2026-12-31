import { guaranteeGapEur, saleGuarantee, type SaleGuarantee } from "@/lib/auction-cost-analysis";
import { calendarDaysBetween } from "@/lib/calendar-day";
import { counted } from "@/lib/format/counted";
import type { LegalAttentionAnalysis } from "@/lib/legal-attention-analysis";
import type { OccupancyAnalysis } from "@/lib/occupation-analysis";
import type { RenovationAnalysis } from "@/lib/renovation-analysis";
import type { AuctionSale, SaleDocumentRich } from "@/lib/types";

type AudienceReadinessStatus = "ready" | "needs_work" | "urgent" | "missing_date" | "past";

type AudienceReadinessItemStatus = "done" | "to_do" | "watch";
type AudienceReadinessPriority = "high" | "medium" | "low";

type AudienceReadinessItem = {
  key: string;
  label: string;
  status: AudienceReadinessItemStatus;
  priority: AudienceReadinessPriority;
  source: string;
  detail: string;
  action: string;
};

export type AudienceReadinessAnalysis = {
  available: boolean;
  status: AudienceReadinessStatus;
  label: string;
  urgency: "past" | "today" | "week" | "month" | "later" | "unknown";
  urgencyLabel: string;
  daysUntilAudience: number | null;
  audienceDate: string | null;
  visitDates: string[];
  progressPct: number;
  doneCount: number;
  totalCount: number;
  highPriorityOpenCount: number;
  checklist: AudienceReadinessItem[];
  summary: string;
  decisionImpact: string;
  nextActions: string[];
  limitations: string[];
};

import { publishedDay, sourceVisitExcerpt, visitHasPassed } from "./listing-evidence";
import { safeDocumentUrl } from "./documents";
import { dedupeStrings } from "@/lib/dedupe-strings";
import { localDateKey, localToday } from "@/lib/paris-time";
import { saleTimeZone } from "@/lib/sale-timezone";

export function buildAudienceReadinessAnalysis({
  sale,
  documents,
  occupancyAnalysis,
  renovationAnalysis,
  legalAttentionAnalysis,
  bidCeilingAvailable,
  marketRefusal,
  now = new Date(),
}: {
  sale: AuctionSale;
  documents: SaleDocumentRich[];
  occupancyAnalysis: OccupancyAnalysis;
  renovationAnalysis: RenovationAnalysis;
  legalAttentionAnalysis: LegalAttentionAnalysis;
  /** `null` : pas de plafond pour ce type de vente, le point n'est pas écrit. */
  bidCeilingAvailable: boolean | null;
  /** Pourquoi la vente n'est pas estimée, quand elle ne le sera pas. */
  marketRefusal?: string | null;
  now?: Date;
}): AudienceReadinessAnalysis {
  const timeZone = saleTimeZone(sale);
  const audienceDate = parseDate(sale.sale_date);
  const daysUntilAudience = daysUntil(audienceDate, now, timeZone);
  const visitDates = normalizeVisitDates(sale);
  const checklist = buildChecklist({
    documents,
    guarantee: saleGuarantee(sale),
    occupancyAnalysis,
    renovationAnalysis,
    legalAttentionAnalysis,
    bidCeilingAvailable,
    marketRefusal,
    timeZone,
    audienceDate,
    daysUntilAudience,
    visitDates,
    now,
  });
  const progress = checklistProgress(checklist, {
    dated: audienceDate != null,
    daysUntilAudience,
  });
  const urgency = resolveUrgency({ audienceDate, daysUntilAudience });

  return {
    available: true,
    status: progress.status,
    label: progress.label,
    urgency,
    urgencyLabel: urgencyLabel(urgency, daysUntilAudience),
    daysUntilAudience,
    audienceDate: sale.sale_date,
    visitDates,
    progressPct: progress.progressPct,
    doneCount: progress.doneCount,
    totalCount: progress.totalCount,
    highPriorityOpenCount: progress.highPriorityOpenCount,
    checklist,
    summary: progress.summary,
    decisionImpact: progress.decisionImpact,
    nextActions: progress.nextActions,
    limitations: [
      "Cette préparation est déduite des données du dossier ; elle ne confirme pas que l'utilisateur a réellement accompli chaque action.",
      "Les modalités d'audience, de garantie et de paiement doivent être confirmées dans les pièces officielles ou auprès de votre avocat.",
    ],
  };
}

type ProgressItem = Pick<AudienceReadinessItem, "status" | "priority" | "action">;

/** Ce que la préparation déduit de sa liste de points : avancement, résumé et prochaines actions. */
export function checklistProgress(
  checklist: ProgressItem[],
  { dated, daysUntilAudience }: { dated: boolean; daysUntilAudience: number | null },
) {
  const totalCount = checklist.length;
  const doneCount = checklist.filter((item) => item.status === "done").length;
  const highPriorityOpenCount = checklist.filter(
    (item) => item.priority === "high" && item.status !== "done",
  ).length;
  const progressPct = totalCount ? Math.round((doneCount / totalCount) * 100) : 0;
  const status = resolveStatus({ dated, daysUntilAudience, progressPct, highPriorityOpenCount });
  return {
    status,
    label: statusLabel(status),
    progressPct,
    doneCount,
    totalCount,
    highPriorityOpenCount,
    summary: summary({ status, progressPct, doneCount, totalCount, highPriorityOpenCount }),
    decisionImpact: decisionImpact(status),
    nextActions: nextActions(checklist, status),
  };
}

function buildChecklist({
  documents,
  guarantee,
  occupancyAnalysis,
  renovationAnalysis,
  legalAttentionAnalysis,
  bidCeilingAvailable,
  marketRefusal,
  timeZone,
  audienceDate,
  daysUntilAudience,
  visitDates,
  now,
}: {
  documents: SaleDocumentRich[];
  guarantee: SaleGuarantee | null;
  occupancyAnalysis: OccupancyAnalysis;
  renovationAnalysis: RenovationAnalysis;
  legalAttentionAnalysis: LegalAttentionAnalysis;
  /** `null` : pas de plafond pour ce type de vente, le point n'est pas écrit. */
  bidCeilingAvailable: boolean | null;
  /** Pourquoi la vente n'est pas estimée, quand elle ne le sera pas. */
  marketRefusal?: string | null;
  timeZone: string | undefined;
  audienceDate: Date | null;
  daysUntilAudience: number | null;
  visitDates: string[];
  now: Date;
}): AudienceReadinessItem[] {
  const hasConditions = hasDocument(documents, /cahier|conditions/i);
  const hasDescriptiveReport = hasDocument(documents, /pv|descriptif|commissaire|huissier/i);
  const occupancyStatusKnown =
    occupancyAnalysis.status === "free" ||
    occupancyAnalysis.status === "occupied" ||
    occupancyAnalysis.status === "rented";
  const hasDiagnostics = hasDocument(documents, /diagnostic|dpe|amiante|plomb|termite/i);
  const currentVisits = visitDates.filter(
    (value) => publishedDay(value, timeZone) && !visitHasPassed(value, now, timeZone),
  );
  const pastVisits = visitDates.filter((value) => visitHasPassed(value, now, timeZone));
  // Un montant calculé n'est pas un montant repéré ; quand la règle légale écarte un montant publié
  // autre que son minimum, l'écart reste à vérifier.
  const read = guarantee?.origin === "calculated" ? null : guarantee;
  const publishedEur = guaranteeGapEur(guarantee);

  return [
    {
      key: "audience_date",
      label: "Date d'audience",
      status: !audienceDate
        ? "to_do"
        : daysUntilAudience != null && daysUntilAudience < 0
          ? "watch"
          : "done",
      priority: "high",
      source: "Annonce",
      detail: audienceDate
        ? daysUntilAudience != null && daysUntilAudience < 0
          ? "Date d'audience passée ou à requalifier."
          : "Date d'audience renseignée."
        : "Date d'audience absente ou illisible.",
      action: audienceDate
        ? "Confirmer date, heure et lieu d'audience."
        : "Renseigner la date d'audience avant de suivre le dossier.",
    },
    {
      key: "visits",
      label: "Visite ou accès au bien",
      status: currentVisits.length ? "done" : visitDates.length ? "watch" : "to_do",
      priority: "medium",
      source: "Annonce et sources",
      detail: currentVisits.length
        ? `${currentVisits.length} ${currentVisits.length > 1 ? "créneaux datés" : "créneau daté"} encore à venir ou aujourd’hui. La présence à la visite n’est pas confirmée.`
        : pastVisits.length
          ? "Les créneaux datés repérés sont passés. Aucun nouveau rendez-vous confirmé."
          : "Aucun créneau de visite daté exploitable.",
      action: currentVisits.length
        ? "Vérifier présence, horaires et modalités d'inscription à la visite."
        : "Demander à l’organisateur si un nouvel accès au bien est possible.",
    },
    {
      key: "consignation",
      label: "Garantie",
      status: publishedEur != null ? "watch" : read ? "done" : "to_do",
      priority: "high",
      source: "Analyse frais",
      detail:
        publishedEur != null
          ? `Montant de l’annonce (${formatMoney(publishedEur)}) inférieur à la règle : à vérifier dans le cahier.`
          : read
            ? `Montant repéré : ${formatMoney(read.amountEur)}.`
            : "Montant, bénéficiaire ou forme de la garantie non confirmés.",
      action: read
        ? "Contrôler forme de paiement, bénéficiaire et délai de remise."
        : "Identifier la garantie exigée avant audience.",
    },
    {
      key: "conditions",
      label: "Cahier des conditions",
      status: hasConditions ? "done" : "to_do",
      priority: "high",
      source: "Pièces du dossier",
      detail: hasConditions ? "Pièce repérée." : "Pièce centrale non repérée.",
      action: hasConditions
        ? "Relire clauses particulières, frais, paiement et surenchère."
        : "Récupérer le cahier des conditions avant de figer le plafond.",
    },
    {
      key: "descriptive_report",
      label: "PV descriptif",
      status: hasDescriptiveReport ? "done" : "to_do",
      priority: "medium",
      source: "Pièces du dossier",
      detail: hasDescriptiveReport
        ? "PV ou constat repéré."
        : "PV descriptif ou constat non repéré.",
      action: hasDescriptiveReport
        ? "Relire état, occupation, accès et équipements visibles."
        : "Récupérer le PV descriptif pour qualifier état et occupation.",
    },
    {
      key: "diagnostics",
      label: "Diagnostics techniques",
      status: hasDiagnostics ? "done" : "to_do",
      priority: "medium",
      source: "Pièces du dossier",
      detail: hasDiagnostics ? "Diagnostics repérés." : "Diagnostics non qualifiés.",
      action: hasDiagnostics
        ? "Reporter les points techniques dans le budget travaux."
        : "Rechercher DPE, amiante, plomb, termites et diagnostics utiles.",
    },
    {
      key: "occupation",
      label: "Occupation",
      // Un statut repéré n'est « fait » que confirmé par le PV descriptif : sans pièce, la ligne
      // reste à vérifier (relecture juridique du 13/11/2026).
      status: !occupancyStatusKnown
        ? occupancyAnalysis.status === "conflicting"
          ? "watch"
          : "to_do"
        : hasDescriptiveReport
          ? "done"
          : "watch",
      priority: "high",
      source: "Analyse occupation",
      detail:
        occupancyStatusKnown && !hasDescriptiveReport
          ? `${occupancyAnalysis.summary} Aucun PV descriptif repéré pour confirmer ce statut.`
          : occupancyAnalysis.summary,
      action: occupancyAnalysis.nextActions[0] ?? "Qualifier l'occupation exacte avant audience.",
    },
    {
      key: "works_budget",
      label: "Travaux et état",
      status:
        renovationAnalysis.status === "unknown"
          ? "to_do"
          : renovationAnalysis.status === "heavy_works"
            ? "watch"
            : "done",
      priority: renovationAnalysis.priority === "high" ? "high" : "medium",
      source: "Analyse travaux",
      detail: renovationAnalysis.summary,
      action:
        renovationAnalysis.nextActions[0] ??
        "Transformer les travaux en enveloppe basse, médiane et haute.",
    },
    ...(bidCeilingAvailable == null
      ? []
      : [
          {
            key: "bid_ceiling",
            label: "Enchère plafond",
            status: bidCeilingAvailable ? "done" : "to_do",
            priority: "high",
            source: "Calcul de plafond",
            detail: bidCeilingAvailable
              ? "Plafond calculable dans le rapport."
              : marketRefusal
                ? `Plafond non calculé : ${marketRefusal}.`
                : "Plafond indisponible avec les données actuelles.",
            action: bidCeilingAvailable
              ? "Tester le plafond avec plusieurs hypothèses de travaux et frais."
              : marketRefusal
                ? "Saisir votre prix au m² pour chiffrer un plafond."
                : "Compléter marché, surface, frais et travaux pour calculer le plafond.",
          } satisfies AudienceReadinessItem,
        ]),
    {
      key: "legal_review",
      label: "Points juridiques",
      status: legalAttentionAnalysis.priority === "low" ? "done" : "watch",
      priority: legalAttentionAnalysis.priority === "high" ? "high" : "medium",
      source: "Points à vérifier dans les pièces",
      detail: legalAttentionAnalysis.summary,
      action:
        legalAttentionAnalysis.nextActions[0] ??
        "Relire les pièces officielles et faire confirmer les points sensibles.",
    },
  ];
}

function resolveStatus({
  dated,
  daysUntilAudience,
  progressPct,
  highPriorityOpenCount,
}: {
  dated: boolean;
  daysUntilAudience: number | null;
  progressPct: number;
  highPriorityOpenCount: number;
}): AudienceReadinessStatus {
  if (!dated) return "missing_date";
  if (daysUntilAudience != null && daysUntilAudience < 0) return "past";
  if (daysUntilAudience != null && daysUntilAudience <= 7 && highPriorityOpenCount > 0) {
    return "urgent";
  }
  if (daysUntilAudience != null && daysUntilAudience <= 2) return "urgent";
  if (highPriorityOpenCount === 0 && progressPct >= 70) return "ready";
  return "needs_work";
}

function resolveUrgency({
  audienceDate,
  daysUntilAudience,
}: {
  audienceDate: Date | null;
  daysUntilAudience: number | null;
}): AudienceReadinessAnalysis["urgency"] {
  if (!audienceDate || daysUntilAudience == null) return "unknown";
  if (daysUntilAudience < 0) return "past";
  if (daysUntilAudience === 0) return "today";
  if (daysUntilAudience <= 7) return "week";
  if (daysUntilAudience <= 30) return "month";
  return "later";
}

function statusLabel(status: AudienceReadinessStatus): string {
  const labels: Record<AudienceReadinessStatus, string> = {
    ready: "Préparation avancée",
    needs_work: "Préparation à compléter",
    urgent: "Préparation urgente",
    missing_date: "Audience à dater",
    past: "Audience passée ou à requalifier",
  };
  return labels[status];
}

function urgencyLabel(urgency: AudienceReadinessAnalysis["urgency"], days: number | null): string {
  if (urgency === "past") return "Audience passée";
  if (urgency === "today") return "Audience aujourd'hui";
  if (days == null) return "Date d'audience à confirmer";
  return `${counted(days, "jour")} avant audience`;
}

function summary({
  status,
  progressPct,
  doneCount,
  totalCount,
  highPriorityOpenCount,
}: {
  status: AudienceReadinessStatus;
  progressPct: number;
  doneCount: number;
  totalCount: number;
  highPriorityOpenCount: number;
}): string {
  const open = highPriorityOpenCount
    ? ` · ${counted(highPriorityOpenCount, "point prioritaire ouvert")}`
    : "";
  return `${statusLabel(status)} · ${doneCount}/${counted(totalCount, "élément renseigné")} (${progressPct} %)${open}.`;
}

function decisionImpact(status: AudienceReadinessStatus): string {
  if (status === "ready") {
    return "Le dossier semble suffisamment cadré pour arbitrer la stratégie d'enchère, sous réserve de confirmation des pièces.";
  }
  if (status === "urgent") {
    return "Ne pas déposer de garantie sans traiter les points prioritaires restants.";
  }
  if (status === "missing_date") {
    return "Le suivi d'audience et les rappels ne sont pas fiables sans date stabilisée.";
  }
  if (status === "past") {
    return "Vérifier si la vente est reportée, adjugée ou à sortir du suivi actif.";
  }
  return "Les points ouverts peuvent modifier le plafond, le calendrier ou la capacité à enchérir.";
}

function nextActions(checklist: ProgressItem[], status: AudienceReadinessStatus): string[] {
  const urgent = checklist
    .filter((item) => item.status !== "done" && item.priority === "high")
    .map((item) => item.action);
  const medium = checklist
    .filter((item) => item.status !== "done" && item.priority === "medium")
    .map((item) => item.action);
  const actions = [...urgent, ...medium];
  if (!actions.length && status === "ready") {
    actions.push("Planifier un dernier contrôle des pièces et de la garantie avant l'audience.");
  }
  return dedupeStrings(actions).slice(0, 5);
}

function normalizeVisitDates(sale: AuctionSale): string[] {
  const sourceVisit = sourceVisitExcerpt(sale);
  const values = [
    ...primitiveTexts(sale.visit_dates),
    ...(sourceVisit ? [sourceVisit] : []),
    ...sourceBlockTexts(sale.source_blocks, /visite|visit/i),
    ...Object.values(sale.source_blocks_by_source ?? {}).flatMap((blocks) =>
      sourceBlockTexts(blocks, /visite|visit/i),
    ),
  ];
  return dedupeStrings(values).slice(0, 6);
}

function sourceBlockTexts(blocks: Record<string, unknown> | null, keyPattern: RegExp): string[] {
  if (!blocks) return [];
  return Object.entries(blocks)
    .filter(([key]) => keyPattern.test(key))
    .flatMap(([, value]) => primitiveTexts(value));
}

function primitiveTexts(value: unknown): string[] {
  if (typeof value === "string" || typeof value === "number") {
    const text = String(value).replace(/\s+/g, " ").trim();
    return text ? [text] : [];
  }
  if (Array.isArray(value)) return value.flatMap(primitiveTexts);
  return [];
}

function hasDocument(documents: SaleDocumentRich[], pattern: RegExp): boolean {
  return documents.some(
    (document) =>
      Boolean(safeDocumentUrl(document.url)) &&
      pattern.test(
        `${document.type ?? ""} ${document.document_type ?? ""} ${document.label ?? ""}`,
      ),
  );
}

function parseDate(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function daysUntil(date: Date | null, now: Date, timeZone: string | undefined): number | null {
  if (!date || !Number.isFinite(now.getTime())) return null;
  return calendarDaysBetween(localToday(now, timeZone), localDateKey(date, timeZone));
}

function formatMoney(value: number): string {
  return `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(value)} €`;
}
