import "server-only";
import {
  excerptAround,
  normalizeWhitespace,
  replyTextForExtraction,
} from "@/lib/information-agent-inbound/text";
import { normalizeComparableText } from "@/lib/normalize-comparable-text";
import { unicodeWordBoundaries } from "@/lib/information-agent-inbound/unicode-boundaries";
import { reviewStatement } from "@/lib/information-agent-inbound/review-signals";
import type { ReviewReason } from "@/lib/information-agent-review-reasons";

/**
 * Occupation d'un temps révolu : « était loué », « était libre », « ancien locataire », « bail résilié ». Ce n'est
 * pas l'état actuel : « Le bien était loué mais il est désormais libre » ne donne pas « loué ». Même chose pour
 * le futur, le conditionnel et l'obligation (« sera libre », « serait loué », « devra être libre ») : une annonce,
 * une supposition ou une exigence, pas un état.
 * Les passages sont blanchis (même longueur) avant la recherche des formules d'occupation, pour que les
 * positions des extraits restent justes.
 */
const PAST_OCCUPANCY = unicodeWordBoundaries(
  /\b(?:(?:était|étaient|fut|furent|a\s+été|ont\s+été|avait|avaient|anciennement|précédemment|auparavant|sera|seront|serait|seraient|devra|devront|devrait|devraient|doit|doivent)\s+(?:[^.!?\n]{0,40}?\s)??(?:lou[ée]e?s?|occup[ée]e?s?|squatt[ée]e?s?|libres?|vacants?|inoccup[ée]e?s?)|ancien(?:ne)?s?\s+(?:locataires?|occupants?)|bail\s+(?:r[ée]sili[ée]|expir[ée]|termin[ée]|[ée]chu))(?![\p{L}\p{N}])/giu,
);

function withoutPastOccupancy(text: string): string {
  return text.replace(PAST_OCCUPANCY, (match) => " ".repeat(match.length));
}

/**
 * « libre(s) de … » ne dit l'occupation que suivi de ces mots (liste blanche). Même liste que
 * `FREE_OF_OCCUPANCY_NOUNS` de `services/data-pipeline/src/information_agent_occupancy_reading.py` (test de
 * concordance).
 */
export const FREE_OF_OCCUPANCY_NOUNS = [
  "personnes?",
  "occupants?",
  "occupations?",
  "locations?",
  "locataires?",
  "bail",
  "baux",
  "habitants?",
] as const;

export type ExtractedInformationAgentFact = {
  factKey:
    | "surface_m2"
    | "land_surface_m2"
    | "rooms_count"
    | "occupancy_status"
    | "visit_information"
    | "sale_date"
    | "starting_price_eur"
    | "energy_diagnostics"
    | "property_type"
    | "address";
  proposedValue: { value: number | string; unit?: string };
  displayValue: string;
  evidenceExcerpt: string;
  confidence: number;
  /**
   * Motifs de relecture (mêmes codes que la lecture par l'IA) : présent seulement quand la phrase porte un
   * doute. Un fait qui en a un n'est jamais net.
   */
  reviewReasons?: ReviewReason[];
};

/** Position de la valeur dans le texte lu, pour le contrôle du lot fait quand la vente est connue. */
export type FactSourceAnchor = { text: string; start: number; end: number };
const FACT_SOURCE_ANCHORS = new WeakMap<ExtractedInformationAgentFact, FactSourceAnchor>();

export function factSourceAnchor(fact: ExtractedInformationAgentFact): FactSourceAnchor | null {
  return FACT_SOURCE_ANCHORS.get(fact) ?? null;
}

