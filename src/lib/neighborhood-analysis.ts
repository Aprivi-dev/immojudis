import type { EnvironmentalContext } from "@/lib/environmental-context";
import type { MarketEstimate } from "@/lib/market.server";
import type { NearbyServicesAnalysis } from "@/lib/nearby-services";
import type { StreetFacadeAnalysis } from "@/lib/street-facade-analysis";
import type { AuctionSale } from "@/lib/types";
import { affirmed, asShown, excerpt, normalizeText, type FoundItem } from "@/lib/analysis-text";
import { cleanTextDeep as cleanText } from "@/lib/clean-text";
import { counted } from "@/lib/format/counted";
import {
  collectSaleTextCandidates,
  shownCandidate,
  type SaleTextCandidate,
} from "@/lib/sale-text-candidates";

type NeighborhoodStatus = "profiled" | "market_only" | "location_only" | "missing";
type NeighborhoodSignalKind = "market" | "services" | "street" | "environment" | "source";
type NeighborhoodSignalStatus = "positive" | "watch" | "to_enrich";

type NeighborhoodSignal = {
  kind: NeighborhoodSignalKind;
  label: string;
  status: NeighborhoodSignalStatus;
  source: string;
  detail: string;
};

export type NeighborhoodAnalysis = {
  available: boolean;
  status: NeighborhoodStatus;
  label: string;
  confidence: "high" | "medium" | "low";
  confidenceLabel: string;
  dimensions: string[];
  marketPositionLabel: string;
  serviceCoverageLabel: string;
  locationQualityLabel: string;
  signals: NeighborhoodSignal[];
  summary: string;
  decisionImpact: string;
  nextActions: string[];
  limitations: string[];
};

const NEIGHBORHOOD_KEY =
  /quartier|secteur|environnement|proximite|proximité|commerce|transport|calme|nuisance|bruit|rue|centre|parc|ecole|école|gare|tram|bus|stationnement/i;

/*
 * Un mot à double sens (« prisé » et « prise électrique », « isolé » et « mur isolé ») ne compte que dans son
 * contexte de lieu. En cas de doute, l'analyse ne dit rien.
 */
const PLACE =
  "(?:quartier|secteur|emplacement|environnement|situation|adresse|localisation|residence|rue|zone|coin|commune|village|station)s?";
const VERY = "(?:tres|particulierement|assez|plutot|fort|si|plus)";
const SOUGHT =
  "(?:recherche|prise)(?:e|s|es)?\\b(?! (?:en|electriques?|de (?:possession|terre|fuites?)|d (?:eau|effet|amiante))\\b)";

const POSITIVE_PATTERNS = [
  /\bcalme\b/,
  new RegExp(`\\b${PLACE}(?: ?:| est| residentiel(?:le)?| calme| et)* ${SOUGHT}`),
  new RegExp(`\\b${PLACE}(?: [\\w-]+){0,4}(?: ?:|,)? ${VERY} ${SOUGHT}`),
  /\bproche (?:des |du |de la |de l )?(?:commerces|transports|ecoles|ecole|centre|gare|tram|bus|parc|jardin)\b/,
  /\bproche (?:du |de la |de l )?tribunal\b/,
  /\ba proximite (?:des |du |de la |de l )?(?:commerces|transports|ecoles|ecole|centre|gare|tram|bus|parc|jardin|tribunal)\b/,
  /\ba deux pas\b/,
  /\bjardin public\b/,
  /\b(?<!\bkm du )centre[- ]ville\b(?! a \d+ ?km)/,
  /\bcommerces? a proximite\b/,
  /\btransports? a proximite\b/,
  /\bquartier residentiel\b/,
  /\bbonne desserte\b/,
].map(affirmed);

const NOTHING_FOUND = "(?! ?(?:sonores? )?:? ?(?:neant|non|aucune?|inexistante?s?)\\b)";

const WATCH_PATTERNS = [
  /\bbruyante?s?\b/,
  /\broute passante\b/,
  /\baxe passant\b/,
  /\bvoie ferree\b/,
  // « Vis-à-vis de la copropriété » veut dire « envers ».
  new RegExp(`\\bvis[- ]a[- ]vis\\b(?! (?:de|du|des|d)\\b)${NOTHING_FOUND}`),
  /\bisolee?s? (?:en (?:pleine |rase )?campagne|dans (?:la|une) (?:campagne|foret)|au milieu|du (?:village|bourg)|des (?:commerces|habitations))\b/,
  /\b(?:lieu|endroit|hameau|secteur|situation) isolee?s?\b/,
  /\b(?:loin|eloignee?s?) (?:de |du |des |d )(?:la |l |les |toute?s? |tous )?(?:commerces?|commodites?|services|transports?|ecoles?|centre|bourg|village|ville|gare|tram|bus)\b/,
  /\bstationnement difficile\b/,
  /\bquartier a verifier\b/,
].map(affirmed);

