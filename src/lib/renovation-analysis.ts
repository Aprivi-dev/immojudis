import { affirmed, asShown, dedupeEvidence, excerpt, type FoundItem } from "@/lib/analysis-text";
import {
  BAD_STATE,
  CARRIED_OUT,
  conditionText,
  ELSEWHERE,
  FULL,
  FULLY,
  GOOD_STATE,
  isRecentRenovation,
  RENOVATED,
  worksLeft,
} from "@/lib/condition-wording";
import type { AuctionSale } from "@/lib/types";
import { cleanTextDeep as cleanText } from "@/lib/clean-text";
import { counted } from "@/lib/format/counted";
import { isMajorWorksRisk } from "@/lib/pipeline-risks";
import {
  collectSaleTextCandidates,
  shownCandidate,
  type SaleTextCandidate,
} from "@/lib/sale-text-candidates";

type RenovationConditionStatus =
  | "good"
  | "light_refresh"
  | "works_to_budget"
  | "heavy_works"
  | "unknown";

type RenovationPriority = "low" | "medium" | "high" | "unknown";
type RenovationBudgetLevel = "none" | "light" | "standard" | "heavy" | "unknown";

type RenovationEvidence = {
  label: string;
  status: Exclude<RenovationConditionStatus, "unknown">;
  source: string;
  excerpt: string;
};

type RenovationBudgetRange = {
  lowEur: number | null;
  highEur: number | null;
  lowPerM2: number;
  highPerM2: number;
  surfaceM2: number | null;
};

export type RenovationAnalysis = {
  available: boolean;
  status: RenovationConditionStatus;
  label: string;
  priority: RenovationPriority;
  priorityLabel: string;
  budgetLevel: RenovationBudgetLevel;
  confidence: "medium" | "low";
  confidenceLabel: string;
  budgetRange: RenovationBudgetRange | null;
  evidence: RenovationEvidence[];
  sources: string[];
  summary: string;
  decisionImpact: string;
  nextActions: string[];
  limitations: string[];
};

const WORKS_KEY =
  /travaux|renov|rénov|rafraich|rafraîch|etat|état|diagnostic|descriptif|budget|toiture|structure|humidite|humidité|degradation|dégradation/i;

const oneOf = (sources: string[]) =>
  affirmed(new RegExp(sources.map((source) => `\\b${source}(?![a-z])`).join("|")));
/** Le motif, sauf si l'un de ces mots le précède dans la même proposition : « garage en bon état ». */
const exceptAfter = (words: string, source: string) => `(?<!\\b${words}\\b[^,.;–]{0,80})${source}`;

/** Ce qui est vendu. « Immeuble » n'y est pas : pour un appartement, il désigne la copropriété. */
const HOME =
  "(?:bien|logement|appartement|maison|studio|villa|pavillon|duplex|locaux|lieux|interieur|le tout|l ensemble)";
/** Les seuls mots admis entre le logement et son état : un autre nom changerait de sujet. */
const DETAIL =
  "(?:est|sont|semble|parait|a|ete|ayant|qui|actuellement|globalement|tres|assez|entierement|ancienne?|habitation|type|d|de|en|et|vide|libre|occupee?|non|louee?|pieces?|deux|trois|quatre|cinq|[tf]\\d|\\d+(?:,\\d+)?|m2|m²|,)";
/** Le logement, puis son état ; pas « dans une maison rénovée » ni « maison non rénovée ». */
const homeIs = (state: string) =>
  `(?<!\\b(?:dans|d|de|du|des|au|aux|a|sur|sous|avec|pres|face|pour|contre) (?:une? |la |le |les |l )?)${HOME}(?:,? ${DETAIL}){0,8},? (?<!\\b(?:non|ni) )${state}`;

/** Une clause de vente ou un diagnostic : ses mots ne décrivent pas le logement. */
const BOILERPLATE =
  "garanti\\w*|vices?|recours|diminution|indemnit\\w*|reclamation|erreurs?|designation|contenance|clause|vetustete (?:comprise|deduite)|loi|decret|interdi\\w+|indigne|ne (?:peut|peuvent|doit|doivent)|diagnostics?|dpe|audit|anomalies?|assainissement|amiante|plomb|termites|recommande\\w*";
