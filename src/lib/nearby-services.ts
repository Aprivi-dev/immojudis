import { affirmed, excerpt, normalizeText } from "@/lib/analysis-text";
import type { AuctionSale } from "@/lib/types";
import { cleanText, type TextCandidate } from "@/lib/clean-text";
import { counted } from "@/lib/format/counted";
import { collectSaleTextCandidates } from "@/lib/sale-text-candidates";
import { shownSourceName } from "@/lib/source-field-text";

type NearbyServiceCategoryKey =
  | "transport"
  | "education"
  | "commerce"
  | "health"
  | "green_space"
  | "administration";

type NearbyServiceCategory = {
  key: NearbyServiceCategoryKey;
  label: string;
  status: "mentioned" | "to_measure" | "missing";
  evidence: string[];
  sources: string[];
};

export type NearbyServicesAnalysis = {
  available: boolean;
  status: "source_signals" | "geocoded_to_measure" | "location_only" | "missing";
  confidence: "high" | "medium" | "low";
  confidenceLabel: string;
  locationQuality: "coordinates" | "address" | "commune" | "missing";
  categories: NearbyServiceCategory[];
  mentionedCategories: string[];
  summary: string;
  source: string;
  nextActions: string[];
  limitations: string[];
};

type CategoryDefinition = {
  key: NearbyServiceCategoryKey;
  label: string;
  patterns: RegExp[];
};

const CATEGORY_DEFINITIONS: CategoryDefinition[] = [
  {
    key: "transport",
    label: "Transports",
    patterns: [
      /\btram(?:way)?\b/i,
      /\bmetro\b/i,
      /\bbus\b/i,
      /\bgare\b/i,
      /\bstation\b(?! (?:d epuration|de (?:pompage|relevage)|balneaire|thermale))/i,
      /\baeroport\b/i,
      /\btransport(?:s)?\b/i,
    ],
  },
  {
    key: "education",
    label: "Écoles",
    patterns: [
      /\becole(?:s)?\b/i,
      /\bcreche(?:s)?\b/i,
      /\bcollege(?:s)?\b/i,
      /\blycee(?:s)?\b/i,
      /\bcampus\b/i,
      /\buniversite\b/i,
    ],
  },
  {
    key: "commerce",
    label: "Commerces",
    patterns: [
      /\b(?<!\b(?:fonds|tribunal|registre|local|locaux|bail|usage) (?:de|du) )commerce(?:s)?\b/i,
      /\bcommercant\b/i,
      /\b(?<!\b(?:minutes?|min|m|metres|distance) (?:de|a la) )marche\b(?! immobilier)/i,
      /\bsupermarche\b/i,
      /\bboulangerie\b/i,
      /\brestaurant(?:s)?\b/i,
      /\bcentre[- ]ville\b/i,
    ],
  },
  {
    key: "health",
    label: "Santé",
    patterns: [
      /\bhopital\b/i,
      /\bclinique\b/i,
      /\bpharmacie\b/i,
      /\bmedecin(?:s)?\b/i,
      /\bsante\b/i,
      /\bmedical\b/i,
    ],
  },
  {
    key: "green_space",
    label: "Espaces verts",
    patterns: [
      /\bparc\b(?! de stationnement)/i,
      /\bjardins? (?:public|municipal|botanique|des plantes)/i,
      /\bespace(?:s)? vert(?:s)?\b/i,
      // Un jardin ou un bois peut être celui du bien : il ne compte que s'il est dit proche.
      /\b(?:proche|proximite|deux pas|a cote|\d+ ?(?:m|metres|km|minutes|min)) (?:(?:de|du|des|d|la|l|un) )*(?:bois|jardins?)\b/i,
      /\bplage\b/i,
      /\bpromenade\b/i,
    ],
  },
  {
    key: "administration",
    label: "Services publics",
    patterns: [
      /\bmairie\b/i,
      /\btribunal\b/i,
      /\bprefecture\b/i,
      /\bposte\b(?! (?:electrique|de|edf))/i,
      /\bservice(?:s)? public(?:s)?\b/i,
    ],
  },
];

export function buildNearbyServicesAnalysis(sale: AuctionSale): NearbyServicesAnalysis {
  const candidates = collectTextCandidates(sale);
  const locationQuality = resolveLocationQuality(sale);
  const categories = CATEGORY_DEFINITIONS.map((definition) =>
    buildCategory(definition, candidates, locationQuality),
  );
  const mentionedCategories = categories
    .filter((category) => category.status === "mentioned")
    .map((category) => category.label);
  const status = nearbyStatus({ mentionedCategories, locationQuality });
  const confidence = nearbyConfidence({ mentionedCategories, locationQuality });

  return {
    available: status !== "missing",
    status,
    confidence,
    confidenceLabel: nearbyConfidenceLabel({ status, confidence }),
    locationQuality,
    categories,
    mentionedCategories,
    summary: nearbySummary({ mentionedCategories, locationQuality }),
    source: nearbySource(status),
    nextActions: nearbyNextActions({ mentionedCategories, locationQuality }),
    limitations: nearbyLimitations(status),
  };
}

function buildCategory(
  definition: CategoryDefinition,
  candidates: TextCandidate[],
  locationQuality: NearbyServicesAnalysis["locationQuality"],
): NearbyServiceCategory {
  const evidence: string[] = [];
  const sources = new Set<string>();

  const patterns = definition.patterns.map(affirmed);
  for (const candidate of candidates) {
    const mentions = (text: string) =>
      patterns.some((pattern) => pattern.test(normalizeText(text)));
    if (!mentions(candidate.text)) continue;
    evidence.push(excerpt(candidate.text, mentions, 160));
    sources.add(shownSourceName(candidate.source));
    if (evidence.length >= 3) break;
  }

  return {
    key: definition.key,
    label: definition.label,
    status: evidence.length
      ? "mentioned"
      : locationQuality !== "missing"
        ? "to_measure"
        : "missing",
    evidence,
    sources: [...sources],
  };
}

