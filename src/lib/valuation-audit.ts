import type { MarketEstimate } from "@/lib/market.server";
import type { AuctionSale } from "@/lib/types";
import { dedupeStrings } from "@/lib/dedupe-strings";
import { counted } from "@/lib/format/counted";
import { describeMarketGap, isSignificantMarketGap } from "@/lib/market-gap";
import { marketGapWithheldReason } from "@/lib/market-gap-band";
import {
  aggregateScopeLabel,
  isAggregateFallbackEstimate,
  unreliableEstimateReason,
} from "@/lib/market-estimate-display";
import {
  DEVIATION_CHECKPOINT_KEY,
  DEVIATION_CHECKPOINT_LABEL,
} from "@/lib/valuation-checkpoint-label";

type ValuationAuditStatus = "robust" | "usable" | "fragile" | "missing";
type ValuationCheckpointStatus = "ok" | "watch" | "risk" | "missing";

type ValuationCheckpoint = {
  key: string;
  label: string;
  status: ValuationCheckpointStatus;
  detail: string;
  action: string;
  /** Écart volontairement non indiqué : l'écran ne dit pas `status`, qui compte toujours dans le score. */
  withheld?: true;
};

export type ValuationAudit = {
  available: boolean;
  status: ValuationAuditStatus;
  score: number;
  confidenceLabel: string;
  checkpoints: ValuationCheckpoint[];
  riskFlags: string[];
  summary: string;
  decisionImpact: string;
  nextActions: string[];
  limitations: string[];
};

export function buildValuationAudit({
  sale,
  surfaceM2,
  marketEstimate,
  marketRefusal = null,
}: {
  sale: AuctionSale;
  surfaceM2: number | null;
  marketEstimate: MarketEstimate | null;
  /** Pourquoi la vente n'est pas estimée, quand elle ne le sera pas. */
  marketRefusal?: string | null;
}): ValuationAudit {
  if (!marketEstimate) return missingAudit(marketRefusal);

  // Bien occupé ou d'occupation inconnue : l'écart ne se dit pas, comme sur la fiche ; le score, lui,
  // reste celui du contrôle.
  const withheldGap = describeMarketGap({
    discountPct: null,
    gapWithheld: marketGapWithheldReason(sale.occupancy_status),
  });
  const deviation = discountCheckpoint({ sale, surfaceM2, marketEstimate });
  const checkpoints = [
    sampleCheckpoint(marketEstimate),
    qualityCheckpoint(marketEstimate),
    modeCheckpoint(marketEstimate),
    surfaceCheckpoint({ marketEstimate, surfaceM2 }),
    radiusCheckpoint(marketEstimate),
    outlierCheckpoint(marketEstimate),
    withheldGap ? withheldDeviationCheckpoint(deviation, withheldGap) : deviation,
    warningsCheckpoint(marketEstimate),
  ];
  const score = scoreFromCheckpoints(checkpoints);
  const scoredStatus = statusFromScore(score);
  const status =
    scoredStatus === "robust" && marketEstimate.sampleSize < 8 ? "usable" : scoredStatus;
  const riskFlags = checkpoints
    .filter((checkpoint) => checkpoint.status === "risk" || checkpoint.status === "missing")
    .map((checkpoint) => checkpoint.label);

  return {
    available: true,
    status,
    score,
    confidenceLabel: confidenceLabel(status),
    checkpoints,
    riskFlags,
    summary: summary({ status, score, checkpoints }),
    decisionImpact: decisionImpact(status),
    nextActions: nextActions(checkpoints),
    limitations: [
      "L'audit qualifie la robustesse opérationnelle de l'estimation ; il ne garantit pas un prix d'adjudication ou de revente.",
      "La valeur doit rester ajustée par l'état du bien, l'occupation, les travaux, les servitudes et la concurrence à l'audience.",
    ],
  };
}