const CLAUSE = new RegExp(`\\b(?:${BOILERPLATE})\\b`);
/** Ou une phrase sur la copropriété, le quartier, un bail ou une partie à la vente. */
const OFF_TOPIC = new RegExp(
  `\\b(?:${BOILERPLATE}|coproprietes?|coproprietaires?|syndic|syndicat|assemblee|parties communes|quote-part|residence|quartier|commune|voisine?s?|jouxt\\w+|attenante?s?|adjudicataire|acquereur|acheteur|vendeur|locataire|preneur|bailleur|bail|poursuivant|proprietaire|reglement|assur\\w+|charges?|frais|votee?s?)\\b`,
);
const NAMES_HOME = new RegExp(`\\b${HOME}\\b`);

const STATE_FIELD =
  "etat(?: (?:general|actuel|d entretien|du (?:bien|logement)|de l appartement|de la maison)){0,2} ?: ?";

const ORDER = "arretes? (?:prefectoral |municipal )?d(?:e|) (?:mise en securite|peril|insalubrite)";
const STRUCTURE = "(?:toiture|structure|charpente|gros[ -]oeuvre)";
const REDO = "a (?:refaire|reprendre)";

const HEAVY = oneOf([
  // « Les gros travaux de l'article 606 » : la répartition d'un bail, pas l'état du bien.
  // « Recherche avant gros travaux » : l'objet d'un diagnostic, pas un besoin.
  "(?<!\\bavant (?:(?:de|des|les|tous?) )?)gros travaux(?! (?:de l article|au sens|a la charge|incombant|relevant))",
  "lourds travaux",
  "rehabilitation complete(?! du quartier)",
  "immeuble a rehabiliter",
  "(?:inhabitable|insalubre)s?",
  "ruine",
  // Un arrêté ou un sinistre compte quand il vise ce bien, pas quand le mot est seulement cité.
  `(?:frappe|vise|touche|concerne|objet|sous)e?s? (?:(?:d|par|de) )?(?:une? |l )?${ORDER}`,
  `${ORDER} (?:(?:ordinaire|simple|imminent) )?(?:du|en date|en cours|pris|notifie|rendu)`,
  // Annoncé seul, entre deux points ou entre parenthèses, ou intitulé d'une pièce.
  `(?<=^(?:pdf |[a-z_]+ ){0,2}|[.;(] ?)${ORDER}(?= ?(?:[.;)]|$))`,
  "(?:peril imminent|en (?:etat de )?peril)",
  `(?:${HOME}|immeuble|batiment|est|ete|partiellement|gravement|${FULLY}) sinistree?s?(?! ?:)`,
  "(?<!(?:assurance|garantie|risque|contre) )sinistre (?:incendie|important|majeur)",
  "(?:subi|suite a|victime d|endommagee? par|detruite? par) (?:une? |l )?sinistre(?! (?:indemnise|ayant donne))",
  `toiture ${REDO}`,
  "structure a reprendre",
  "fissures? importantes?",
  "humidite importante",
  "degradations? importantes?",
  "desamiantage",
]);
/** Cherchés seulement dans une phrase qui parle du logement. */
const HEAVY_HOME = oneOf([
  homeIs("a rehabiliter"),
  "(?<=^)a rehabiliter",
  homeIs(`(?:tres|fortement|gravement|${FULLY}) degradee?s?`),
  homeIs("(?:delabree?s?|etat de delabrement)"),
  homeIs(`${FULLY} ${REDO}`),
  `(?<=^|, )tout(?: est)? ${REDO}`,
  `${STRUCTURE}(?: (?:est|sont|entierement))* ${REDO}`,
]);