/** « Maison isolée » : à l'écart, sauf si la phrase parle d'isolation. */
const ISOLATED_BUILDING =
  /\b(?:maison|propriete|ferme|villa|pavillon|batisse|chalet|terrain|immeuble)(?: tres| assez)? isolee?s?\b/;
const INSULATION =
  /thermi|phoni|energ|\bdpe\b|vitrage|chauff|combles|toiture|\bmurs?\b|laine|isolation|isolee?s? (?:par|avec|en|sous|depuis)\b/;

const NOISE = affirmed(new RegExp(`\\b(?:bruit|nuisances?)\\b${NOTHING_FOUND}`));
/** Une pièce, une clause ou une protection nomme le bruit sans le constater. */
const NOISE_NOT_OBSERVED =
  /diagnosti|etat (?:des )?nuisances|exposition au bruit|zone de bruit|\bpeb\b|\berp\b|amiante|plomb|reglement|recours|affaire personnelle|eventuel|interdi|troubl|\bcontre\b|proteg|\bevit|\blimiter\b|\breduire\b/;

export function buildNeighborhoodAnalysis({
  sale,
  marketEstimate,
  nearbyServices,
  streetFacade,
  environmentalContext,
  marketRefusal = null,
}: {
  sale: AuctionSale;
  marketEstimate: MarketEstimate | null;
  /** Pourquoi la vente n'est pas estimée, quand elle ne le sera pas. */
  marketRefusal?: string | null;
  nearbyServices: NearbyServicesAnalysis;
  streetFacade: StreetFacadeAnalysis;
  environmentalContext?: EnvironmentalContext | null;
}): NeighborhoodAnalysis {
  const sourceSignals = collectSourceSignals(sale);
  const signals = [
    marketSignal(marketEstimate),
    servicesSignal(nearbyServices),
    streetSignal(streetFacade),
    environmentSignal(environmentalContext ?? null),
    ...sourceSignals,
  ].filter((signal): signal is NeighborhoodSignal => Boolean(signal));
  const dimensions = resolveDimensions({
    marketEstimate,
    nearbyServices,
    streetFacade,
    environmentalContext: environmentalContext ?? null,
    sourceSignals,
  });
  const status = resolveStatus({
    dimensions,
    marketEstimate,
    hasLocation: streetFacade.available || nearbyServices.available,
  });
  const confidence = resolveConfidence({
    dimensions,
    marketEstimate,
    nearbyServices,
    streetFacade,
  });

  return {
    available: status !== "missing",
    status,
    label: statusLabel(status),
    confidence,
    confidenceLabel: confidenceLabel({ status, confidence }),
    dimensions,
    marketPositionLabel: marketPositionLabel(marketEstimate, marketRefusal),
    serviceCoverageLabel: serviceCoverageLabel(nearbyServices),
    locationQualityLabel: locationQualityLabel(streetFacade),
    signals: signals.slice(0, 10),
    summary: summary({ status, dimensions, signals }),
    decisionImpact: decisionImpact(status),
    nextActions: nextActions({
      status,
      marketEstimate,
      marketRefusal,
      nearbyServices,
      streetFacade,
    }),
    limitations: limitations(status),
  };
}

function resolveDimensions({
  marketEstimate,
  nearbyServices,
  environmentalContext,
  sourceSignals,
}: {
  marketEstimate: MarketEstimate | null;
  nearbyServices: NearbyServicesAnalysis;
  streetFacade: StreetFacadeAnalysis;
  environmentalContext: EnvironmentalContext | null;
  sourceSignals: NeighborhoodSignal[];
}): string[] {
  const dimensions: string[] = [];
  if (marketEstimate) dimensions.push("Marché DVF");
  if (nearbyServices.mentionedCategories.length) dimensions.push("Services mentionnés");
  if (environmentalContext) dimensions.push("Environnement");
  if (sourceSignals.length) dimensions.push("Signaux source");
  return dimensions;
}

function resolveStatus({
  dimensions,
  marketEstimate,
  hasLocation,
}: {
  dimensions: string[];
  marketEstimate: MarketEstimate | null;
  hasLocation: boolean;
}): NeighborhoodStatus {
  if (dimensions.length >= 2) return "profiled";
  if (marketEstimate) return "market_only";
  if (dimensions.length === 1 || hasLocation) return "location_only";
  return "missing";
}

function resolveConfidence({
  dimensions,
  marketEstimate,
}: {
  dimensions: string[];
  marketEstimate: MarketEstimate | null;
  nearbyServices: NearbyServicesAnalysis;
  streetFacade: StreetFacadeAnalysis;
}): NeighborhoodAnalysis["confidence"] {
  if (dimensions.length >= 2 || marketEstimate) return "medium";
  return "low";
}