function missingAudit(refusal: string | null): ValuationAudit {
  const detail = refusal
    ? `Estimation automatique non calculée : ${refusal}.`
    : "Aucune estimation DVF exploitable.";
  return {
    available: false,
    status: "missing",
    score: 0,
    confidenceLabel: refusal ? "Estimation non calculée" : "Estimation à construire",
    checkpoints: [
      {
        key: "market_reference",
        label: "Référence marché",
        status: "missing",
        detail,
        action: refusal
          ? "Vérifier dans les pièces de la vente quels droits sont vendus."
          : "Calculer ou renseigner une fourchette de marché avant de fixer l’enchère plafond.",
      },
    ],
    riskFlags: ["Référence marché"],
    summary: refusal
      ? `Audit non réalisé : ${refusal}.`
      : "Audit impossible : aucune référence marché exploitable.",
    decisionImpact: refusal
      ? "La médiane du secteur vaut pour une pleine propriété : elle ne sert pas de base au plafond."
      : "Ne pas utiliser la médiane comme base de plafond tant que l'estimation manque.",
    nextActions: refusal
      ? []
      : ["Calculer une estimation DVF ou renseigner une hypothèse de marché documentée."],
    limitations: ["Sans référence marché, tout écart avec le marché reste indicatif."],
  };
}

function sampleCheckpoint(estimate: MarketEstimate): ValuationCheckpoint {
  if (estimate.sampleSize >= 8) {
    return {
      key: "sample_size",
      label: "Taille d'échantillon",
      status: "ok",
      detail: `${counted(estimate.sampleSize, "vente retenue")}.`,
      action: "Utiliser la médiane comme repère, après relecture des comparables.",
    };
  }
  if (estimate.sampleSize >= 3) {
    return {
      key: "sample_size",
      label: "Taille d'échantillon",
      status: "watch",
      detail: `${counted(estimate.sampleSize, "vente retenue")}, échantillon court.`,
      action: "Élargir le périmètre ou compléter par une hypothèse manuelle.",
    };
  }
  return {
    key: "sample_size",
    label: "Taille d'échantillon",
    status: "risk",
    detail: `${counted(estimate.sampleSize, "vente retenue")}, référence fragile.`,
    action: "Ne pas figer le plafond sans comparables complémentaires.",
  };
}

function qualityCheckpoint(estimate: MarketEstimate): ValuationCheckpoint {
  if (estimate.qualityScore >= 75) {
    return {
      key: "quality_score",
      label: "Score qualité DVF",
      status: "ok",
      detail: `${estimate.qualityScore}/100 · ${estimate.qualityLabel}.`,
      action: "Conserver la fourchette DVF comme référence principale.",
    };
  }
  if (estimate.qualityScore >= 55) {
    return {
      key: "quality_score",
      label: "Score qualité DVF",
      status: "watch",
      detail: `${estimate.qualityScore}/100 · ${estimate.qualityLabel}.`,
      action: "Appliquer une marge de sécurité sur la médiane.",
    };
  }
  return {
    key: "quality_score",
    label: "Score qualité DVF",
    status: "risk",
    detail: `${estimate.qualityScore}/100 · ${estimate.qualityLabel}.`,
    action: "Traiter la fourchette comme indicative et demander un recoupement.",
  };
}

function modeCheckpoint(estimate: MarketEstimate): ValuationCheckpoint {
  if (
    estimate.comparableMode === "surface_matched" ||
    estimate.comparableMode === "surface_land_matched" ||
    estimate.comparableMode === "land_matched"
  ) {
    return {
      key: "comparable_mode",
      label: "Mode de comparaison",
      status: "ok",
      detail: "Comparables filtrés sur une surface proche.",
      action: "Relire les transactions retenues avant validation finale.",
    };
  }
  if (
    estimate.comparableMode === "nearby_type_only" ||
    estimate.comparableMode === "same_type_expanded"
  ) {
    return {
      key: "comparable_mode",
      label: "Mode de comparaison",
      status: "watch",
      detail: "Type proche, fenêtre surface élargie.",
      action: "Vérifier l'écart de surface et ajuster le prix/m² si nécessaire.",
    };
  }
  return {
    key: "comparable_mode",
    label: "Mode de comparaison",
    status: "risk",
    detail: "Historique exact d'adresse utilisé faute de comparables proches.",
    action: "Chercher des références additionnelles sur un périmètre comparable.",
  };
}