const MEDIUM = oneOf([
  "(?<!\\bpetits )travaux a prevoir",
  "a renover",
  // Une rénovation qui n'est pas dite faite (`worksLeft`) reste à faire.
  exceptAfter(
    "(?:programme|perimetre|quartier|secteur|commune|copropriete|parties communes)",
    "(?:renovation(?! urbaine)|remise en etat)",
  ),
  "etat moyen",
  "(?:electricite|plomberie|isolation) a reprendre",
  "(?:cuisine|salle d eau|salle de bain) a refaire",
  "ventilation a (?:controler|reprendre|verifier)",
]);
/** Cherchés seulement dans une phrase qui parle du logement. */
const MEDIUM_HOME = oneOf([
  homeIs(`(?:${BAD_STATE}|vetustes?|etat (?:de vetustete|degrade|mediocre)|degradee?s?)`),
  homeIs("a (?:restaurer|moderniser|remettre (?:en etat|aux normes))"),
  homeIs(`(?:doit|doivent|devrait|merite|besoin)(?: d)? etre (?:${FULLY} )?renovee?s?`),
  homeIs(
    "necessit(?:e|ent|ant) (?:des|(?:d|de) (?:importants|nombreux|gros)|quelques) travaux(?! (?:d(?:e|) )?(?:peinture|embellissement|rafraichissement|entretien|decoration|legers))",
  ),
  // Le champ « état » d'une annonce : l'état seul, sans sujet.
  `(?<=^(?:${STATE_FIELD})?)(?:en )?(?:${BAD_STATE}|(?:etat )?(?:tres )?vetuste|vetustete generale)(?=$)`,
  `(?<=^${STATE_FIELD})(?:mauvais|mediocre|vetuste|degrade)(?=$|,)`,
  "(?<!\\bpetits )travaux(?: (?:importants|consequents|nombreux|de (?:re)?mise aux normes))?(?: sont)? a prevoir(?! (?:sur|dans|en|au|rue)\\b)",
  "travaux (?:inacheves|(?:non|pas) (?:acheves|termines|finis))(?! (?:sur|dans|en|au|rue)\\b)",
  `(?:electricite|plomberie|cuisine|salles? (?:de bains?|d eau)|isolation)(?: (?:est|sont|entierement))* ${REDO}`,
]);

const LIGHT = oneOf([
  "(?<!(?:systeme|plancher|chauffage) (?:de |et )?)rafraichissement(?! d air)",
  "rafraichir",
  `peintures?(?: (?!a\\b)[a-z]+){0,3} (?:a (?:refaire|reprendre|revoir|rafraichir|prevoir|faire)|defraichies?|ecaillees?|en mauvais etat)`,
  "(?:travaux d(?:e|)|remise en|reprise des?|refaire les?|prevoir) peintures?",
  "sols? a reprendre",
  "embellissement",
  "petits travaux",
  "travaux legers",
]);

/** « Rénové » ne vaut ni pour « à moitié rénové », ni pour « peut être rénové ». */
const NOT_DONE = `(?<!\\b(?:(?<!vient d )etre|avoir(?: ete)?|partiellement|partie|moitie|cours de)(?: ${FULLY})? )`;
const STILL_TRUE = "(?! (?:en (?:grande )?partie|partiellement|a moitie|a \\d|il y a))";

const GOOD = oneOf([
  exceptAfter(ELSEWHERE, `${GOOD_STATE}(?! de (?:fonctionnement|marche))`),
  exceptAfter(ELSEWHERE, `${NOT_DONE}renove${STILL_TRUE}`),
  exceptAfter(ELSEWHERE, "refait a neuf"),
  exceptAfter(ELSEWHERE, "etat ?:? ?neuf"),
  // « Appartement avec cuisine équipée entièrement rénové » : l'accord désigne le logement.
  `(?:logement|appartement|studio|duplex)(?: [a-z0-9-]+){0,6} avec (?:cuisine|salle)(?: [a-z]+){0,2} ${FULLY} renove`,
  `(?:${HOME}|immeuble)(?: est)? neuf(?! (?:pieces?|chambres?|lots?|appartements?|logements?|etages?|ans|cent|m2|m²|metres))`,
]);
/** Cherchés seulement dans une phrase qui parle du logement. */
const GOOD_HOME = oneOf([
  homeIs(
    `${NOT_DONE}(?:renovee|(?:${FULLY}|recemment) (?:renovee|refaite?)|refaite a neuf)${STILL_TRUE}`,
  ),
  homeIs(`fait l objet d une renovation ${FULL}(?! d)`),
  `(?<=^|[.;] )renovation ${FULL} (?:${CARRIED_OUT}|en \\d{4})(?= ?(?:[,.;]|$))`,
]);
/**
 * Une négation qui est elle-même la bonne nouvelle : `affirmed` ne s'y applique pas. « Pas de gros travaux »
 * en laisse de petits : seule l'absence de tous travaux compte.
 */