const SOURCE_NUMBER_RE =
  /(?<![\p{L}\p{N}_.,])(?:\d{1,3}(?:[ .\u00a0\u202f]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)(?![\p{L}\p{N}_])/gu;

/** Position du nombre qui vaut `value`, à partir de `from` (repli : `from`). */
function numberAnchor(text: string, from: number, value: number): [number, number] {
  const window = text.slice(from, Math.min(text.length, from + 160));
  for (const match of window.matchAll(SOURCE_NUMBER_RE)) {
    const parsed = Number(
      match[0].replace(/[ .\u00a0\u202f](?=\d{3}(?:\D|$))/gu, "").replace(",", "."),
    );
    if (Number.isFinite(parsed) && Math.abs(parsed - value) < 0.0001) {
      const start = from + (match.index ?? 0);
      return [start, start + match[0].length];
    }
  }
  return [from, Math.min(text.length, from + 1)];
}

/**
 * Lit chaque fait dans sa phrase (`reviewStatement`) : une négation de la valeur l'écarte, un doute lui
 * donne des motifs de relecture. Le lot est contrôlé plus tard, avec le contexte de la vente.
 */
function reviewExtractedFacts(
  text: string,
  located: Array<{ fact: ExtractedInformationAgentFact; anchor: [number, number] }>,
): ExtractedInformationAgentFact[] {
  const kept: ExtractedInformationAgentFact[] = [];
  for (const { fact, anchor } of located) {
    const review = reviewStatement(text, anchor, fact.factKey, {
      checkLot: false,
      value: fact.proposedValue.value,
    });
    if (review.rejected) continue;
    const reviewed = review.reasons.length ? { ...fact, reviewReasons: review.reasons } : fact;
    FACT_SOURCE_ANCHORS.set(reviewed, { text, start: anchor[0], end: anchor[1] });
    kept.push(reviewed);
  }
  return kept;
}

export function extractInformationAgentFacts(bodyText: string): ExtractedInformationAgentFact[] {
  const normalized = replyTextForExtraction(bodyText).replace(/\u00a0/g, " ");
  const located: Array<{ fact: ExtractedInformationAgentFact; anchor: [number, number] }> = [];
  const facts = {
    push(fact: ExtractedInformationAgentFact, anchor: [number, number]) {
      located.push({ fact, anchor });
    },
  };
  const surfaceObservation = extractSurfaceObservation(normalized);
  if (surfaceObservation) {
    const { value, index, label } = surfaceObservation;
    if (value > 0 && value <= 1000000 && !hasAmbiguousCorrectionNear(normalized, index)) {
      facts.push(
        {
          factKey: "surface_m2",
          proposedValue: { value, unit: "m2" },
          displayValue: `${label ? `${label} : ` : ""}${value.toLocaleString("fr-FR")} m²`,
          evidenceExcerpt: excerptAround(normalized, index),
          confidence: label ? 0.88 : 0.7,
        },
        numberAnchor(normalized, index, value),
      );
    }
  }

  const landSurfaceObservation = extractLandSurfaceObservation(normalized);
  if (
    landSurfaceObservation &&
    !hasAmbiguousCorrectionNear(normalized, landSurfaceObservation.index)
  ) {
    facts.push(
      {
        factKey: "land_surface_m2",
        proposedValue: { value: landSurfaceObservation.value, unit: "m2" },
        displayValue: `Terrain : ${landSurfaceObservation.value.toLocaleString("fr-FR")} m²`,
        evidenceExcerpt: excerptAround(normalized, landSurfaceObservation.index),
        confidence: 0.88,
      },
      numberAnchor(normalized, landSurfaceObservation.index, landSurfaceObservation.value),
    );
  }

  // « 3 pièces jointes », « 2 pièces du dossier » : des documents, pas des pièces du logement.
  const roomsMatches = [
    ...normalized.matchAll(
      /(?<!\d)(\d{1,2})(?!\d)\s+pi[eè]ces?\b(?!\s+(?:jointes?|justificatives?|annexes?|demand[ée]es|compl[ée]mentaires|d['’]identit[ée]|d['’]eau|du\s+dossier|de\s+(?:la\s+)?proc[ée]dure|[àa]\s+conviction|n[ée]cessaires|requises|transmises|envoy[ée]es))/gi,
    ),
  ];
  const roomValues = new Set(roomsMatches.map((match) => Number(match[1])));
  const roomsMatch = roomValues.size === 1 ? roomsMatches[0] : undefined;
  if (roomsMatch) {
    const value = Number(roomsMatch[1]);
    if (
      value >= 1 &&
      value <= 100 &&
      !hasAmbiguousCorrectionNear(normalized, roomsMatch.index ?? 0)
    ) {
      facts.push(
        {
          factKey: "rooms_count",
          proposedValue: { value },
          displayValue: `${value} pièce${value > 1 ? "s" : ""}`,
          evidenceExcerpt: excerptAround(normalized, roomsMatch.index ?? 0),
          confidence: 0.86,
        },
        [roomsMatch.index ?? 0, (roomsMatch.index ?? 0) + (roomsMatch[1]?.length ?? 1)],
      );
    }
  }

  const occupancyText = withoutPastOccupancy(normalized);
  // « libre(s) de … » ne dit l'occupation que suivi d'un mot de `FREE_OF_OCCUPANCY_NOUNS` ; « libre disposition »,
  // « libre jouissance », « libre accès » non plus (relecture de la PR #601).
  const notOccupancyFree = String.raw`(?!\s+(?:de\s+(?:tou(?:t|te|s|tes)\s+|son\s+|sa\s+|ses\s+|(?!(?:tou(?:t|te|s|tes)|son|sa|ses)\s))|d['’]\s*)(?!\s)(?!(?:${FREE_OF_OCCUPANCY_NOUNS.join("|")})(?![\p{L}\p{N}])))(?!\s+(?:disposition|jouissance|acc[èe]s|choix|service|passage|parcours|[àa]\s+la\s+visite|sanitaire|ordures|grenier|par(?![\p{L}\p{N}])))`;
  // Qui occupe et pourquoi ne s'affichent jamais (la fiche dit libre, occupé ou loué) : « occupé par le
  // propriétaire » et « squatté » se lisent « occupé ».
  const occupancyPatterns: Array<[RegExp, string, string]> = [
    [
      /\b(?:bien|logement|maison|appartement)\s+(?:(?:est|était)\s+)?occup[ée]e?s?\s+par\s+(?:le|la|les)\s+propri[ée]taire(?:s)?\b/iu,
      "occupied",
      "Bien occupé",
    ],
    [/\b(?:libre\s+de\s+toute\s+occupation|vacant|inoccup[ée])\b/iu, "vacant", "Bien libre"],
    // « Il était loué mais il est désormais libre » : l'état actuel est celui d'après le changement.
    [
      new RegExp(
        String.raw`\b(?:désormais|dorénavant|maintenant|à\s+présent|actuellement|aujourd['’]hui)\s+(?:(?:est|sont)\s+)?(?:libres?${notOccupancyFree}|vacants?|inoccup[ée]e?s?)\b`,
        "iu",
      ),
      "vacant",
      "Bien libre",
    ],
    // « Le locataire a quitté les lieux » : le bien est libre, pas loué.
    [
      /\b(?:locataires?|occupants?)\s+(?:a|ont|est|sont)\s+(?:quitt[ée]s?|parti(?:e|s|es)?)(?![\p{L}\p{N}])/iu,
      "vacant",
      "Bien libre (occupant parti)",
    ],
    [
      /\b(?:bail\s+(?:en\s+cours|d['’]habitation|commercial)|occup[ée]e?s?\s+par\s+(?:un|une|des|le|la|les|son|ses)\s+locataires?)(?![\p{L}\p{N}])/iu,
      "rented",
      "Bien loué",
    ],
    [
      new RegExp(
        String.raw`\b(?:bien|logement|maison|appartement)\s+(?:(?:est|était)\s+)?libres?(?![\p{L}\p{N}])${notOccupancyFree}`,
        "iu",
      ),
      "vacant",
      "Bien libre",
    ],
    [
      /\b(?:bien|logement|maison|appartement)\s+(?:(?:est|était)\s+)?lou[ée]e?s?(?![\p{L}\p{N}])/iu,
      "rented",
      "Bien loué",
    ],
    [
      /\b(?:bien|logement|maison|appartement)\s+(?:(?:est|était)\s+)?occup[ée]e?s?(?![\p{L}\p{N}])/iu,
      "occupied",
      "Bien occupé",
    ],
    [/\bsquatt[ée]e?s?(?![\p{L}\p{N}])/iu, "occupied", "Bien occupé"],
  ];
  const occupancyMatches = occupancyPatterns.flatMap(([source, value, label]) => {
    // `\b` de JavaScript ne voit pas les lettres accentuées : « inoccupé » finissait sans frontière.
    const pattern = unicodeWordBoundaries(source);
    return pattern.test(occupancyText) ? [{ pattern, value, label }] : [];
  });
  if (new Set(occupancyMatches.map((match) => match.value)).size === 1) {
    for (const { pattern, value, label } of occupancyMatches) {
      const match = occupancyText.match(pattern);
      if (!match) continue;
      if (
        !hasAmbiguousCorrectionNear(normalized, match.index ?? 0) &&
        !hasNegatedValueNear(occupancyText, match.index ?? 0)
      ) {
        facts.push(
          {
            factKey: "occupancy_status",
            proposedValue: { value },
            displayValue: label,
            evidenceExcerpt: excerptAround(normalized, match.index ?? 0),
            confidence: 0.82,
          },
          [match.index ?? 0, (match.index ?? 0) + match[0].length],
        );
      }
      break;
    }
  }

  const visitObservation = extractVisitObservation(normalized);
  if (visitObservation) {
    facts.push(
      {
        factKey: "visit_information",
        proposedValue: { value: visitObservation.value },
        displayValue: visitObservation.value,
        evidenceExcerpt: visitObservation.evidenceExcerpt,
        confidence: 0.72,
      },
      [visitObservation.index, visitObservation.index + 1],
    );
  }

  const diagnosticObservation = extractEnergyDiagnosticObservation(normalized);
  if (diagnosticObservation) {
    facts.push(
      {
        factKey: "energy_diagnostics",
        proposedValue: { value: diagnosticObservation.value },
        displayValue: diagnosticObservation.value,
        evidenceExcerpt: diagnosticObservation.evidenceExcerpt,
        confidence: 0.88,
      },
      [diagnosticObservation.index, diagnosticObservation.index + 1],
    );
  }

  const propertyTypeObservation = extractPropertyTypeObservation(normalized);
  if (propertyTypeObservation) {
    facts.push(
      {
        factKey: "property_type",
        proposedValue: { value: propertyTypeObservation.value },
        displayValue: propertyTypeObservation.displayValue,
        evidenceExcerpt: propertyTypeObservation.evidenceExcerpt,
        confidence: 0.84,
      },
      [propertyTypeObservation.index, propertyTypeObservation.index + 1],
    );
  }

  const addressObservation = extractAddressObservation(normalized);
  if (addressObservation) {
    facts.push(
      {
        factKey: "address",
        proposedValue: { value: addressObservation.value },
        displayValue: addressObservation.value,
        evidenceExcerpt: addressObservation.evidenceExcerpt,
        confidence: 0.8,
      },
      [addressObservation.index, addressObservation.index + 1],
    );
  }

  const saleDateObservations = extractLabeledSaleDates(normalized);
  if (saleDateObservations.length) {
    const values = new Set(saleDateObservations.map((observation) => observation.value));
    if (values.size === 1) {
      const observation = saleDateObservations[0];
      if (observation && !hasAmbiguousCorrectionNear(normalized, observation.index)) {
        facts.push(
          {
            factKey: "sale_date",
            proposedValue: { value: observation.value },
            displayValue: formatFrenchDate(observation.value),
            evidenceExcerpt: excerptAround(normalized, observation.index),
            confidence: 0.94,
          },
          [observation.index, observation.index + 10],
        );
      }
    }
  }

  const startingPriceObservations = extractLabeledStartingPrices(normalized);
  if (startingPriceObservations.length) {
    const values = new Set(startingPriceObservations.map((observation) => observation.value));
    if (values.size === 1) {
      const observation = startingPriceObservations[0];
      if (observation && !hasAmbiguousCorrectionNear(normalized, observation.index)) {
        facts.push(
          {
            factKey: "starting_price_eur",
            proposedValue: { value: observation.value, unit: "EUR" },
            displayValue: `${observation.value.toLocaleString("fr-FR")} €`,
            evidenceExcerpt: excerptAround(normalized, observation.index),
            confidence: 0.95,
          },
          numberAnchor(normalized, observation.index, observation.value),
        );
      }
    }
  }
  return reviewExtractedFacts(normalized, located);
}

type SurfaceObservation = { value: number; index: number; label: string | null };

/**
 * Nombre d'une surface, bâtie ou de terrain : groupé par milliers (« 1 250 », avec toute espace séparatrice
 * `\p{Zs}` : ordinaire, fine, insécable) ou non, avec deux décimales au plus. Le groupement est essayé
 * d'abord : sans lui, « 1 250 m² » était lu à partir de l'espace des milliers, soit 250.
 */
const SURFACE_NUMBER = String.raw`\d{1,3}(?:\p{Zs}\d{3})+(?:[.,]\d{1,2})?|\d{1,10}(?:[.,]\d{1,2})?`;

function parseSurfaceNumber(raw: string): number {
  return Number(raw.replace(/\p{Zs}/gu, "").replace(",", "."));
}

/**
 * Mot qui annonce un numéro, écrit juste avant le nombre, sans ponctuation : lot, bâtiment, parcelle, étage, section
 * cadastrale (lettres en capitales, sensibles à la casse). Suivi d'un nombre groupé par milliers (« bâtiment 1 250 m² »,
 * « parcelle 2 500 m² »), il ne permet pas de choisir entre le numéro et les milliers.
 */
const NUMBER_WORDS_BEFORE = [
  /(?<![\p{L}\p{N}])(?:lots?|b[âa]t(?:iment)?s?|parcelles?|[ée]tages?)\.?\p{Zs}*$/iu,
  /(?<![\p{L}\p{N}])[Ss]ection\p{Zs}+[A-Z]{1,2}\p{Zs}*$/u,
];
/** « n° » ou « numéro » : le premier groupe est le numéro annoncé, la surface est la suite. */
const NUMBER_SIGN_BEFORE = /(?<![\p{L}\p{N}])(?:n°|num[ée]ro)\.?\p{Zs}*$/iu;

/**
 * Surface lue d'un nombre qui commence à `start`, ou nulle quand la lecture est incertaine. Un nombre groupé par
 * milliers (« 1 250 m² ») se lit en entier, sauf :
 *  - premier groupe collé à une lettre (« T4 105 m² ») ou annoncé par « n° » (« lot n° 3 105 m² ») : ce groupe est un
 *    numéro, la surface est la suite (105) ;
 *  - nombre précédé d'un mot qui annonce un numéro (« bâtiment 1 250 m² ») : aucune lecture, plutôt que choisir.
 */
function surfaceNumberAt(text: string, start: number, raw: string): number | null {
  const groups = raw.split(/\p{Zs}+/u);
  if (groups.length === 1) return parseSurfaceNumber(raw);
  const before = text.slice(Math.max(0, start - 30), start);
  if (/\p{L}$/u.test(before) || NUMBER_SIGN_BEFORE.test(before)) {
    return parseSurfaceNumber(groups.slice(1).join(" "));
  }
  return NUMBER_WORDS_BEFORE.some((marker) => marker.test(before)) ? null : parseSurfaceNumber(raw);
}

/** Début du nombre dans une correspondance dont l'étiquette ne contient aucun chiffre. */
function numberStart(match: RegExpMatchArray): number {
  return (match.index ?? 0) + Math.max(0, (match[0] ?? "").search(/\d/u));
}

function extractSurfaceObservation(text: string): SurfaceObservation | null {
  const labelledPattern = new RegExp(
    String.raw`\b(surface(?:\s+(?:habitable|carrez|privative|utile|totale|au\s+sol))?)[^\d]{0,45}(${SURFACE_NUMBER})\s*m(?:²|2)(?![\p{L}\p{N}])`,
    "giu",
  );
  const genericPattern = new RegExp(
    String.raw`(?<![\d.,])(${SURFACE_NUMBER})\s*m(?:²|2)(?![\p{L}\p{N}])`,
    "giu",
  );
  const labelled: SurfaceObservation[] = [];
  for (const match of text.matchAll(labelledPattern)) {
    const rawValue = match[2];
    const matchIndex = match.index ?? 0;
    const trailingClause =
      text
        .slice(matchIndex + (match[0]?.length ?? 0), matchIndex + (match[0]?.length ?? 0) + 60)
        .split(/[.!?\n;]/u, 1)[0] ?? "";
    if (
      !rawValue ||
      isLandSurfaceContext(text, matchIndex) ||
      ANNEX_SURFACE_PATTERN.test(match[0] ?? "") ||
      /\b(?:terrain|parcelle|contenance)\b/iu.test(match[0] ?? "") ||
      hasExplicitUncertainty(match[0] ?? "") ||
      hasExplicitUncertainty(trailingClause)
    )
      continue;
    const value = surfaceNumberAt(text, numberStart(match), rawValue);
    if (value !== null && Number.isFinite(value) && value > 0 && value <= 1_000_000) {
      labelled.push({
        value,
        index: matchIndex,
        label: normalizeWhitespace(match[1] ?? "surface"),
      });
    }
  }

  const generic: SurfaceObservation[] = [];
  for (const match of text.matchAll(genericPattern)) {
    const index = match.index ?? 0;
    const value = surfaceNumberAt(text, index, match[1] ?? "");
    if (
      value === null ||
      !Number.isFinite(value) ||
      value <= 0 ||
      value > 1_000_000 ||
      isLandSurfaceContext(text, index) ||
      isAnnexSurfaceContext(text, index) ||
      hasExplicitUncertainty(
        text.slice(
          Math.max(0, index - 70),
          Math.min(text.length, index + (match[0]?.length ?? 0) + 70),
        ),
      ) ||
      labelled.some((observation) => observation.index === index)
    ) {
      continue;
    }
    generic.push({ value, index, label: null });
  }
  // Every unlabelled value can contradict a labelled one; only those near the property's name are
  // kept on their own (« cave de 8 m² » is not the surface of the property).
  const genericValues = new Set(generic.map((observation) => observation.value));
  const standalone = generic.filter((observation) =>
    PROPERTY_SURFACE_CONTEXT_PATTERN.test(
      text.slice(Math.max(0, observation.index - 60), observation.index),
    ),
  );
  const preferred = labelled.filter((observation) =>
    /habitable|privative|utile|totale|au sol/i.test(observation.label ?? ""),
  );
  const carrez = labelled.filter((observation) => /carrez/i.test(observation.label ?? ""));
  for (const candidates of [preferred, carrez, labelled]) {
    const values = new Set(candidates.map((observation) => observation.value));
    if (values.size > 1) return null;
    const candidate = candidates[0];
    if (candidate && [...genericValues].every((value) => value === candidate.value)) {
      return candidate;
    }
  }
  if (genericValues.size !== 1) return null;
  return standalone[0] ?? null;
}

function extractLandSurfaceObservation(text: string): { value: number; index: number } | null {
  const pattern = new RegExp(
    String.raw`\b(?:surface\s+(?:du|de\s+la)\s+terrain|terrain|parcelle|contenance)[^\d]{0,60}(${SURFACE_NUMBER})\s*m(?:²|2)(?![\p{L}\p{N}])`,
    "giu",
  );
  const observations: Array<{ value: number; index: number }> = [];
  for (const match of text.matchAll(pattern)) {
    const value = surfaceNumberAt(text, numberStart(match), match[1] ?? "");
    if (value !== null && Number.isFinite(value) && value > 0 && value <= 100_000_000) {
      observations.push({ value, index: match.index ?? 0 });
    }
  }
  const values = new Set(observations.map((observation) => observation.value));
  return values.size === 1 ? (observations[0] ?? null) : null;
}

/** Surfaces d'annexes : jamais la surface du bien. */
const ANNEX_SURFACE_PATTERN =
  /\b(?:jardin|cave|balcon|terrasse|garage|cour|grenier|cellier|parking|box|d[ée]pendance|annexe|loggia|v[ée]randa|combles?|sous-sol|abri)s?\b/iu;

/** Une surface sans étiquette n'est retenue que si le bien est nommé juste avant. */
const PROPERTY_SURFACE_CONTEXT_PATTERN =
  /\b(?:superficie|bien|logement|appartement|maison|studio|local|lot|immeuble|pavillon|villa|duplex)\b[^.!?\n]*$/iu;

function isAnnexSurfaceContext(text: string, index: number): boolean {
  const before =
    text
      .slice(Math.max(0, index - 40), index)
      .split(/[.!?\n;,]/u)
      .pop() ?? "";
  return ANNEX_SURFACE_PATTERN.test(before);
}

function isLandSurfaceContext(text: string, index: number): boolean {
  return /\b(?:terrain|parcelle|contenance)\b/i.test(text.slice(Math.max(0, index - 70), index));
}

function extractVisitObservation(
  text: string,
): { value: string; evidenceExcerpt: string; index: number } | null {
  const pattern = /\bvisites?\b/giu;
  const observations: Array<{ value: string; evidenceExcerpt: string; index: number }> = [];
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const source = text.slice(start, Math.min(text.length, start + 240));
    const nextLabel =
      /\b(?:DPE|GES|mise\s+[àa]\s+prix|date\s+de\s+la\s+vente|surface|diagnostic|frais)\b/iu.exec(
        source.slice(match[0].length),
      );
    let end = nextLabel ? match[0].length + (nextLabel.index ?? 0) : source.length;
    for (let index = match[0].length; index < end; index++) {
      const character = source[index];
      if (
        character === "\n" ||
        character === "\r" ||
        character === ";" ||
        character === "!" ||
        character === "?"
      ) {
        end = index;
        break;
      }
      if (character === "." && !isDigit(source[index - 1]) && !isDigit(source[index + 1])) {
        end = index;
        break;
      }
      if (character === "." && !isDigit(source[index + 1])) {
        end = index;
        break;
      }
    }
    const raw = normalizeWhitespace(source.slice(0, end));
    const detail = raw.replace(/^visites?\b\s*[:-]?\s*/iu, "").trim();
    const rawWithPrefix = normalizeWhitespace(
      `${text.slice(Math.max(0, start - 40), start)} ${raw}`,
    );
    if (
      !detail ||
      /\b(?:aucun(?:e)?|pas\s+de)\s+visites?\b|\bvisites?\s+(?:impossible|indisponible|non\s+(?:possible|disponible)|pas\s+possible|à\s+confirmer|a\s+confirmer)\b/iu.test(
        rawWithPrefix,
      ) ||
      /^(?:aucun(?:e)?|pas\s+de|impossible|indisponible|non\s+(?:possible|disponible)|pas\s+possible)\b/iu.test(
        detail,
      ) ||
      !hasVisitSignal(detail)
    )
      continue;
    const value = raw ? `${raw.slice(0, 1).toLocaleUpperCase("fr-FR")}${raw.slice(1)}` : raw;
    observations.push({
      value: value.slice(0, 500),
      evidenceExcerpt: excerptAround(text, match.index ?? 0),
      index: match.index ?? 0,
    });
  }
  const unique = new Map(
    observations.map((observation) => [observation.value.toLowerCase(), observation]),
  );
  return unique.size === 1 ? (unique.values().next().value ?? null) : null;
}

function hasVisitSignal(value: string): boolean {
  return /\b(?:\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?|\d{1,2}\s+(?:janv|févr|fevr|mars|avr|mai|juin|juil|ao[uû]t|sept?|oct|nov|déc|dec)[a-zéû]*|\d{1,2}\s*h|rendez[- ]vous|inscription|sur\s+rendez|organis|possible|aucune?|pas\s+de|contact)\b/iu.test(
    value,
  );
}

function extractEnergyDiagnosticObservation(
  text: string,
): { value: string; evidenceExcerpt: string; index: number } | null {
  const diagnosticPattern =
    /\b(?:DPE|diagnostic\s+de\s+performance\s+[ée]nerg[ée]tique)\b[^\n.]{0,180}/giu;
  const observations: Array<{ value: string; evidenceExcerpt: string; index: number }> = [];
  for (const match of text.matchAll(diagnosticPattern)) {
    const segment = normalizeWhitespace(match[0] ?? "");
    if (containsUncertainQualifier(segment)) continue;
    const dpe =
      /\b(?:DPE|classe\s+(?:énerg(?:ie|étique)|energie|energetique)|étiquette\s+énergie)\s*[:-]?\s*([A-G])\b/iu
        .exec(segment)?.[1]
        ?.toUpperCase();
    const ges = /\bGES\s*[:-]?\s*([A-G])\b/iu.exec(segment)?.[1]?.toUpperCase();
    if (!dpe && !ges && !/\b(?:disponible|réalis[ée]|a[nn]ex[ée]|joint|transmis)/iu.test(segment))
      continue;
    const value =
      [dpe ? `DPE ${dpe}` : null, ges ? `GES ${ges}` : null].filter(Boolean).join(" · ") || segment;
    observations.push({
      value: value.slice(0, 500),
      evidenceExcerpt: excerptAround(text, match.index ?? 0),
      index: match.index ?? 0,
    });
  }
  const unique = new Map(
    observations.map((observation) => [observation.value.toLowerCase(), observation]),
  );
  return unique.size === 1 ? (unique.values().next().value ?? null) : null;
}

type PropertyTypeValue =
  | "house"
  | "apartment"
  | "building"
  | "commercial"
  | "mixed"
  | "land"
  | "parking";

const PROPERTY_TYPE_OBSERVATIONS: Array<{
  value: PropertyTypeValue;
  displayValue: string;
  pattern: RegExp;
}> = [
  { value: "house", displayValue: "Maison", pattern: /\b(?:maison|villa|pavillon)\b/iu },
  {
    value: "apartment",
    displayValue: "Appartement",
    pattern: /\b(?:appartement|studio|duplex|triplex|T\s*[1-9]\d?)\b/iu,
  },
  { value: "building", displayValue: "Immeuble", pattern: /\bimmeuble\b/iu },
  {
    value: "commercial",
    displayValue: "Local commercial",
    pattern: /\b(?:local\s+commercial|commerce|bureau)\b/iu,
  },
  { value: "mixed", displayValue: "Bien mixte", pattern: /\bbien\s+mixte\b/iu },
  {
    value: "land",
    displayValue: "Terrain",
    pattern: /\b(?:terrain|parcelle)\s+(?:à|a)\s+(?:bâtir|batir|construire)\b/iu,
  },
  { value: "parking", displayValue: "Parking", pattern: /\b(?:parking|box\s+(?:fermé|ferme))\b/iu },
];

function extractPropertyTypeObservation(
  text: string,
): { value: string; displayValue: string; evidenceExcerpt: string; index: number } | null {
  const observations: Array<{
    value: string;
    displayValue: string;
    evidenceExcerpt: string;
    index: number;
  }> = [];
  for (const item of PROPERTY_TYPE_OBSERVATIONS) {
    const match = item.pattern.exec(text);
    if (!match) continue;
    if (!hasExplicitPropertyTypeContext(text, match.index ?? 0, match[0].length)) continue;
    observations.push({
      value: item.value,
      displayValue: item.displayValue,
      evidenceExcerpt: excerptAround(text, match.index ?? 0),
      index: match.index ?? 0,
    });
  }
  const unique = new Map(observations.map((observation) => [observation.value, observation]));
  return unique.size === 1 ? (unique.values().next().value ?? null) : null;
}

function hasExplicitPropertyTypeContext(text: string, index: number, length: number): boolean {
  const before = text.slice(Math.max(0, index - 90), index);
  const after = text.slice(index + length, Math.min(text.length, index + length + 40));
  return (
    /(?:type\s+de\s+bien|nature\s+du\s+bien|cat[ée]gorie|propri[ée]t[ée]|lot)\s*[:=-]?\s*$/iu.test(
      before,
    ) ||
    /(?:\b(?:le\s+)?bien|c['’]est|il\s+s['’]agit)\s+(?:est\s+)?(?:d['’])?(?:un(?:e)?\s+)?$/iu.test(
      before,
    ) ||
    /^\s*(?:à|a)\s+(?:vendre|louer|b[âa]tir|construire)\b/iu.test(after)
  );
}

function extractAddressObservation(
  text: string,
): { value: string; evidenceExcerpt: string; index: number } | null {
  // « Adresse : » seul n'est lu qu'en début de ligne et avant la formule de politesse : après, c'est
  // le plus souvent la signature du cabinet. Une adresse email n'est jamais une adresse du bien.
  const body =
    text.split(
      /\n\s*(?:--\s*\n|(?:bien\s+)?cordialement|bien\s+[àa]\s+vous|(?:sinc[èe]res\s+)?salutations|respectueusement)/iu,
    )[0] ?? text;
  const pattern =
    /(?:(?:^|\n)\s*adresse\s*(?=:)|\b(?:adresse\s+(?:du\s+bien|de\s+l['’]immeuble|du\s+logement|du\s+lot|de\s+la\s+maison|de\s+l['’]appartement)|(?:le\s+bien\s+(?:est\s+)?)?sis(?:e)?|(?:le\s+bien\s+(?:est\s+)?)situ[ée]e?(?:\s+(?:au|à|a))?)\b)\s*[:-]?\s*([^\n]{5,180})/giu;
  const observations: Array<{ value: string; evidenceExcerpt: string; index: number }> = [];
  for (const match of body.matchAll(pattern)) {
    const value = normalizeWhitespace(match[1] ?? "")
      .replace(/[.,;]+$/, "")
      .trim();
    if (
      !value ||
      hasExplicitUncertainty(value) ||
      /@|\b(?:e-?mail|mail|courriel|t[ée]l(?:[ée]phone)?|fax)\b/iu.test(value)
    )
      continue;
    observations.push({
      value: value.slice(0, 180),
      evidenceExcerpt: excerptAround(body, match.index ?? 0),
      index: match.index ?? 0,
    });
  }
  const unique = new Map(
    observations.map((observation) => [observation.value.toLowerCase(), observation]),
  );
  return unique.size === 1 ? (unique.values().next().value ?? null) : null;
}

export function conflictsWithSale(
  fact: ExtractedInformationAgentFact,
  sale: {
    surface_m2: number | null;
    app_surface_m2: number | null;
    land_surface_m2: number | null;
    rooms_count: number | null;
    occupancy_status: string | null;
    sale_date: string | null;
    starting_price_eur: number | null;
    property_type: string | null;
    address: string | null;
  },
) {
  const value = fact.proposedValue.value;
  if (fact.factKey === "surface_m2") {
    const existing = sale.app_surface_m2 ?? sale.surface_m2;
    return existing != null && Math.abs(existing - Number(value)) > 0.5;
  }
  if (fact.factKey === "rooms_count") {
    return sale.rooms_count != null && sale.rooms_count !== Number(value);
  }
  if (fact.factKey === "land_surface_m2") {
    return sale.land_surface_m2 != null && Math.abs(sale.land_surface_m2 - Number(value)) > 0.5;
  }
  if (fact.factKey === "occupancy_status") {
    return sale.occupancy_status != null && sale.occupancy_status !== value;
  }
  if (fact.factKey === "sale_date") {
    return sale.sale_date != null && String(sale.sale_date).slice(0, 10) !== String(value);
  }
  if (fact.factKey === "property_type") {
    return sale.property_type != null && sale.property_type !== String(value);
  }
  if (fact.factKey === "address") {
    return (
      sale.address != null &&
      normalizeComparableText(sale.address) !== normalizeComparableText(String(value))
    );
  }
  if (fact.factKey === "visit_information" || fact.factKey === "energy_diagnostics") {
    return false;
  }
  return (
    sale.starting_price_eur != null && Math.abs(sale.starting_price_eur - Number(value)) > 0.01
  );
}

type LabeledSaleDateObservation = { value: string; index: number };
type LabeledStartingPriceObservation = { value: number; index: number };

const SALE_DATE_LABEL_PATTERN =
  /(?:date\s+(?:de\s+la\s+|de\s+)?vente|date\s+(?:d['’]|de\s+l['’]\s*)adjudication|date\s+(?:d['’]|de\s+l['’]\s*)audience|audience\s+d['’]adjudication|adjudication\s+(?:prévue|prevue)|vente\s+(?:prévue|prevue))\b/giu;
const FRENCH_MONTH_PATTERN =
  "(?:janv(?:ier)?|févr(?:ier)?|fevr(?:ier)?|mars|avr(?:il)?|mai|juin|juil(?:let)?|ao[uû]t|sept?(?:embre)?|oct(?:obre)?|nov(?:embre)?|déc(?:embre)?|dec(?:embre)?)";
const DATE_TOKEN_PATTERN = new RegExp(
  `(?<!\\d)(?:\\d{1,2}[/.\\-]\\d{1,2}[/.\\-]\\d{4}|\\d{4}[/.\\-]\\d{1,2}[/.\\-]\\d{1,2}|\\d{1,2}\\s+${FRENCH_MONTH_PATTERN}\\s+\\d{4})(?!\\d)`,
  "iu",
);
const DATE_TOKEN_GLOBAL_PATTERN = new RegExp(DATE_TOKEN_PATTERN.source, "giu");
const STARTING_PRICE_LABEL_PATTERN =
  /(?:mise\s+[àa]\s+prix|prix\s+(?:de\s+)?(?:départ|depart|initial|d['’]ouverture|ouverture))\b/giu;
const NEXT_INFORMATION_LABEL_PATTERN = new RegExp(
  `(?:${SALE_DATE_LABEL_PATTERN.source}|${STARTING_PRICE_LABEL_PATTERN.source})`,
  "iu",
);
const MONEY_TOKEN_PATTERN = new RegExp(
  "(?<![\\d.,])((?:\\d{1,3}(?:[ .\\u00a0]\\d{3})+(?:[.,]\\d{1,2})?|\\d{4,10}|\\d{1,3}(?:[.,]\\d{1,2})?))(?:\\s*(k|m))?\\s*(?:€|euros?|eur)(?![\\p{L}\\p{N}])",
  "giu",
);

function extractLabeledSaleDates(text: string): LabeledSaleDateObservation[] {
  const observations: LabeledSaleDateObservation[] = [];
  for (const labelMatch of text.matchAll(SALE_DATE_LABEL_PATTERN)) {
    const labelIndex = labelMatch.index ?? 0;
    const clause = labeledClauseAfterLabel(text, labelIndex + labelMatch[0].length);
    const dateMatches = [...clause.text.matchAll(DATE_TOKEN_GLOBAL_PATTERN)];
    if (!dateMatches.length) continue;
    if (dateMatches.length !== 1) return [];
    const dateMatch = dateMatches[0];
    if (!dateMatch?.[0]) return [];
    if (containsUncertainQualifier(clause.text)) return [];
    const value = parseFrenchDate(dateMatch[0]);
    if (!value) return [];
    observations.push({
      value,
      index: clause.start + (dateMatch.index ?? 0),
    });
  }
  return observations;
}

function extractLabeledStartingPrices(text: string): LabeledStartingPriceObservation[] {
  const observations: LabeledStartingPriceObservation[] = [];
  for (const labelMatch of text.matchAll(STARTING_PRICE_LABEL_PATTERN)) {
    const labelIndex = labelMatch.index ?? 0;
    const clause = labeledClauseAfterLabel(text, labelIndex + labelMatch[0].length);
    const moneyMatches = [...clause.text.matchAll(MONEY_TOKEN_PATTERN)];
    if (moneyMatches.length !== 1) continue;
    const moneyMatch = moneyMatches[0];
    if (!moneyMatch?.[1]) continue;
    if (containsUncertainQualifier(clause.text)) return [];
    const value = parseFrenchMoney(moneyMatch[1], moneyMatch[2]);
    if (value == null || value <= 0 || value > 1_000_000_000) return [];
    observations.push({
      value,
      index: clause.start + (moneyMatch.index ?? 0),
    });
  }
  return observations;
}

function labeledClauseAfterLabel(text: string, start: number): { text: string; start: number } {
  const source = text.slice(start, Math.min(text.length, start + 100));
  const nextLabel = NEXT_INFORMATION_LABEL_PATTERN.exec(source);
  let end = nextLabel?.index ?? source.length;
  for (let index = 0; index < end; index++) {
    const character = source[index];
    if (
      character === "\n" ||
      character === "\r" ||
      character === ";" ||
      character === "!" ||
      character === "?"
    ) {
      end = index;
      break;
    }
    if (character === "." && !(isDigit(source[index - 1]) && isDigit(source[index + 1]))) {
      end = index;
      break;
    }
  }
  return { text: source.slice(0, end), start };
}

function isDigit(value: string | undefined): boolean {
  return value != null && value >= "0" && value <= "9";
}

function containsUncertainQualifier(value: string): boolean {
  return /(?<![\p{L}\p{N}])(?:pas|aucun[e]?|inconnu[e]?|non\s+communiqu[ée]e?|non\s+disponible|indisponible|à\s+confirmer|a\s+confirmer|à\s+d[ée]finir|a\s+definir|sous\s+r[ée]serve|report[ée]e?|en\s+attente)(?![\p{L}\p{N}])/iu.test(
    value,
  );
}

function hasExplicitUncertainty(value: string): boolean {
  return /(?<![\p{L}\p{N}])(?:à\s+confirmer|a\s+confirmer|à\s+d[ée]finir|a\s+definir|inconnu[e]?|incertain[e]?|non\s+communiqu[ée]e?|pas\s+communiqu[ée]e?|non\s+disponible|indisponible|sous\s+r[ée]serve|en\s+attente)(?![\p{L}\p{N}])/iu.test(
    value,
  );
}

const AMBIGUOUS_CORRECTION_PATTERN =
  /(?<![\p{L}\p{N}])(?:correction|corrig(?:é|ée|és|ées)|rectification|rectifi(?:é|ée|és|ées)|erratum|erreur|au\s+lieu\s+de|et\s+non)(?![\p{L}\p{N}])/iu;

function hasAmbiguousCorrectionNear(text: string, index: number): boolean {
  const start = Math.max(0, index - 120);
  const end = Math.min(text.length, index + 120);
  return AMBIGUOUS_CORRECTION_PATTERN.test(text.slice(start, end));
}

function hasNegatedValueNear(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 70), index);
  const after = text.slice(index, Math.min(text.length, index + 70));
  return (
    /(?:n['’]est|n['’]était|ne\s+\w+|pas|sans|non)\s+[^.!?\n]{0,35}$/iu.test(before) ||
    /^\s*(?:pas|non)\b/iu.test(after)
  );
}

function parseFrenchDate(value: string): string | null {
  const normalized = value
    .toLocaleLowerCase("fr-FR")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  let day: number;
  let month: number;
  let year: number;
  const numeric = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(normalized);
  const iso = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(normalized);
  const words = new RegExp(`^(\\d{1,2})\\s+(${FRENCH_MONTH_PATTERN})\\s+(\\d{4})$`, "iu").exec(
    normalized,
  );
  if (numeric?.[1] && numeric[2] && numeric[3]) {
    day = Number(numeric[1]);
    month = Number(numeric[2]);
    year = Number(numeric[3]);
  } else if (iso?.[1] && iso[2] && iso[3]) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
  } else if (words?.[1] && words[2] && words[3]) {
    day = Number(words[1]);
    month = frenchMonthNumber(words[2]);
    year = Number(words[3]);
  } else {
    return null;
  }
  if (!Number.isInteger(day) || !Number.isInteger(month) || !Number.isInteger(year)) return null;
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (
    candidate.getUTCFullYear() !== year ||
    candidate.getUTCMonth() !== month - 1 ||
    candidate.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year.toString().padStart(4, "0")}-${month.toString().padStart(2, "0")}-${day
    .toString()
    .padStart(2, "0")}`;
}

function frenchMonthNumber(value: string): number {
  const normalized = value.toLocaleLowerCase("fr-FR").replace(/[.]/g, "");
  const months: Record<string, number> = {
    janvier: 1,
    janv: 1,
    février: 2,
    fevrier: 2,
    févr: 2,
    fevr: 2,
    mars: 3,
    avril: 4,
    avr: 4,
    mai: 5,
    juin: 6,
    juillet: 7,
    juil: 7,
    août: 8,
    aout: 8,
    septembre: 9,
    sept: 9,
    octobre: 10,
    oct: 10,
    novembre: 11,
    nov: 11,
    décembre: 12,
    decembre: 12,
    déc: 12,
    dec: 12,
  };
  return months[normalized] ?? 0;
}

function parseFrenchMoney(value: string, multiplier: string | undefined): number | null {
  const compact = value.replace(/[ \u00a0]/g, "");
  let parsed: number;
  const separatorCount = (compact.match(/[.,]/g) ?? []).length;
  if (separatorCount > 1) {
    parsed = Number(compact.replace(/[.,]/g, ""));
  } else if (/[.,]/.test(compact)) {
    const separator = compact.includes(",") ? "," : ".";
    const [whole = "", fraction = ""] = compact.split(separator);
    parsed =
      fraction.length === 3 ? Number(`${whole}${fraction}`) : Number(compact.replace(",", "."));
  } else {
    parsed = Number(compact);
  }
  if (!Number.isFinite(parsed)) return null;
  const normalizedMultiplier = multiplier?.toLocaleLowerCase("fr-FR");
  if (normalizedMultiplier === "k") parsed *= 1_000;
  if (normalizedMultiplier === "m") parsed *= 1_000_000;
  return Number.isFinite(parsed) ? parsed : null;
}

function formatFrenchDate(value: string): string {
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}
