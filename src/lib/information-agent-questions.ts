import { getKeyFactReliabilities, type FactReliabilityMap } from "@/lib/fact-reliability";
import {
  buildInformationAgentInventory,
  type InformationAgentInventory,
  type InformationAgentInventoryItem,
  type InformationAgentInventoryKey,
  type InformationAgentInventorySale,
  type InformationAgentMissingDocument,
} from "@/lib/information-agent-inventory";

/**
 * Questions posées au professionnel, écarts d'information détectés sur une fiche et leur ordre de
 * priorité. Module pur (aucun accès réseau ni base), réexporté par `information-agent.ts`.
 */

export const INFORMATION_AGENT_QUESTIONS = {
  sale_date: {
    label: "Date de vente",
    question:
      "Pouvez-vous confirmer la date, l’heure et le lieu de la vente de ce lot, ainsi que tout report ou changement annoncé ?",
  },
  starting_price_eur: {
    label: "Mise à prix",
    question:
      "Pouvez-vous confirmer la mise à prix applicable à ce lot et nous signaler toute correction publiée ?",
  },
  documents: {
    label: "Pièces du dossier",
    // Où les consulter, pas une transmission (juridique-rgpd du 14/11/2026, J15) : la question ne nomme pas le
    // procès-verbal descriptif, qui nomme les occupants.
    question:
      "Où et comment le cahier des conditions de vente et ses annexes, dont les diagnostics, peuvent-ils être consultés (lieu, horaires ou lien de consultation), et à quelle date ou dans quelle version ?",
  },
  photos: {
    label: "Photos complémentaires",
    question: "Des photos du bien sont-elles consultables, et où ?",
  },
  visit: {
    label: "Visites",
    question:
      "Quelles sont les prochaines dates de visite, les modalités d’inscription et le contact à utiliser pour confirmer sa venue ?",
  },
  occupancy: {
    label: "Occupation",
    // Ni qui occupe ni le loyer : la fiche ne dit que libre, occupé ou loué (juridique-rgpd du 14/11/2026).
    question: "Selon le cahier des conditions de vente, le bien est-il libre, occupé ou loué ?",
  },
  surface: {
    label: "Surface",
    question:
      "Pouvez-vous confirmer séparément la surface habitable, la surface Carrez et, le cas échéant, la surface du terrain ?",
  },
  diagnostics: {
    label: "Diagnostics",
    question:
      "Les diagnostics techniques, notamment le DPE, sont-ils disponibles dans une version à jour ? Merci d’indiquer leur date et les classes connues.",
  },
  composition: {
    label: "Composition",
    question:
      "Pouvez-vous confirmer la composition du bien, le nombre de pièces et les éventuelles annexes en distinguant celles incluses dans le lot ?",
  },
  sale_terms: {
    label: "Modalités de vente",
    // Une question, pas un rappel de la procédure à l'avocat qui la conduit (C14 du 14/11/2026).
    question:
      "Pouvez-vous confirmer le montant et la forme de la garantie à remettre pour enchérir, les frais annoncés et le délai de paiement du prix ?",
  },
  cadastre: {
    label: "Références cadastrales",
    question:
      "Pouvez-vous nous indiquer les références cadastrales du bien (section et numéro de parcelle) ?",
  },
} as const;

export type InformationAgentQuestionKey = keyof typeof INFORMATION_AGENT_QUESTIONS;

export type InformationAgentGap = {
  key: InformationAgentQuestionKey;
  label: string;
  reason: string;
  /** Ordre de « Mes questions pour l'avocat » ; l'agent suit `INFORMATION_AGENT_ASKABLE_QUESTION_KEYS`. */
  priority: number;
  /** A gap that can change the safety or feasibility of a bid. */
  blocking: boolean;
  /** Des sources se contredisent sur la date ou la mise à prix : la fiche ne peut pas être exacte sans réponse. */
  contradictory: boolean;
};

const QUESTION_PRIORITY: Record<InformationAgentQuestionKey, { score: number; blocking: boolean }> =
  {
    sale_date: { score: 96, blocking: true },
    starting_price_eur: { score: 92, blocking: true },
    documents: { score: 100, blocking: true },
    sale_terms: { score: 94, blocking: true },
    visit: { score: 88, blocking: true },
    occupancy: { score: 82, blocking: true },
    surface: { score: 72, blocking: false },
    diagnostics: { score: 70, blocking: false },
    composition: { score: 64, blocking: false },
    cadastre: { score: 56, blocking: false },
    photos: { score: 48, blocking: false },
  };