const NO_WORKS_NEEDED = new RegExp(
  exceptAfter(
    ELSEWHERE,
    "\\b(?:(?:sans|aucuns?|pas de) travaux (?:a prevoir|necessaires?)(?! (?:dans|sur|en|pour|au)\\b)|(?:(?<=^|[,.;:] ?)(?:sans|aucuns?)|necessite (?:aucuns?|pas de)) travaux(?= ?(?:[,.;]|$)))",
  ),
);
/** Un seul de ces mots, et le bon état lu ailleurs dans le texte ne vaut plus. */
const CONTRARY = affirmed(
  /\b(?:degrad|pille|vandalis|saccag|squatt|abandon|inacheve|incendi|sinistr|effondr|fuyard|lezard|fissur|infiltration|moisi|humidite|delabr|ruine|insalubr|vetustes?\b|mauvais etat|brute? de|(?:etat|est|plateau) brut|hors (?:d usage|service|normes?)|pas (?:acheve|termine)|a (?:refaire|reprendre|remplacer|terminer|finir)\b|hormis|a l exception)/,
);

/** « Rénové en 1985 », « dans les années 80 ». */
const DATED_RENOVATION = new RegExp(
  `\\b(?:${RENOVATED}|renovation)(?: (?:a neuf|${FULL}|${CARRIED_OUT})){0,3} (?:en (?:[a-z]+ )?(\\d{4})|dans les annees \\d+)`,
  "g",
);

/** « L'arrêté de péril du 3 mars 2019 a été levé ». */
const LIFTED_ORDER = new RegExp(
  `\\b${ORDER}(?:(?!\\b(?:non|pas)\\b)[^.;]){0,60}\\b(?:leve|abroge)\\b`,
  "g",
);

/** Une hypothèse, une ignorance, ou la clause qui écarte tout recours, ne décrit pas le bien. */
const NOT_ABOUT_THE_HOME =
  /\ben cas d(?:e|) [^,.;]*|\b(?:aucun|pas)(?: avoir)? (?:connaissance|projet)\b[^,.;]*|\b(?:sans (?:pouvoir|recours|(?:aucune )?garantie)|ne (?:pourra|pourront)|aucune? (?:recours|garantie|diminution|indemnite|reclamation))\b[^.;]{0,300}?\b(?:(?:a|en) raison|pour (?:raison|cause|mauvais|vices?|erreurs?|quelque)|au titre)\b[^.;]*/g;

export function buildRenovationAnalysis({
  sale,
  surfaceM2,
}: {
  sale: AuctionSale;
  surfaceM2: number | null;
}): RenovationAnalysis {
  const candidates = collectTextCandidates(sale);
  const evidence = dedupeEvidence([...collectEvidence(candidates), ...majorWorksWithoutText(sale)])
    .slice(0, 8)
    .map(asShown);
  const status = resolveStatus(evidence);
  const sources = [...new Set(evidence.map((item) => item.source))].slice(0, 8);
  const priority = priorityForStatus(status);
  const budgetLevel = budgetLevelForStatus(status);
  const budgetRange = budgetRangeForStatus({ status, surfaceM2 });

  return {
    available: evidence.length > 0,
    status,
    label: statusLabel(status),
    priority,
    priorityLabel: priorityLabel(priority),
    budgetLevel,
    // Plusieurs champs peuvent répéter la même annonce : leur nombre ne rend pas l'indice plus sûr.
    confidence: evidence.length ? "medium" : "low",
    confidenceLabel: evidence.length
      ? "Indice travaux repéré, à confirmer"
      : "Aucun indice travaux exploitable",
    budgetRange,
    evidence,
    sources,
    summary: summary({ status, evidence, budgetRange }),
    decisionImpact: decisionImpact(status),
    nextActions: nextActions({ status, budgetRange }),
    limitations: limitations(status),
  };
}

function collectEvidence(candidates: SaleTextCandidate[]): FoundItem<RenovationEvidence>[] {
  const evidence: FoundItem<RenovationEvidence>[] = [];
  for (const candidate of candidates) {
    const status = detectStatus(candidate.text);
    if (!status) continue;
    evidence.push({
      status,
      label: statusLabel(status),
      source: candidate.source,
      excerpt: excerpt(candidate.text),
      shown: shownCandidate(candidate, (sentence) => detectStatus(sentence) === status),
    });
  }
  return evidence;
}