function marketSignal(marketEstimate: MarketEstimate | null): NeighborhoodSignal | null {
  if (!marketEstimate) return null;
  const parts = [
    counted(marketEstimate.sampleSize, "vente comparable"),
    marketEstimate.radiusM ? `rayon ${marketEstimate.radiusM} m` : null,
    marketEstimate.medianPricePerM2
      ? `${formatNumber(marketEstimate.medianPricePerM2)} €/m²`
      : null,
    `qualité ${marketEstimate.qualityLabel}`,
  ].filter(Boolean);
  return {
    kind: "market",
    label: "Marché local",
    status: marketEstimate.qualityLabel === "fragile" ? "to_enrich" : "positive",
    source: marketEstimate.source,
    detail: parts.join(" · "),
  };
}

function servicesSignal(nearbyServices: NearbyServicesAnalysis): NeighborhoodSignal | null {
  if (!nearbyServices.available) return null;
  return {
    kind: "services",
    label: "Services de proximité",
    status: nearbyServices.mentionedCategories.length ? "positive" : "to_enrich",
    source: nearbyServices.source,
    detail: nearbyServices.summary,
  };
}

function streetSignal(streetFacade: StreetFacadeAnalysis): NeighborhoodSignal | null {
  if (!streetFacade.available) return null;
  return {
    kind: "street",
    label: "Façade et rue",
    status: "to_enrich",
    source: "Localisation annonce",
    detail: streetFacade.summary,
  };
}