function surfaceCheckpoint({
  marketEstimate,
  surfaceM2,
}: {
  marketEstimate: MarketEstimate;
  surfaceM2: number | null;
}): ValuationCheckpoint {
  if (!surfaceM2 || !marketEstimate.surfaceMinM2 || !marketEstimate.surfaceMaxM2) {
    return {
      key: "surface_window",
      label: "Fenêtre de surface",
      status: "missing",
      detail: "Surface du bien ou fenêtre DVF incomplète.",
      action: "Confirmer la surface Carrez/habitable avant d'utiliser le prix/m².",
    };
  }
  if (surfaceM2 >= marketEstimate.surfaceMinM2 && surfaceM2 <= marketEstimate.surfaceMaxM2) {
    return {
      key: "surface_window",
      label: "Fenêtre de surface",
      status: "ok",
      detail: `${Math.round(surfaceM2)} m² dans la fenêtre ${marketEstimate.surfaceMinM2}-${marketEstimate.surfaceMaxM2} m².`,
      action: "Conserver la fenêtre de comparables retenue.",
    };
  }
  return {
    key: "surface_window",
    label: "Fenêtre de surface",
    status: "watch",
    detail: `${Math.round(surfaceM2)} m² hors fenêtre ${marketEstimate.surfaceMinM2}-${marketEstimate.surfaceMaxM2} m².`,
    action: "Recalculer une référence adaptée à la surface réelle.",
  };
}

function radiusCheckpoint(estimate: MarketEstimate): ValuationCheckpoint {
  // Un repli agrégé n'a pas de rayon : sa médiane est celle d'une commune ou d'une intercommunalité.
  // Le rayon stocké est le dernier cherché sans assez de ventes comparables.
  if (isAggregateFallbackEstimate(estimate)) {
    return {
      key: "radius",
      label: "Échelle de marché",
      status: "risk",
      detail: `Médiane des ventes ${aggregateScopeLabel(estimate) ?? "agrégées"}, sans ventes comparables autour du bien.`,
      action: "Chercher des ventes comparables autour du bien avant de retenir cette médiane.",
    };
  }
  if (estimate.radiusM <= 500) {
    return {
      key: "radius",
      label: "Rayon de marché",
      status: "ok",
      detail: `Rayon ${estimate.radiusM} m.`,
      action: "Le périmètre reste local ; relire les adresses retenues.",
    };
  }
  if (estimate.radiusM <= 1500) {
    return {
      key: "radius",
      label: "Rayon de marché",
      status: "watch",
      detail: `Rayon ${estimate.radiusM} m, périmètre élargi.`,
      action: "Vérifier l'homogénéité des quartiers comparés.",
    };
  }
  return {
    key: "radius",
    label: "Rayon de marché",
    status: "risk",
    detail: `Rayon ${estimate.radiusM} m, référence très élargie.`,
    action: "Éviter de retenir la médiane sans recoupement local.",
  };
}

function outlierCheckpoint(estimate: MarketEstimate): ValuationCheckpoint {
  const total = estimate.outliersRemoved + estimate.sampleSize;
  const ratio = total > 0 ? (estimate.outliersRemoved / total) * 100 : 0;
  if (ratio <= 20) {
    return {
      key: "outliers",
      label: "Valeurs écartées",
      status: "ok",
      detail: `${counted(estimate.outliersRemoved, "valeur écartée")}.`,
      action: "Contrôler les extrêmes seulement si la stratégie dépend du haut de fourchette.",
    };
  }
  if (ratio <= 40) {
    return {
      key: "outliers",
      label: "Valeurs écartées",
      status: "watch",
      detail: `${Math.round(ratio)} % de valeurs écartées.`,
      action: "Relire les extrêmes pour comprendre la dispersion du marché.",
    };
  }
  return {
    key: "outliers",
    label: "Valeurs écartées",
    status: "risk",
    detail: `${Math.round(ratio)} % de valeurs écartées, marché dispersé.`,
    action: "Augmenter la marge de sécurité ou segmenter le périmètre.",
  };
}