/** De gros travaux constatés dans une pièce dont la phrase n'est pas reprise : la gravité seule le dit. */
function majorWorksWithoutText(sale: AuctionSale): RenovationEvidence[] {
  return (sale.risks ?? [])
    .filter((risk) => isMajorWorksRisk(risk) && !risk.evidence && !risk.occurrences?.length)
    .map(() => ({
      status: "heavy_works",
      label: statusLabel("heavy_works"),
      source: "Pièces du dossier",
      excerpt: "Travaux importants constatés dans une pièce du dossier.",
    }));
}

/**
 * Les phrases qui parlent du logement. Après une phrase hors sujet, celle qui ne nomme pas le logement en
 * est la suite : « Copropriété de 42 lots. Travaux importants à prévoir. »
 */
function homeSentences(text: string): string[] {
  let offTopic = false;
  return text
    .split(/[.;!?]/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => {
      if (!sentence) return false;
      offTopic = OFF_TOPIC.test(sentence) || (offTopic && !NAMES_HOME.test(sentence));
      return !offTopic;
    });
}

/** Le constat le plus prudent d'un texte : des travaux nommés l'emportent sur un bon état général. */
function detectStatus(value: string): RenovationEvidence["status"] | null {
  const text = conditionText(value).replace(NOT_ABOUT_THE_HOME, " ").replace(LIFTED_ORDER, " ");
  const works = worksLeft(text);
  const home = homeSentences(works);
  const found = (anywhere: RegExp, inHome: RegExp) =>
    anywhere.test(works) || home.some((sentence) => inHome.test(sentence));
  if (found(HEAVY, HEAVY_HOME)) return "heavy_works";
  if (found(MEDIUM, MEDIUM_HOME)) return "works_to_budget";
  if (LIGHT.test(works)) return "light_refresh";
  if (text.split(/[.;]/).some((sentence) => !CLAUSE.test(sentence) && CONTRARY.test(sentence)))
    return null;
  const today = text.replace(DATED_RENOVATION, (match, year?: string) =>
    year && isRecentRenovation(year) ? match : " ",
  );
  if (GOOD.test(today) || NO_WORKS_NEEDED.test(today)) return "good";
  if (homeSentences(today).some((sentence) => GOOD_HOME.test(sentence))) return "good";
  return null;
}

function resolveStatus(evidence: RenovationEvidence[]): RenovationConditionStatus {
  const statuses = new Set(evidence.map((item) => item.status));
  if (statuses.has("heavy_works")) return "heavy_works";
  if (statuses.has("works_to_budget")) return "works_to_budget";
  if (statuses.has("light_refresh")) return "light_refresh";
  if (statuses.has("good")) return "good";
  return "unknown";
}

function priorityForStatus(status: RenovationConditionStatus): RenovationPriority {
  if (status === "heavy_works") return "high";
  if (status === "works_to_budget" || status === "light_refresh") return "medium";
  if (status === "good") return "low";
  return "unknown";
}

function budgetLevelForStatus(status: RenovationConditionStatus): RenovationBudgetLevel {
  if (status === "heavy_works") return "heavy";
  if (status === "works_to_budget") return "standard";
  if (status === "light_refresh") return "light";
  if (status === "good") return "none";
  return "unknown";
}

function budgetRangeForStatus({
  status,
  surfaceM2,
}: {
  status: RenovationConditionStatus;
  surfaceM2: number | null;
}): RenovationBudgetRange | null {
  const perM2 = perM2Range(status);
  if (!perM2) return null;
  const surface = typeof surfaceM2 === "number" && Number.isFinite(surfaceM2) && surfaceM2 > 0;
  return {
    lowPerM2: perM2.low,
    highPerM2: perM2.high,
    lowEur: surface ? Math.round(surfaceM2 * perM2.low) : null,
    highEur: surface ? Math.round(surfaceM2 * perM2.high) : null,
    surfaceM2: surface ? surfaceM2 : null,
  };
}

function perM2Range(status: RenovationConditionStatus): { low: number; high: number } | null {
  if (status === "good") return { low: 0, high: 120 };
  if (status === "light_refresh") return { low: 150, high: 350 };
  if (status === "works_to_budget") return { low: 350, high: 800 };
  if (status === "heavy_works") return { low: 800, high: 1500 };
  return null;
}

function statusLabel(status: RenovationConditionStatus): string {
  const labels: Record<RenovationConditionStatus, string> = {
    good: "État favorable",
    light_refresh: "Rafraîchissement à prévoir",
    works_to_budget: "Travaux à chiffrer",
    heavy_works: "Travaux lourds à arbitrer",
    unknown: "État à qualifier",
  };
  return labels[status];
}