function environmentSignal(context: EnvironmentalContext | null): NeighborhoodSignal | null {
  if (!context) return null;
  const sunshine = context.sun.avgAnnualSunshineHours;
  const wind = context.weather.avgAnnualWindKmh;
  return {
    kind: "environment",
    label: "Contexte environnemental",
    status: "positive",
    source: context.source,
    detail: [
      context.resolvedAddress.label,
      sunshine != null ? `${formatNumber(sunshine)} h de soleil/an` : null,
      wind != null ? `vent moyen ${formatNumber(wind)} km/h` : null,
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

function collectSourceSignals(sale: AuctionSale): NeighborhoodSignal[] {
  const candidates = collectTextCandidates(sale);
  const signals: FoundItem<NeighborhoodSignal>[] = [];
  for (const candidate of candidates) {
    const status = sourceSignalStatus(candidate.text);
    if (!status) continue;
    const { excerpt: detail, source } = shownCandidate(candidate);
    signals.push({
      kind: "source",
      label: status === "watch" ? "Point quartier à vérifier" : "Atout quartier",
      status,
      source: candidate.source,
      detail: excerpt(candidate.text),
      shown: { detail, source },
    });
  }
  return dedupeSignals(signals).slice(0, 4).map(asShown);
}

function sourceSignalStatus(value: string): NeighborhoodSignalStatus | null {
  const sentences = normalizeText(value).split(/[.!?;]+(?:\s|$)/);
  if (sentences.some(isWatchSentence)) return "watch";
  if (sentences.some((text) => POSITIVE_PATTERNS.some((pattern) => pattern.test(text)))) {
    return "positive";
  }
  return null;
}

function isWatchSentence(text: string): boolean {
  return (
    WATCH_PATTERNS.some((pattern) => pattern.test(text)) ||
    (ISOLATED_BUILDING.test(text) && !INSULATION.test(text)) ||
    (NOISE.test(text) && !NOISE_NOT_OBSERVED.test(text))
  );
}

function statusLabel(status: NeighborhoodStatus): string {
  const labels: Record<NeighborhoodStatus, string> = {
    profiled: "Quartier analysé",
    market_only: "Quartier documenté par le marché",
    location_only: "Quartier à enrichir",
    missing: "Quartier non qualifié",
  };
  return labels[status];
}

function confidenceLabel({
  status,
  confidence,
}: {
  status: NeighborhoodStatus;
  confidence: NeighborhoodAnalysis["confidence"];
}): string {
  if (status === "missing") return "Données quartier insuffisantes";
  if (confidence === "high") return "Marché, localisation et services recoupés";
  if (confidence === "medium") return "Quartier partiellement documenté";
  return "Indice faible, à enrichir";
}

function marketPositionLabel(
  marketEstimate: MarketEstimate | null,
  marketRefusal: string | null,
): string {
  if (!marketEstimate && marketRefusal) return `Non calculée : ${marketRefusal}`;
  if (!marketEstimate) return "Marché local à calculer";
  return `${marketEstimate.qualityLabel} · ${counted(marketEstimate.sampleSize, "vente")} · ${marketEstimate.radiusM} m`;
}

function serviceCoverageLabel(nearbyServices: NearbyServicesAnalysis): string {
  if (!nearbyServices.available) return "Services à qualifier";
  if (nearbyServices.mentionedCategories.length) {
    return nearbyServices.mentionedCategories.join(", ");
  }
  return nearbyServices.locationQuality === "coordinates"
    ? "Coordonnées prêtes pour mesure POI"
    : "Distances aux services à enrichir";
}

function locationQualityLabel(streetFacade: StreetFacadeAnalysis): string {
  if (streetFacade.status === "coordinates_ready") return "Coordonnées exploitables";
  if (streetFacade.status === "address_only") return "Adresse exploitable";
  return "Localisation à géocoder";
}

function summary({
  status,
  dimensions,
  signals,
}: {
  status: NeighborhoodStatus;
  dimensions: string[];
  signals: NeighborhoodSignal[];
}): string {
  if (status === "missing")
    return "Quartier à qualifier : marché, localisation et services manquent.";
  if (status === "location_only" && !dimensions.length)
    return "Localisation disponible ; quartier et services à qualifier.";
  const watchCount = signals.filter((signal) => signal.status === "watch").length;
  const intro =
    status === "profiled"
      ? `Quartier documenté par ${dimensions.join(", ")}`
      : `Quartier partiellement documenté par ${dimensions.join(", ")}`;
  return watchCount ? `${intro} · ${counted(watchCount, "point")} à vérifier.` : `${intro}.`;
}

function decisionImpact(status: NeighborhoodStatus): string {
  if (status === "profiled") {
    return "Croiser marché, services, façade/rue et signaux source pour ajuster valeur, liquidité et stratégie de plafond.";
  }
  if (status === "market_only") {
    return "Le marché local existe, mais il faut compléter l'environnement visible et les services avant décision.";
  }
  if (status === "location_only") {
    return "La localisation donne un premier contexte, mais la liquidité du quartier reste à confirmer par les comparables.";
  }
  return "Ne pas valoriser ou pénaliser le quartier tant que les données locales ne sont pas disponibles.";
}

function nextActions({
  status,
  marketEstimate,
  marketRefusal,
  nearbyServices,
  streetFacade,
}: {
  status: NeighborhoodStatus;
  marketEstimate: MarketEstimate | null;
  marketRefusal: string | null;
  nearbyServices: NearbyServicesAnalysis;
  streetFacade: StreetFacadeAnalysis;
}): string[] {
  const actions: string[] = [];
  if (!marketRefusal && (!marketEstimate || marketEstimate.qualityLabel === "fragile")) {
    actions.push("Renforcer l'échantillon DVF ou élargir prudemment le rayon de comparables.");
  }
  if (!nearbyServices.mentionedCategories.length) {
    actions.push(
      "Mesurer les distances vers transports, écoles, commerces, santé et espaces verts.",
    );
  }
  if (streetFacade.status !== "coordinates_ready") {
    actions.push("Confirmer les coordonnées avant analyse façade/rue.");
  } else {
    actions.push(
      "Relire la vue 3D Mapbox du quartier pour repérer nuisances, accès et configuration de la rue.",
    );
  }
  if (status === "profiled") {
    actions.push(
      "Reporter les points favorables et défavorables dans le calcul d’enchère plafond.",
    );
  }
  return actions.slice(0, 4);
}

function limitations(status: NeighborhoodStatus): string[] {
  const items = [
    "L'analyse quartier agrège des signaux disponibles ; elle ne remplace pas une visite ni une étude locale complète.",
    "Les comparables DVF ont un délai de publication et ne captent pas toutes les qualités ou nuisances du secteur.",
  ];
  if (status !== "profiled") {
    items.unshift("Le quartier n'est pas encore recoupé par assez de dimensions indépendantes.");
  }
  return items;
}

function collectTextCandidates(sale: AuctionSale): SaleTextCandidate[] {
  return collectSaleTextCandidates(sale, {
    descriptions: "each",
    sourceFields: ({ path, value }) => NEIGHBORHOOD_KEY.test(path) || hasNeighborhoodSignal(value),
    risks: sale.risks,
    riskOptions: { withType: true },
  }).filter((candidate) => hasNeighborhoodSignal(candidate.text));
}

function hasNeighborhoodSignal(value: unknown): boolean {
  const text = cleanText(value);
  return Boolean(text && sourceSignalStatus(text));
}

function dedupeSignals(signals: FoundItem<NeighborhoodSignal>[]): FoundItem<NeighborhoodSignal>[] {
  const seen = new Set<string>();
  return signals.filter((signal) => {
    const key = `${signal.status}-${normalizeText(signal.detail)}-${signal.source}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(value);
}