/** Questions d'une même demande, choisies par l'agent ou par l'administrateur : au-delà, on ne répond plus. */
export const MAX_QUESTIONS_PER_REQUEST = 2;

/**
 * Ce que l'agent peut demander, dans l'ordre utile à l'acheteur. Une question n'y figure que si sa réponse peut
 * paraître sur la fiche (champ de la vente, ou information relue puis affichée) : photos, références cadastrales et
 * modalités de vente n'y aboutissent pas.
 */
export const INFORMATION_AGENT_ASKABLE_QUESTION_KEYS = [
  "surface",
  "occupancy",
  "documents",
  "visit",
  "diagnostics",
  "starting_price_eur",
  "sale_date",
  "composition",
] as const satisfies readonly InformationAgentQuestionKey[];

export type InformationAgentAskableQuestionKey =
  (typeof INFORMATION_AGENT_ASKABLE_QUESTION_KEYS)[number];

/** Les questions d'une demande tiennent-elles encore dans la règle : deux au plus, dont la réponse peut paraître ? */
export function isAskableQuestionSet(keys: readonly string[]): boolean {
  const askable: readonly string[] = INFORMATION_AGENT_ASKABLE_QUESTION_KEYS;
  return keys.length <= MAX_QUESTIONS_PER_REQUEST && keys.every((key) => askable.includes(key));
}

/**
 * Questions posées quand l'administrateur n'a rien choisi ; vide : rien d'utile à demander. Une date ou une mise à prix
 * contradictoire passe avant tout, puis l'ordre des sujets.
 */
export function selectDefaultInformationAgentQuestionKeys(
  gaps: readonly InformationAgentGap[],
): InformationAgentAskableQuestionKey[] {
  const asked = (contradictory: boolean) =>
    INFORMATION_AGENT_ASKABLE_QUESTION_KEYS.filter((key) =>
      gaps.some((gap) => gap.key === key && gap.contradictory === contradictory),
    );
  return [...asked(true), ...asked(false)].slice(0, MAX_QUESTIONS_PER_REQUEST);
}

export function detectInformationGaps(
  sale: InformationAgentInventorySale,
  facts: FactReliabilityMap = getKeyFactReliabilities(sale),
  inventory: InformationAgentInventory = buildInformationAgentInventory(sale, facts),
): InformationAgentGap[] {
  const gaps: InformationAgentGap[] = [];
  const byKey = new Map(inventory.items.map((entry) => [entry.key, entry]));
  const open = (key: InformationAgentInventoryKey) => {
    const entry = byKey.get(key);
    return entry && (entry.status === "missing" || entry.status === "to_confirm") ? entry : null;
  };

  // Date et lieu partagent une question : la date d'audience (ou limite) et, s'il manque, le lieu.
  const hearing = open("hearing");
  const venue = open("venue");
  const dateOrVenue = hearing ?? venue;
  if (dateOrVenue) {
    addGap(
      gaps,
      "sale_date",
      [hearing?.detail, venue?.detail].filter(Boolean).join(" "),
      criticalPriority("sale_date", dateOrVenue),
      facts.sale_date.status === "conflict",
    );
  }
  const price = open("starting_price");
  if (price) {
    addGap(
      gaps,
      "starting_price_eur",
      price.detail,
      criticalPriority("starting_price_eur", price),
      facts.starting_price_eur.status === "conflict",
    );
  }

  // Cahier et procès-verbal connus : seuls les diagnostics manquent, la question porte sur eux.
  const onlyDiagnosticsMissing = inventory.missingDocuments.every((key) => key === "diagnostics");
  if (inventory.missingDocuments.length) {
    const names = inventory.missingDocuments.map((key) => MISSING_DOCUMENT_NAMES[key]);
    addGap(
      gaps,
      onlyDiagnosticsMissing ? "diagnostics" : "documents",
      `Pièces absentes : ${names.join(", ")}.`,
      inventory.missingDocuments.includes("sale_conditions")
        ? QUESTION_PRIORITY.documents.score
        : inventory.missingDocuments.includes("pv_descriptif")
          ? 84
          : QUESTION_PRIORITY.diagnostics.score,
    );
  }
  const photos = open("photos");
  if (photos) {
    addGap(
      gaps,
      "photos",
      photos.detail,
      QUESTION_PRIORITY.photos.score + (photos.status === "missing" ? 10 : 0),
    );
  }
  const visits = open("visits");
  if (visits) addGap(gaps, "visit", visits.detail);
  const occupancy = open("occupancy");
  if (occupancy) {
    addGap(gaps, "occupancy", occupancy.detail, criticalPriority("occupancy", occupancy));
  }
  const surface = open("surface");
  if (surface) addGap(gaps, "surface", surface.detail, criticalPriority("surface", surface));
  const cadastre = open("cadastre");
  if (cadastre) addGap(gaps, "cadastre", cadastre.detail);
  const composition = open("composition");
  if (composition) addGap(gaps, "composition", composition.detail);
  // Le cahier des conditions de vente, déjà demandé, fixe garantie à remettre pour enchérir, frais et délais : la
  // question des modalités ferait doublon et prendrait la place d'une question utile.
  const terms = inventory.missingDocuments.includes("sale_conditions") ? null : open("sale_terms");
  if (terms) addGap(gaps, "sale_terms", terms.detail);

  return gaps;
}