function priorityLabel(priority: RenovationPriority): string {
  const labels: Record<RenovationPriority, string> = {
    low: "Faible",
    medium: "À chiffrer",
    high: "Prioritaire",
    unknown: "À qualifier",
  };
  return labels[priority];
}

function summary({
  status,
  evidence,
  budgetRange,
}: {
  status: RenovationConditionStatus;
  evidence: RenovationEvidence[];
  budgetRange: RenovationBudgetRange | null;
}): string {
  const parts = [statusLabel(status)];
  if (budgetRange) parts.push(formatBudgetRange(budgetRange));
  if (evidence.length) parts.push(counted(evidence.length, "indice"));
  return `${parts.join(" · ")}.`;
}

function decisionImpact(status: RenovationConditionStatus): string {
  if (status === "heavy_works") {
    return "Ne pas fixer l’enchère plafond sans devis ou visite technique : le coût complet peut absorber tout l’écart avec le marché.";
  }
  if (status === "works_to_budget") {
    return "Transformer les travaux repérés en enveloppe basse, médiane et haute avant stratégie d'enchère.";
  }
  if (status === "light_refresh") {
    return "Intégrer une enveloppe de remise en état dans le plafond, même si le signal reste modéré.";
  }
  if (status === "good") {
    return "Signal favorable, mais une marge de sécurité reste nécessaire tant que le PV complet n'est pas relu.";
  }
  return "État insuffisamment qualifié : prévoir une marge de sécurité dans l’enchère plafond.";
}

function nextActions({
  status,
  budgetRange,
}: {
  status: RenovationConditionStatus;
  budgetRange: RenovationBudgetRange | null;
}): string[] {
  const actions = [
    "Relire le PV descriptif, les diagnostics et les photos pour isoler les postes de travaux.",
  ];
  if (status === "heavy_works") {
    actions.push(
      "Demander un avis technique ou un chiffrage artisan avant toute enchère offensive.",
    );
  } else if (status === "works_to_budget" || status === "light_refresh") {
    actions.push("Reporter l'enveloppe travaux dans le calcul d’enchère plafond.");
  } else if (status === "good") {
    actions.push(
      "Conserver une marge de sécurité pour les défauts non visibles ou non documentés.",
    );
  } else {
    actions.push(
      "Ajouter une hypothèse prudente de travaux tant que l'état réel n'est pas confirmé.",
    );
  }
  if (budgetRange?.lowEur != null && budgetRange.highEur != null) {
    actions.push(`Tester le plafond avec ${formatBudgetRange(budgetRange)}.`);
  }
  actions.push("Vérifier si l'occupation empêche l'accès, la visite ou le démarrage des travaux.");
  return actions.slice(0, 4);
}

function limitations(status: RenovationConditionStatus): string[] {
  const items = [
    "La fourchette travaux est une hypothèse indicative au m², pas un devis ni une expertise technique.",
    "Les sources judiciaires peuvent décrire imparfaitement l'état réel du bien au jour de l'audience.",
  ];
  if (status === "unknown") {
    items.unshift("Aucun état fiable n'est encore structuré dans les données exploitées.");
  }
  return items;
}

function collectTextCandidates(sale: AuctionSale): SaleTextCandidate[] {
  return collectSaleTextCandidates(sale, {
    descriptions: "each",
    sourceFields: ({ path, value }) => WORKS_KEY.test(path) || hasRenovationText(value),
    documents: sale.documents_rich,
    // Une mention de travaux dans une pièce ne fonde pas un budget : seul le constat le plus grave est lu.
    risks: sale.risks?.filter(isMajorWorksRisk),
  }).filter((candidate) => hasRenovationText(candidate.text));
}

function hasRenovationText(value: unknown): boolean {
  const text = cleanText(value);
  return Boolean(text && detectStatus(text));
}

function formatBudgetRange(range: RenovationBudgetRange): string {
  if (range.lowEur != null && range.highEur != null) {
    return `${formatPrice(range.lowEur)} à ${formatPrice(range.highEur)}`;
  }
  return `${range.lowPerM2} à ${range.highPerM2} €/m²`;
}

function formatPrice(value: number): string {
  return `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(value)} €`;
}