function discountCheckpoint({
  sale,
  surfaceM2,
  marketEstimate,
}: {
  sale: AuctionSale;
  surfaceM2: number | null;
  marketEstimate: MarketEstimate;
}): ValuationCheckpoint {
  // Même règle que la fiche et le rapport : aucun écart tiré d'une estimation non fiable.
  const unreliable = unreliableEstimateReason(marketEstimate);
  if (unreliable) return unreliableDeviationCheckpoint(unreliable);
  const deviationPct = computedDeviationPct({ sale, surfaceM2, marketEstimate });
  if (deviationPct == null) {
    return {
      key: DEVIATION_CHECKPOINT_KEY,
      label: DEVIATION_CHECKPOINT_LABEL,
      status: "missing",
      detail: "Mise à prix, surface ou médiane incomplète.",
      action: "Compléter ces données avant de comparer la mise à prix à la médiane DVF.",
    };
  }
  // Le garde-fou de la fiche (`isSignificantMarketGap`, écart compté en part de la valeur estimée) :
  // au-delà, l'écart vient plus probablement d'une estimation fausse que du marché.
  if (!isSignificantMarketGap(Math.round(-deviationPct))) {
    return {
      key: DEVIATION_CHECKPOINT_KEY,
      label: DEVIATION_CHECKPOINT_LABEL,
      status: "risk",
      detail: describeMarketGap({ discountPct: null, discountNotSignificant: true }) ?? "",
      action:
        "Vérifier la surface, le lot vendu et le type de bien avant de comparer la mise à prix au marché.",
    };
  }
  if (deviationPct <= -25) {
    return {
      key: DEVIATION_CHECKPOINT_KEY,
      label: DEVIATION_CHECKPOINT_LABEL,
      status: "ok",
      detail: `${Math.round(Math.abs(deviationPct))} % sous la médiane DVF.`,
      action: "Tester le plafond avec frais, travaux et concurrence d'audience.",
    };
  }
  if (deviationPct <= 10) {
    return {
      key: DEVIATION_CHECKPOINT_KEY,
      label: DEVIATION_CHECKPOINT_LABEL,
      status: "watch",
      detail:
        deviationPct < 0
          ? `${Math.round(Math.abs(deviationPct))} % sous la médiane DVF.`
          : `${Math.round(deviationPct)} % au-dessus de la médiane DVF.`,
      action: "Ne valider l'opportunité qu'après chiffrage complet des coûts.",
    };
  }
  return {
    key: DEVIATION_CHECKPOINT_KEY,
    label: DEVIATION_CHECKPOINT_LABEL,
    status: "risk",
    detail: `${Math.round(deviationPct)} % au-dessus de la médiane DVF.`,
    action: "Revoir le scénario : la mise à prix dépasse déjà la médiane DVF.",
  };
}

/**
 * Le contrôle de l'écart avec la mise à prix quand l'estimation n'est pas fiable
 * (`unreliableEstimateReason`) : aucun pourcentage. Repris au rendu d'un rapport enregistré avant
 * cette règle (`analysisForMarketSnapshot`).
 */
export function unreliableDeviationCheckpoint(reason: string): ValuationCheckpoint {
  return {
    key: DEVIATION_CHECKPOINT_KEY,
    label: DEVIATION_CHECKPOINT_LABEL,
    status: "missing",
    detail: `Écart non calculé : ${reason}.`,
    action: "Comparer la mise à prix à des ventes comparables avant de fixer l’enchère plafond.",
  };
}

/**
 * Le contrôle de l'écart quand il est volontairement non indiqué (`reason`, la phrase de
 * `describeMarketGap`) : le motif, sans pourcentage ni action qui dirait le sens de l'écart. Un écart
 * qui n'a pas pu être calculé garde sa raison. Repris à la lecture d'un rapport enregistré.
 */