const MISSING_DOCUMENT_NAMES: Record<InformationAgentMissingDocument, string> = {
  sale_conditions: "le cahier des conditions de vente",
  pv_descriptif: "le procès-verbal descriptif",
  diagnostics: "le dossier de diagnostics techniques",
};

/** Contexte qui précise le libellé de certaines questions (pièces manquantes, type de vente). */
export type InformationAgentQuestionContext = {
  judicial: boolean;
  venueMissing: boolean;
  missingDocuments: readonly InformationAgentMissingDocument[];
};

export function informationAgentQuestionContext(
  inventory: InformationAgentInventory,
): InformationAgentQuestionContext {
  return {
    judicial: inventory.judicial,
    venueMissing: inventory.items.some(
      (entry) => entry.key === "venue" && entry.status === "missing",
    ),
    missingDocuments: inventory.missingDocuments,
  };
}

/**
 * Libellé exact d'une question : la date est nommée selon la fiche. Les pièces manquantes ne sont pas nommées : la
 * question demande où consulter le cahier et ses annexes (juridique-rgpd du 14/11/2026, J15).
 */
export function informationAgentQuestionText(
  key: InformationAgentQuestionKey,
  context?: InformationAgentQuestionContext,
): string {
  if (key === "sale_date" && context) {
    if (context.judicial) {
      return `Pouvez-vous confirmer la date et l’heure de l’audience d’adjudication${
        context.venueMissing ? ", ainsi que le tribunal où elle se tient," : ""
      } et nous signaler tout report annoncé ?`;
    }
    return `Pouvez-vous confirmer la date de la vente ou la date limite de dépôt des offres${
      context.venueMissing ? ", ainsi que le lieu ou la plateforme de vente," : ""
    } et nous signaler tout report annoncé ?`;
  }
  return INFORMATION_AGENT_QUESTIONS[key].question;
}

function addGap(
  gaps: InformationAgentGap[],
  key: InformationAgentQuestionKey,
  reason: string,
  priority = QUESTION_PRIORITY[key].score,
  contradictory = false,
) {
  gaps.push({
    key,
    label: INFORMATION_AGENT_QUESTIONS[key].label,
    reason,
    priority,
    blocking: QUESTION_PRIORITY[key].blocking,
    contradictory,
  });
}

/**
 * Priorité d'une question portant sur un fait clé : une contradiction passe devant tout, une
 * valeur absente avant une valeur simplement estimée.
 */
function criticalPriority(
  key: InformationAgentQuestionKey,
  entry: Pick<InformationAgentInventoryItem, "status" | "detail">,
): number {
  const base = QUESTION_PRIORITY[key].score;
  if (entry.status === "missing") return base + 10;
  return /contredisent/.test(entry.detail) ? base + 40 : base + 5;
}