function nearbyStatus({
  mentionedCategories,
  locationQuality,
}: {
  mentionedCategories: string[];
  locationQuality: NearbyServicesAnalysis["locationQuality"];
}): NearbyServicesAnalysis["status"] {
  if (mentionedCategories.length) return "source_signals";
  if (locationQuality === "coordinates") return "geocoded_to_measure";
  if (locationQuality === "address" || locationQuality === "commune") return "location_only";
  return "missing";
}

function nearbyConfidence({
  mentionedCategories,
  locationQuality,
}: {
  mentionedCategories: string[];
  locationQuality: NearbyServicesAnalysis["locationQuality"];
}): NearbyServicesAnalysis["confidence"] {
  // Several keywords and coordinates do not independently confirm nearby services.
  if (mentionedCategories.length || locationQuality === "coordinates") return "medium";
  return "low";
}

function nearbyConfidenceLabel({
  status,
  confidence,
}: {
  status: NearbyServicesAnalysis["status"];
  confidence: NearbyServicesAnalysis["confidence"];
}): string {
  if (status === "source_signals" && confidence === "high") {
    return "Signaux de proximité recoupés et bien localisés";
  }
  if (status === "source_signals") return "Signaux de proximité repérés dans les sources";
  if (status === "geocoded_to_measure") return "Coordonnées disponibles, distances à calculer";
  if (status === "location_only") return "Localisation connue, points d'intérêt à mesurer";
  return "Services de proximité non qualifiés";
}

function nearbySummary({
  mentionedCategories,
  locationQuality,
}: {
  mentionedCategories: string[];
  locationQuality: NearbyServicesAnalysis["locationQuality"];
}): string {
  if (mentionedCategories.length) {
    return `${counted(mentionedCategories.length, "famille")} de services ${mentionedCategories.length > 1 ? "repérées" : "repérée"} : ${mentionedCategories.join(", ")}.`;
  }
  if (locationQuality === "coordinates") {
    return "Bien localisé : distances aux services à vérifier.";
  }
  if (locationQuality === "address" || locationQuality === "commune") {
    return "Localisation disponible : services de proximité à enrichir.";
  }
  return "Localisation insuffisante pour qualifier les services de proximité.";
}

function nearbySource(status: NearbyServicesAnalysis["status"]): string {
  if (status === "source_signals") return "sources collectées et descriptions";
  if (status === "geocoded_to_measure") return "coordonnées du bien";
  if (status === "location_only") return "adresse ou commune";
  return "Localisation nécessaire pour vérifier les services";
}

function nearbyNextActions({
  mentionedCategories,
  locationQuality,
}: {
  mentionedCategories: string[];
  locationQuality: NearbyServicesAnalysis["locationQuality"];
}): string[] {
  const actions: string[] = [];

  if (locationQuality === "coordinates") {
    actions.push(
      "Calculer les distances à pied et en voiture vers écoles, transports, commerces et santé.",
    );
  } else {
    actions.push(
      "Géocoder précisément l'adresse avant de calculer les distances aux points d'intérêt.",
    );
  }

  if (mentionedCategories.length) {
    actions.push(
      "Vérifier sur une carte les services mentionnés avant de les utiliser dans la décision.",
    );
  } else {
    actions.push(
      "Consulter une carte à jour pour repérer transports, écoles, commerces, santé et espaces verts.",
    );
  }

  actions.push(
    "Contrôler les nuisances locales qui peuvent compenser une bonne proximité apparente.",
  );
  return actions;
}

function nearbyLimitations(status: NearbyServicesAnalysis["status"]): string[] {
  const limitations = [
    "Les mentions de proximité issues des descriptions ne donnent ni distance réelle ni temps de trajet.",
    "Les services locaux doivent être vérifiés dans une source cartographique ou administrative à jour.",
  ];
  if (status !== "source_signals") {
    limitations.unshift(
      "Aucun service de proximité précis n'est encore confirmé par les sources collectées.",
    );
  }
  return limitations;
}

const NEARBY_SOURCE_FIELD =
  /(?:^|\.)(?:quartier|neighborhood|proximite|nearby_services|services_proximite)(?:\.|$)/i;

function collectTextCandidates(sale: AuctionSale): TextCandidate[] {
  // D'un champ, la valeur seule, sans son chemin : ses phrases sont citées telles quelles.
  return collectSaleTextCandidates(sale, {
    descriptions: "one",
    sourceFields: ({ path }) => NEARBY_SOURCE_FIELD.test(path),
  }).flatMap(({ text, source, field }) => distanceSentences(field ? field.value : text, source));
}

function resolveLocationQuality(sale: AuctionSale): NearbyServicesAnalysis["locationQuality"] {
  if (sale.latitude != null && sale.longitude != null) return "coordinates";
  if (cleanText(sale.address)) return "address";
  if (cleanText(sale.city) || cleanText(sale.postal_code)) return "commune";
  return "missing";
}

/** Les phrases du texte qui parlent de proximité ou de distance. */
function distanceSentences(value: unknown, source: string): TextCandidate[] {
  const text = cleanText(value);
  if (!text) return [];
  return text
    .split(/[.!?;\n]+/)
    .filter((sentence) =>
      /\b(?:proche|proximite|deux pas|a cote|(?<!\ba )distance|distance (?:de|du|des)|a pied)\b|\b\d+\s*(?:m|metres|km|minutes|min)\b(?!²)/i.test(
        normalizeText(sentence),
      ),
    )
    .map((sentence) => ({ text: sentence.trim(), source }));
}