export function withheldDeviationCheckpoint<T extends { status?: unknown }>(
  checkpoint: T,
  reason: string,
): T & Pick<ValuationCheckpoint, "withheld"> {
  if (checkpoint.status === "missing") return checkpoint;
  return {
    ...checkpoint,
    withheld: true,
    detail: reason,
    action: "Tester le plafond avec frais, travaux, occupation et concurrence d'audience.",
  };
}

function warningsCheckpoint(estimate: MarketEstimate): ValuationCheckpoint {
  if (!estimate.qualityWarnings.length) {
    return {
      key: "warnings",
      label: "Avertissements qualité",
      status: "ok",
      detail: "Aucun avertissement qualité signalé par le moteur.",
      action: "Conserver les limites générales DVF dans le rapport.",
    };
  }
  return {
    key: "warnings",
    label: "Avertissements qualité",
    status: estimate.qualityWarnings.length > 2 ? "risk" : "watch",
    detail: estimate.qualityWarnings.slice(0, 3).join(" · "),
    action: "Relire les avertissements avant d'utiliser la médiane comme valeur cible.",
  };
}

function computedDeviationPct({
  sale,
  surfaceM2,
  marketEstimate,
}: {
  sale: AuctionSale;
  surfaceM2: number | null;
  marketEstimate: MarketEstimate;
}): number | null {
  if (
    typeof marketEstimate.deviationPct === "number" &&
    Number.isFinite(marketEstimate.deviationPct)
  ) {
    return marketEstimate.deviationPct;
  }
  if (!sale.starting_price_eur || !surfaceM2 || !marketEstimate.medianPricePerM2) return null;
  const startPerM2 = sale.starting_price_eur / surfaceM2;
  return ((startPerM2 - marketEstimate.medianPricePerM2) / marketEstimate.medianPricePerM2) * 100;
}

function scoreFromCheckpoints(checkpoints: ValuationCheckpoint[]): number {
  const penalties: Record<ValuationCheckpointStatus, number> = {
    ok: 0,
    watch: 8,
    risk: 18,
    missing: 15,
  };
  const score =
    100 - checkpoints.reduce((sum, checkpoint) => sum + penalties[checkpoint.status], 0);
  return Math.max(0, Math.min(100, score));
}

function statusFromScore(score: number): ValuationAuditStatus {
  if (score >= 82) return "robust";
  if (score >= 62) return "usable";
  return "fragile";
}

function confidenceLabel(status: ValuationAuditStatus): string {
  if (status === "robust") return "Estimation robuste pour cadrer le plafond";
  if (status === "usable") return "Estimation exploitable avec marge de prudence";
  if (status === "fragile") return "Estimation fragile à recouper";
  return "Estimation à construire";
}

function summary({
  status,
  score,
  checkpoints,
}: {
  status: ValuationAuditStatus;
  score: number;
  checkpoints: ValuationCheckpoint[];
}): string {
  const flagged = checkpoints.filter(
    (checkpoint) =>
      checkpoint.status === "watch" ||
      checkpoint.status === "risk" ||
      checkpoint.status === "missing",
  ).length;
  return `${confidenceLabel(status)} · score ${score}/100 · ${counted(flagged, "point")} à surveiller.`;
}

function decisionImpact(status: ValuationAuditStatus): string {
  if (status === "robust") {
    return "La médiane DVF peut cadrer le scénario, en gardant une marge pour frais, travaux et audience.";
  }
  if (status === "usable") {
    return "Utiliser la médiane comme repère, mais prévoir une marge de sécurité avant le plafond.";
  }
  if (status === "fragile") {
    return "Ne pas fonder le plafond uniquement sur cette fourchette : recouper avec d'autres références.";
  }
  return "Le plafond doit rester manuel tant que l'estimation manque.";
}

function nextActions(checkpoints: ValuationCheckpoint[]): string[] {
  const priority = checkpoints
    .filter((checkpoint) => checkpoint.status !== "ok")
    .map((checkpoint) => checkpoint.action);
  const fallback = checkpoints.map((checkpoint) => checkpoint.action);
  return dedupeStrings([
    ...(priority.length ? priority : fallback),
    "Documenter les limites DVF dans le rapport partagé.",
  ]).slice(0, 5);
}
