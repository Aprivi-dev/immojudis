import "server-only";
import { ANSWER_MARKER_RE } from "@/lib/information-agent-inbound/answer-marker";
import {
  excerptAround,
  normalizeWhitespace,
  replyTextForExtraction,
  replyTextWithSignature,
} from "@/lib/information-agent-inbound/text";
import { normalizeComparableText } from "@/lib/normalize-comparable-text";
import { parisDateKeyOrNull } from "@/lib/paris-time";
import { unicodeWordBoundaries } from "@/lib/information-agent-inbound/unicode-boundaries";
import { readVisitAnnouncement } from "@/lib/information-agent-inbound/visit-announcement";
import { orientationVerdict } from "@/lib/information-agent-inbound/orientation-hearing";
import { reviewStatement } from "@/lib/information-agent-inbound/review-signals";
import { factConflictFlags } from "@/lib/fact-reliability";
import { INFORMATION_AGENT_QUESTIONS } from "@/lib/information-agent-questions";
import type { ReviewReason } from "@/lib/information-agent-review-reasons";
import { isBuiltSurfaceInBounds, SURFACE_NUMBER, surfaceNumberAt } from "@/lib/surface-in-text";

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
const FREE_OF_OCCUPANCY_NOUNS = [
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
  /** `slots` : dates de visite annoncées sans ambiguïté (`readVisitAnnouncement`), absentes sinon. */
  proposedValue: { value: number | string; unit?: string; slots?: string[] };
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
    const reasons = [...new Set([...(fact.reviewReasons ?? []), ...review.reasons])];
    const reviewed = reasons.length ? { ...fact, reviewReasons: reasons } : fact;
    FACT_SOURCE_ANCHORS.set(reviewed, { text, start: anchor[0], end: anchor[1] });
    kept.push(reviewed);
  }
  return kept;
}

/**
 * `bodyText` : le corps entier, que cette fonction coupe elle-même ; une visite est aussi jugée sur ce qui suit la signature.
 * `receivedAt` : réception du message, nulle si inconnue ; une date de vente antérieure n'est pas lue.
 */
export function extractInformationAgentFacts(
  bodyText: string,
  receivedAt: string | null,
): ExtractedInformationAgentFact[] {
  const reply = replyTextForExtraction(bodyText).replace(/\u00a0/g, " ");
  // Les repères de question ne sont pas des mots du professionnel : blanchis, à longueur égale.
  const withoutMarkers = (text: string) =>
    text.replace(ANSWER_MARKER_RE, (marker) => " ".repeat(marker.length));
  const normalized = withoutMarkers(reply);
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

  const roomsMatches = roomsMentions(normalized, reply);
  const roomValues = new Set(roomsMatches.map((match) => match.value));
  const roomsMatch = roomValues.size === 1 ? roomsMatches[0] : undefined;
  if (roomsMatch) {
    const { value } = roomsMatch;
    if (value >= 1 && value <= 100 && !hasAmbiguousCorrectionNear(normalized, roomsMatch.index)) {
      facts.push(
        {
          factKey: "rooms_count",
          proposedValue: { value },
          displayValue: `${value} pièce${value > 1 ? "s" : ""}`,
          evidenceExcerpt: excerptAround(normalized, roomsMatch.index),
          confidence: 0.86,
        },
        [roomsMatch.index, roomsMatch.index + roomsMatch.length],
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
    // « Les lieux sont libres », « le bien est actuellement occupé par… », « vendu loué ».
    ...(
      [
        [String.raw`libres?(?![\p{L}\p{N}])${notOccupancyFree}`, "vacant", "Bien libre"],
        [String.raw`lou[ée]e?s?(?![\p{L}\p{N}])`, "rented", "Bien loué"],
        [
          String.raw`occup[ée]e?s?(?![\p{L}\p{N}])(?!\s+par\s+(?:un|une|des|le|la|les|son|ses)\s+locataires?)`,
          "occupied",
          "Bien occupé",
        ],
      ] as const
    ).map(([state, value, label]): [RegExp, string, string] => [
      new RegExp(String.raw`${OCCUPIED_PLACE}${state}`, "iu"),
      value,
      label,
    ]),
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

  // Réponse d'un mot, qui n'a de sens que sous sa question.
  const bareOccupancy = occupancyMatches.length ? null : occupancyUnderItsQuestion(reply);
  if (bareOccupancy) {
    const { value, label, index, length } = bareOccupancy;
    facts.push(
      {
        factKey: "occupancy_status",
        proposedValue: { value },
        displayValue: label,
        evidenceExcerpt: excerptAround(reply, index),
        confidence: 0.82,
      },
      [index, index + length],
    );
  }

  const visitObservation = extractVisitObservation(normalized);
  if (visitObservation) {
    const { index, end } = visitObservation;
    const belowReply = withoutMarkers(replyTextWithSignature(bodyText).slice(reply.length));
    const slots = readVisitAnnouncement(normalized, [index, end], belowReply, receivedAt);
    facts.push(
      {
        factKey: "visit_information",
        proposedValue: { value: visitObservation.value, ...(slots ? { slots } : {}) },
        displayValue: visitObservation.value,
        evidenceExcerpt: visitObservation.evidenceExcerpt,
        confidence: 0.72,
      },
      [index, index + 1],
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

  const saleDateObservations = extractLabeledSaleDates(normalized, parisDateKeyOrNull(receivedAt));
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
            ...(saleDateObservations.some((date) => date.orientationNearby)
              ? { reviewReasons: ["orientation_hearing_nearby" as const] }
              : {}),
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

/**
 * Réponse du formulaire à choix fermés (`quickAnswersNote`) : les choix cochés, une ligne vide, puis la précision. Quand
 * les deux donnent des valeurs différentes pour un même champ, les deux sont proposées avec ce motif de relecture ;
 * lues ensemble, l'une écarterait l'autre sans le dire.
 */
export function extractQuickAnswerFacts(
  note: string,
  receivedAt: string | null,
): ExtractedInformationAgentFact[] {
  const [choices = "", ...precision] = note.split("\n\n");
  const ticked = extractInformationAgentFacts(choices, receivedAt);
  const written = extractInformationAgentFacts(precision.join("\n\n"), receivedAt);
  const disagrees = (fact: ExtractedInformationAgentFact, others: typeof ticked) =>
    others.some(
      (other) =>
        other.factKey === fact.factKey && other.proposedValue.value !== fact.proposedValue.value,
    );
  const contradictory = [
    ...ticked.filter((fact) => disagrees(fact, written)),
    ...written.filter((fact) => disagrees(fact, ticked)),
  ];
  for (const fact of contradictory) {
    fact.reviewReasons = [...(fact.reviewReasons ?? []), "contradictory_answer"];
  }
  const keys = new Set(contradictory.map((fact) => fact.factKey));
  return [
    ...extractInformationAgentFacts(note, receivedAt).filter((fact) => !keys.has(fact.factKey)),
    ...contradictory,
  ];
}

/** « Les lieux sont », « le bien est actuellement », « vendu » : l'état suit immédiatement. */
const OCCUPIED_PLACE = String.raw`(?:\b(?:bien|logement|maison|appartement|lieux|locaux|local|immeuble|studio|villa|pavillon|lot)\s+(?:est|sont)\s+(?:(?:actuellement|toujours|bien|[àa]\s+ce\s+jour|[àa]\s+pr[ée]sent)\s+)?|\bvendue?s?\s+)`;

const OCCUPANCY_QUESTION = INFORMATION_AGENT_QUESTIONS.occupancy.label;
const BARE_OCCUPANCY_RE =
  /^[\s>]*(?:[-•*–—][ \t]*)?(?:occupation[ \t]*[:=][ \t]*)?(?:(?:oui|r[ée]ponse)[ \t]*[,:][ \t]*)?(?:(?:(?:le[ \t]+)?bien|il|c['’]est)[ \t]+)?(?:est[ \t]+)?(libre|vacant|inoccup[ée]|occup[ée]|lou[ée])(?:[ \t]+(?:[àa][ \t]+ce[ \t]+jour|actuellement|de[ \t]+toute[ \t]+occupation))?[ \t]*(?:[.!]|\n|$)/iu;
const LABELLED_OCCUPANCY_RE =
  /(?:^|\n)[ \t]*(?:[-•*–—][ \t]*|\d{1,2}[.)][ \t]*)?(?=occupation[ \t]*[:=])/iu;

/** « Occupé. » juste sous notre question sur l'occupation, ou après l'étiquette « Occupation : ». */
function occupancyUnderItsQuestion(
  reply: string,
): { value: string; label: string; index: number; length: number } | null {
  const starts = [...reply.matchAll(ANSWER_MARKER_RE)]
    .filter((marker) => marker[1] === OCCUPANCY_QUESTION)
    .map((marker) => marker.index + marker[0].length);
  const labelled = LABELLED_OCCUPANCY_RE.exec(reply);
  if (labelled) starts.push(labelled.index + labelled[0].length);
  const states = starts.flatMap((start) => {
    const match = BARE_OCCUPANCY_RE.exec(reply.slice(start, start + 200));
    const state = match?.[1];
    return state
      ? [{ state, index: start + match[0].toLowerCase().lastIndexOf(state.toLowerCase()) }]
      : [];
  });
  const read = states.map(({ state, index }) => {
    const [value, label] = /^lou/iu.test(state)
      ? ["rented", "Bien loué"]
      : /^occup/iu.test(state)
        ? ["occupied", "Bien occupé"]
        : ["vacant", "Bien libre"];
    return { value: value!, label: label!, index, length: state.length };
  });
  return new Set(read.map((item) => item.value)).size === 1 ? read[0]! : null;
}

/** « 3 pièces jointes », « 2 pièces du dossier » : des documents, pas des pièces du logement. */
const NOT_ROOMS = String.raw`(?!\s+(?:jointes?|justificatives?|annexes?|demand[ée]es|compl[ée]mentaires|d['’]identit[ée]|d['’](?:eau|accueil)|du\s+dossier|de\s+(?:la\s+)?proc[ée]dure|[àa]\s+conviction|n[ée]cessaires|requises|transmises|envoy[ée]es))`;
const ROOM_WORDS = ["deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix"];
const ROOMS_IN_DIGITS_RE = new RegExp(
  String.raw`(?<!\d)(\d{1,2})(?!\d)\s+pi[eè]ces?\b${NOT_ROOMS}`,
  "gi",
);
/** En lettres, seulement quand la phrase décrit le bien : « trois pièces » seul peut désigner des documents. */
const ROOMS_IN_WORDS_RE = new RegExp(
  String.raw`(?<=(?<!\p{L})(?:appartement|logement|maison|villa|pavillon|bien|type|compos\p{L}*|compt\p{L}*|compren\p{L}*|comport\p{L}*)(?!\p{L})[^.!?;\n]{0,40}?(?<!\p{L}))(${ROOM_WORDS.join("|")})\s+pi[eè]ces?(?!\p{L})${NOT_ROOMS}`,
  "giu",
);
/** Pièces d'un dossier ou d'un envoi, ou locaux du cabinet, nommés avant dans la phrase. */
const DOCUMENTS_BEFORE_RE =
  /(?<!\p{L})(?:dossiers?|liasse|envoi\p{L}*|envoy\p{L}*|adress(?:e|ons|ez)|joins|joignons|transme\p{L}*|communiqu\p{L}*|trouver\p{L}*|cabinet|bureaux?\s+secondaires?)(?!\p{L})[^.!?;\n]*$/iu;
/** « trois pièces : le bail, le DPE et le plan ». */
const DOCUMENTS_AFTER_RE =
  /^\s*:\s*(?:une?|les?|la|l['’])\s*(?:bail|baux|dpe|plan|pv|proc[èe]s|cahier|dossier|jugement|acte|diagnostic|annonce)/iu;

const HOUSING = String.raw`(?:appartement|logement|studio|duplex|triplex|maison|villa|pavillon|bien)`;
/** « T3 », « F3 », « type 3 » : un type de logement, mais aussi un tramway, un bâtiment, une chaudière, une toque. */
const ROOMS_TYPE_RE =
  /(?<![\p{L}\p{N}.])(?:[TF]\s?|[Tt]ype\s+[TF]?)([1-9])(?![\p{L}\p{N}])(?![.,-]\d)(?!\s+\d)/gu;
/** Le logement est nommé juste avant : « appartement T3 », « le bien est un T3 », « maison de type 4 ». */
const HOUSING_JUST_BEFORE_RE = new RegExp(
  String.raw`(?:(?<!\p{L})${HOUSING}s?(?:\s*[:,(–-])?(?:\s+(?:est|de|du|un|une|en))*|(?<!\p{L})(?:il\s+s['’]agit\s+d['’]|c['’]est\s+)une?)\s*$`,
  "iu",
);

function sentenceStart(text: string, index: number): number {
  return index - (/[^.!?;\n]*$/u.exec(text.slice(0, index))?.[0].length ?? 0);
}

/**
 * La ligne décrit plusieurs biens (« 2 lots de 3 pièces ») ou des pièces réunies ou divisées (« 5 pièces, réunies en
 * 3 ») : aucun nombre de pièces n'est celui du bien.
 */
const SEVERAL_HOMES_RE =
  /(?<!\p{L})(?:(?:\d{1,3}|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|plusieurs|les)\s+lots(?!\s+de\s+copropri)|appartements|logements|maisons|studios|chacune?|chaque|pi[èe]ces?[^\n]*?(?:r[ée]uni|regroup|fusionn|divis|transform|converti|ramen)\p{L}*\s+(?:en|[àa])\s+(?:\d|deux|trois|quatre|cinq|six|sept|huit|neuf|dix))(?!\p{L})/iu;

function lineAt(text: string, index: number): string {
  const end = text.indexOf("\n", index);
  return text.slice(text.lastIndexOf("\n", index) + 1, end < 0 ? text.length : end);
}

function roomsMentions(text: string, reply: string): RoomsMention[] {
  const mentions = (pattern: RegExp, read: (raw: string) => number): RoomsMention[] =>
    [...text.matchAll(pattern)].map((match) => ({
      value: read(match[1]!),
      index: match.index + match[0].indexOf(match[1]!),
      length: match[1]!.length,
      from: match.index,
    }));
  const counted = [
    ...mentions(ROOMS_IN_DIGITS_RE, Number),
    ...mentions(ROOMS_IN_WORDS_RE, (word) => ROOM_WORDS.indexOf(word.toLowerCase()) + 2),
  ].filter(
    ({ from, index }) =>
      !SEVERAL_HOMES_RE.test(lineAt(text, from)) &&
      !DOCUMENTS_BEFORE_RE.test(text.slice(sentenceStart(text, from), from)) &&
      !DOCUMENTS_AFTER_RE.test(text.slice(index).replace(/^\S+\s+pi[eè]ces?/iu, "")),
  );
  const types = mentions(ROOMS_TYPE_RE, Number).filter(
    ({ from }) => !SEVERAL_HOMES_RE.test(lineAt(text, from)),
  );
  const housingTypes = types.filter(
    ({ from, value }) =>
      (HOUSING_JUST_BEFORE_RE.test(text.slice(sentenceStart(text, from), from)) ||
        answersQuestion(reply, from, INFORMATION_AGENT_QUESTIONS.composition.label)) &&
      // « un T3 transformé en T4 » : rien à choisir.
      !types.some(
        (other) =>
          other.value !== value && sentenceStart(text, other.from) === sentenceStart(text, from),
      ),
  );
  return [...counted, ...housingTypes];
}

type RoomsMention = { value: number; index: number; length: number; from: number };

/** Ce qui est écrit à `index` ouvre-t-il la réponse posée juste sous cette question ? */
function answersQuestion(reply: string, index: number, question: string): boolean {
  return [...reply.matchAll(ANSWER_MARKER_RE)].some(
    (marker) =>
      marker[1] === question &&
      /^[\s>•*–—-]*$/u.test(reply.slice(marker.index + marker[0].length, index)),
  );
}

/** « m² », « m2 », « mètres carrés ». */
const SQUARE_METRES = String.raw`(?:m(?:²|2)|m[èe]tres?\s+carr[ée]s?)`;

type SurfaceObservation = { value: number; index: number; label: string | null };

/** Début du nombre dans une correspondance dont l'étiquette ne contient aucun chiffre. */
function numberStart(match: RegExpMatchArray): number {
  return (match.index ?? 0) + Math.max(0, (match[0] ?? "").search(/\d/u));
}

const CARREZ_AFTER_PATTERN = new RegExp(
  String.raw`(?<![\d.,])(${SURFACE_NUMBER})\s*${SQUARE_METRES}[\s,(]{1,3}(?:(?:en|de)\s+)?(?:(?:surface|superficie|loi)\s+)*carrez(?![\p{L}\p{N}])`,
  "giu",
);

function extractSurfaceObservation(text: string): SurfaceObservation | null {
  const labelledPattern = new RegExp(
    String.raw`\b(surface(?:\s+(?:habitable|carrez|privative|utile|totale|au\s+sol))?)[^\d]{0,45}(${SURFACE_NUMBER})\s*${SQUARE_METRES}(?![\p{L}\p{N}])`,
    "giu",
  );
  const genericPattern = new RegExp(
    String.raw`(?<![\d.,])(${SURFACE_NUMBER})\s*${SQUARE_METRES}(?![\p{L}\p{N}])`,
    "giu",
  );
  const labelled: SurfaceObservation[] = [];
  // « 62,40 m² loi Carrez », « 62,40 m² Carrez » : l'étiquette suit la valeur.
  for (const match of text.matchAll(CARREZ_AFTER_PATTERN)) {
    const value = surfaceNumberAt(text, match.index, match[1] ?? "");
    if (isBuiltSurfaceInBounds(value) && !isAnnexSurfaceContext(text, match.index)) {
      labelled.push({ value, index: match.index, label: "surface Carrez" });
    }
  }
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
    if (isBuiltSurfaceInBounds(value)) {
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
      !isBuiltSurfaceInBounds(value) ||
      isLandSurfaceContext(text, index) ||
      isAnnexSurfaceContext(text, index) ||
      hasExplicitUncertainty(
        text.slice(
          Math.max(0, index - 70),
          Math.min(text.length, index + (match[0]?.length ?? 0) + 70),
        ),
      ) ||
      labelled.some(
        (observation) =>
          observation.index === index && !/^surface carrez$/iu.test(observation.label ?? ""),
      )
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

const BUILDING_ON_THE_LAND_RE =
  /(?<!\p{L})(?:avec|une?|supportant|comprenant)\s[^\d]*(?:maison|villa|pavillon|appartement|logement|immeuble|b[âa]timent|habitation|construction|hangar|grange)/iu;

function extractLandSurfaceObservation(text: string): { value: number; index: number } | null {
  const pattern = new RegExp(
    String.raw`\b(?:surface\s+(?:du|de\s+la)\s+terrain|terrain|parcelle|contenance)[^\d?\n]{0,60}(${SURFACE_NUMBER})\s*${SQUARE_METRES}(?![\p{L}\p{N}])`,
    "giu",
  );
  const observations: Array<{ value: number; index: number }> = [];
  const carrez = new Set([...text.matchAll(CARREZ_AFTER_PATTERN)].map((match) => match.index));
  for (const match of text.matchAll(pattern)) {
    // « … la surface Carrez… 62 m² », « 62 m² Carrez » : la surface du bien, jamais celle du terrain.
    if (/carrez|habitable/iu.test(match[0]) || carrez.has(numberStart(match))) continue;
    // « Le terrain attenant, avec une maison de 84 m² » : la surface de la maison.
    if (BUILDING_ON_THE_LAND_RE.test(match[0])) continue;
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

/** `index` et `end` : place de la phrase de visite dans le texte lu. */
type VisitObservation = { value: string; evidenceExcerpt: string; index: number; end: number };

function extractVisitObservation(text: string): VisitObservation | null {
  const pattern = /\bvisites?\b/giu;
  const observations: VisitObservation[] = [];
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
      evidenceExcerpt: excerptAround(text, start),
      index: start,
      end: start + end,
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

const ENERGY_CLASS_PATTERN =
  /(?<![\p{L}\p{N}])(?:DPE|(?<!(?:GES|climat)[\s:,-]{1,3})classe(?:\s+(?:[ée]nerg(?:ie|[ée]tique)))?|[ée]tiquette\s+[ée]nergie)\s*[:-]?\s*([A-G])(?![\p{L}\p{N}'’])/giu;
const CLIMATE_CLASS_PATTERN =
  /(?<![\p{L}\p{N}])(?:GES|classe\s+climat)[\s:,-]{1,3}(?:classe\s+)?([A-G])(?![\p{L}\p{N}'’])/giu;

/** « DPE A VENIR », « DPE A REFAIRE » : la préposition, pas la classe A. */
const CAPITALISED_PREPOSITION_RE = /^\s+(?!(?:GES|CLASSE|CLIMAT|DPE|ET)(?!\p{L}))\p{Lu}{3,}/u;
/** « plomb classe B » : le résultat d'un autre diagnostic. */
const OTHER_DIAGNOSTIC_BEFORE_RE =
  /(?<!\p{L})(?:amiante|plomb|termites?|[ée]lectri\p{L}*|gaz|assainissement|erp|m[ée]rule)(?!\p{L})[^,;]*$/iu;

/** Classes lues, en majuscule seulement : « le DPE a été réalisé » ne dit pas « A ». */
function diagnosticClasses(segment: string, pattern: RegExp): Set<string> {
  return new Set(
    [...segment.matchAll(pattern)]
      .filter(
        (match) =>
          /[A-G]/.test(match[1]!) &&
          !CAPITALISED_PREPOSITION_RE.test(segment.slice(match.index + match[0].length)) &&
          !OTHER_DIAGNOSTIC_BEFORE_RE.test(segment.slice(0, match.index)),
      )
      .map((match) => match[1]!),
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
    const dpeClasses = diagnosticClasses(segment, ENERGY_CLASS_PATTERN);
    const gesClasses = diagnosticClasses(segment, CLIMATE_CLASS_PATTERN);
    // Deux classes différentes (« passé de F à E ») : rien à choisir.
    if (dpeClasses.size > 1 || gesClasses.size > 1) continue;
    const [dpe] = dpeClasses;
    const [ges] = gesClasses;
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

/** Signaux posés par la collecte quand les sources se contredisent sur l'occupation (mêmes codes côté Python). */
export const CONTRADICTION_FLAGS = factConflictFlags("occupancy_status");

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
    quality_flags?: unknown;
  },
): boolean {
  const value = fact.proposedValue.value;
  switch (fact.factKey) {
    case "surface_m2": {
      const existing = sale.app_surface_m2 ?? sale.surface_m2;
      return existing != null && Math.abs(existing - Number(value)) > 0.5;
    }
    case "rooms_count":
      return sale.rooms_count != null && sale.rooms_count !== Number(value);
    case "land_surface_m2":
      return sale.land_surface_m2 != null && Math.abs(sale.land_surface_m2 - Number(value)) > 0.5;
    case "occupancy_status":
      // « unknown » est une case vide, sauf quand il vient de sources qui se contredisent : une personne relit.
      return sale.occupancy_status === "unknown"
        ? CONTRADICTION_FLAGS.some(
            (flag) => Array.isArray(sale.quality_flags) && sale.quality_flags.includes(flag),
          )
        : sale.occupancy_status != null && sale.occupancy_status !== value;
    case "sale_date":
      return sale.sale_date != null && parisDateKeyOrNull(sale.sale_date) !== String(value);
    case "property_type":
      return (
        sale.property_type != null &&
        sale.property_type !== "unknown" &&
        sale.property_type !== String(value)
      );
    case "address":
      return (
        sale.address != null &&
        normalizeComparableText(sale.address) !== normalizeComparableText(String(value))
      );
    case "visit_information":
    case "energy_diagnostics":
      return false;
    case "starting_price_eur":
      return (
        sale.starting_price_eur != null && Math.abs(sale.starting_price_eur - Number(value)) > 0.01
      );
  }
}

type LabeledSaleDateObservation = { value: string; index: number; orientationNearby: boolean };
type LabeledStartingPriceObservation = { value: number; index: number };

const SALE_DATE_LABEL_PATTERN =
  /(?:date\s+(?:de\s+la\s+|de\s+)?vente|date\s+(?:d['’]|de\s+l['’]\s*)adjudication|date\s+(?:d['’]|de\s+l['’]\s*)audience|audience\s+d['’]adjudication|(?:adjudication|vente)\s+(?:prévue|prevue|aura\s+lieu|se\s+tiendra))\b/giu;
const FRENCH_MONTH_PATTERN =
  "(?:janv(?:ier)?|févr(?:ier)?|fevr(?:ier)?|mars|avr(?:il)?|mai|juin|juil(?:let)?|ao[uû]t|sept?(?:embre)?|oct(?:obre)?|nov(?:embre)?|déc(?:embre)?|dec(?:embre)?)";
const DATE_TOKEN_PATTERN = new RegExp(
  `(?<!\\d)(?:\\d{1,2}[/.\\-]\\d{1,2}[/.\\-]\\d{4}|\\d{4}[/.\\-]\\d{1,2}[/.\\-]\\d{1,2}|(?:1er|\\d{1,2})\\s+${FRENCH_MONTH_PATTERN}\\s+\\d{4})(?!\\d)`,
  "iu",
);
const DATE_TOKEN_GLOBAL_PATTERN = new RegExp(DATE_TOKEN_PATTERN.source, "giu");
const STARTING_PRICE_LABEL_PATTERN =
  /(?:mise\s+[àa]\s+prix|(?<![\p{L}\p{N}])M\.?A\.?P|prix\s+(?:de\s+)?(?:départ|depart|initial|d['’]ouverture|ouverture))\b/giu;
const NEXT_INFORMATION_LABEL_PATTERN = new RegExp(
  `(?:${SALE_DATE_LABEL_PATTERN.source}|${STARTING_PRICE_LABEL_PATTERN.source})`,
  "iu",
);
const MONEY_TOKEN_PATTERN = new RegExp(
  "(?<![\\d.,])((?:\\d{1,3}(?:[ .\\u00a0]\\d{3})+(?:[.,]\\d{1,2})?|\\d{4,10}|\\d{1,3}(?:[.,]\\d{1,2})?))(?:\\s*(k|m))?\\s*(?:€|euros?|eur)(?![\\p{L}\\p{N}])",
  "giu",
);

function extractLabeledSaleDates(
  text: string,
  receptionDay: string | null,
): LabeledSaleDateObservation[] {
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
    const index = clause.start + dateMatch.index;
    const verdict = orientationVerdict(text, index, index + dateMatch[0].length);
    if (verdict === "orientation") continue;
    const value = parseFrenchDate(dateMatch[0]);
    if (!value) return [];
    // Une date passée raconte la procédure : écartée avant la recherche de valeurs contraires.
    if (receptionDay && value < receptionDay) continue;
    observations.push({ value, index, orientationNearby: verdict === "doubt" });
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
  const words = new RegExp(
    `^(\\d{1,2})(?:er)?\\s+(${FRENCH_MONTH_PATTERN})\\s+(\\d{4})$`,
    "iu",
  ).exec(normalized);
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
