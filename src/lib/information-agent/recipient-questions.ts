/**
 * Ce que l'agent d'information peut demander, selon le destinataire. MODULE PUR, LISTES FERMÉES
 *
 * - avocat poursuivant : toutes les questions de `INFORMATION_AGENT_QUESTIONS` ;
 * - notaire d'une vente notariale et service de l'État d'une cession : les champs de la fiche seulement
 *   (surface, pièces, occupation, visites) et le lieu de consultation du cahier des charges ;
 * - commissaire de justice : les visites seulement, qu'il organise ; l'occupation touche aux occupants ;
 * - organisateur d'une vente (AGRASC comprise) : visites, conditions de la vente, surface, composition ;
 * - rôle non établi : visites et conditions de la vente ;
 * - greffe : une seule question (quel avocat poursuit), écrite dans `court-registry-template.ts` ; ces listes ne s'y
 *   appliquent pas.
 *
 * Rien n'est demandé sur le vendeur, le débiteur, l'origine du bien ou la procédure. Le texte du message de
 * chaque destinataire est dans `recipient-templates.ts`.
 */
import { PublicApiError } from "@/lib/api-errors";
import {
  INFORMATION_AGENT_QUESTIONS,
  informationAgentQuestionText,
  type InformationAgentQuestionContext,
  type InformationAgentQuestionKey,
} from "@/lib/information-agent-questions";
import type { InformationAgentStructureKind } from "@/lib/information-agent/contact-structure";
import {
  informationAgentSourceRole,
  type InformationAgentOrganizerType,
} from "@/lib/information-agent/listing-contacts";

/** Types de destinataire, SEULE liste. */
export const INFORMATION_AGENT_QUESTION_AUDIENCES = [
  "lawyer",
  "notary",
  "state_service",
  "judicial_officer",
  "sale_organizer",
  "other",
] as const;

/** Type de destinataire : il fixe les questions et le texte. `other` : rôle non établi. */
export type InformationAgentQuestionAudience =
  (typeof INFORMATION_AGENT_QUESTION_AUDIENCES)[number];

const ALL_QUESTION_KEYS = Object.keys(INFORMATION_AGENT_QUESTIONS) as InformationAgentQuestionKey[];

/** Champs de la fiche et lieu de consultation du cahier des charges : rien sur la procédure ni les personnes. */
export const INFORMATION_AGENT_LISTING_FIELD_QUESTION_KEYS: readonly InformationAgentQuestionKey[] =
  ["surface", "composition", "occupancy", "visit", "documents"];

export const INFORMATION_AGENT_QUESTION_KEYS_BY_AUDIENCE: Record<
  InformationAgentQuestionAudience,
  readonly InformationAgentQuestionKey[]
> = {
  lawyer: ALL_QUESTION_KEYS,
  notary: INFORMATION_AGENT_LISTING_FIELD_QUESTION_KEYS,
  state_service: INFORMATION_AGENT_LISTING_FIELD_QUESTION_KEYS,
  judicial_officer: ["visit"],
  sale_organizer: ["visit", "documents", "surface", "composition"],
  other: ["visit", "documents"],
};

const VISIT_QUESTION = "Quelles sont les prochaines dates de visite et comment s’y inscrire ?";
const SPECIFICATIONS_QUESTION =
  "Où le cahier des charges peut-il être consulté (lieu, horaires ou lien) ?";
const SALE_TERMS_QUESTION =
  "Où les conditions de la vente peuvent-elles être consultées (lieu, horaires ou lien) ?";

/** Libellés propres à un destinataire (jamais les pièces du dossier, jamais le loyer) ; à défaut, celui de tous. */
export const INFORMATION_AGENT_AUDIENCE_QUESTION_TEXT: Record<
  InformationAgentQuestionAudience,
  Partial<Record<InformationAgentQuestionKey, string>>
> = {
  lawyer: {},
  notary: {
    visit: VISIT_QUESTION,
    documents: SPECIFICATIONS_QUESTION,
    occupancy: "Selon l’annonce ou le cahier des charges, le bien est-il libre, occupé ou loué ?",
  },
  state_service: {
    visit: VISIT_QUESTION,
    documents: SPECIFICATIONS_QUESTION,
    occupancy: "Le bien est-il libre, occupé ou loué ?",
  },
  judicial_officer: {
    visit:
      "Quels sont les jours et heures de visite prévus pour les candidats acquéreurs ? Faut-il s’inscrire et, si oui, comment ?",
  },
  sale_organizer: { visit: VISIT_QUESTION, documents: SALE_TERMS_QUESTION },
  other: { visit: VISIT_QUESTION, documents: SALE_TERMS_QUESTION },
};

/** Sujet « documents » nommé comme dans la question ; les autres sujets gardent le libellé de tous. */
const DOCUMENTS_TOPIC: Partial<Record<InformationAgentQuestionAudience, string>> = {
  notary: "cahier des charges",
  state_service: "cahier des charges",
  sale_organizer: "conditions de la vente",
  other: "conditions de la vente",
};

/** « visites et cahier des charges » : les sujets demandés, nommés dans l'objet. */
export function informationAgentQuestionTopics(
  audience: InformationAgentQuestionAudience,
  questionKeys: readonly InformationAgentQuestionKey[],
): string {
  return questionKeys
    .map(
      (key) =>
        (key === "documents" ? DOCUMENTS_TOPIC[audience] : undefined) ??
        INFORMATION_AGENT_QUESTIONS[key].label.toLowerCase(),
    )
    .join(" et ");
}

/**
 * Destinataire d'une demande. Le rôle établi du destinataire prime, avocat compris : un avocat reçoit le
 * modèle de l'avocat, quelle que soit la vente (relecture du 14/11/2026). Quand le rôle n'est pas établi
 * (adresse saisie par l'administrateur, « contact de l'annonce », organisateur sans structure), c'est la
 * vente qui décide (`informationAgentSaleAudience`) : sur une vente notariale, une cession de l'État ou une vente de
 * l'AGRASC, leur liste s'applique par défaut, à qui que l'on écrive. Le type ne prouve donc pas que le rôle est établi.
 */
export function informationAgentQuestionAudience(recipient: {
  role: string | null | undefined;
  structureKind?: InformationAgentStructureKind | null;
  organizerType: InformationAgentOrganizerType;
  /** Source de l'annonce de la vente (`notaires`, `cessions_etat`, `agrasc`, `licitor`…). */
  sourceName: string | null;
}): InformationAgentQuestionAudience {
  return (
    informationAgentRoleAudience(recipient) ?? informationAgentSaleAudience(recipient) ?? "other"
  );
}

/** Type que le rôle ÉTABLI du destinataire désigne, sans regarder la vente ; `null` : rôle non établi. */
export function informationAgentRoleAudience(recipient: {
  role: string | null | undefined;
  structureKind?: string | null;
}): InformationAgentQuestionAudience | null {
  if (recipient.role === "notary") return "notary";
  if (recipient.role === "commissaire_de_justice") return "judicial_officer";
  if (
    recipient.role === "organizer" &&
    (recipient.structureKind === "state_service" || recipient.structureKind === "sale_organizer")
  ) {
    return recipient.structureKind;
  }
  return recipient.role === "lawyer" ? "lawyer" : null;
}

/**
 * Destinataire que la VENTE désigne, quel que soit le rôle de la personne à qui l'on écrit : l'ORGANISATEUR
 * DE LA VENTE, et quand il n'en dit rien (organisateur non déclaré, ou déclaré « avocat poursuivant » sur une
 * source qui n'en publie pas) la SOURCE de l'annonce, comme pour le rôle (`informationAgentSourceRole`) : une
 * annonce de `notaires` est une vente notariale, une annonce de `cessions_etat` une cession. Une annonce de
 * `agrasc`, hors vente notariale, a son propre organisateur, même déclarée vente de l'État. `null` : rien de cela.
 * Enregistré avec le brouillon (`metadata.sale_audience`) : l'envoi à tout destinataire d'une vente notariale reste fermé par défaut (`assertInformationAgentNotarySendAllowed`), avocat compris.
 */
export function informationAgentSaleAudience(sale: {
  organizerType: InformationAgentOrganizerType;
  sourceName: string | null;
}): "notary" | "state_service" | "sale_organizer" | null {
  if (sale.organizerType === "notary") return "notary";
  const bySource = informationAgentSourceRole(sale.sourceName);
  if (bySource?.structureKind === "sale_organizer") return "sale_organizer";
  if (sale.organizerType === "state_service") return "state_service";
  if (bySource?.role === "notary") return "notary";
  if (bySource?.structureKind === "state_service") return "state_service";
  return null;
}

export function isInformationAgentQuestionAudience(
  value: unknown,
): value is InformationAgentQuestionAudience {
  return (INFORMATION_AGENT_QUESTION_AUDIENCES as readonly unknown[]).includes(value);
}

export function isInformationAgentQuestionAllowed(
  audience: InformationAgentQuestionAudience,
  key: InformationAgentQuestionKey,
): boolean {
  return INFORMATION_AGENT_QUESTION_KEYS_BY_AUDIENCE[audience].includes(key);
}

/** Texte exact de la question pour ce destinataire. Une question non admise est une erreur de l'appelant. */
export function informationAgentQuestionTextFor(
  audience: InformationAgentQuestionAudience,
  key: InformationAgentQuestionKey,
  context?: InformationAgentQuestionContext,
): string {
  if (!isInformationAgentQuestionAllowed(audience, key)) {
    throw new Error("Question key not allowed for this recipient audience");
  }
  return (
    INFORMATION_AGENT_AUDIENCE_QUESTION_TEXT[audience][key] ??
    informationAgentQuestionText(key, context)
  );
}

export const INFORMATION_AGENT_AUDIENCE_UNKNOWN_MESSAGE =
  "Destinataire du brouillon non identifié : régénérez le brouillon avec le bouton “Régénérer le brouillon”.";

/** Refus d'une question hors liste : il nomme celles que l'administrateur peut choisir. */
export function informationAgentQuestionNotAllowedMessage(
  audience: InformationAgentQuestionAudience,
): string {
  const labels = INFORMATION_AGENT_QUESTION_KEYS_BY_AUDIENCE[audience].map(
    (key) => INFORMATION_AGENT_QUESTIONS[key].label,
  );
  return `Requête invalide : cette question n'est pas dans la liste admise pour ce type de destinataire. Questions admises : ${labels.join(", ")}.`;
}

/**
 * Contrôle rejoué à l'aperçu et à l'envoi (`assertInformationAgentMissionRecipient`) : les questions enregistrées avec
 * le brouillon sont toutes admises pour le destinataire qu'il a retenu. Une valeur enregistrée inconnue est refusée.
 */
export function assertInformationAgentQuestionsAllowed(
  audience: unknown,
  /** `question_keys` de la mission (texte en base). */
  questionKeys: readonly string[],
): void {
  // Valeur absente (brouillon antérieur à ce champ) ou inconnue : rien ne dit à qui ce brouillon s'adresse,
  // donc ni quelles questions ni quel envoi sont admis. Refus, jamais de valeur supposée.
  if (!isInformationAgentQuestionAudience(audience)) {
    throw new PublicApiError(INFORMATION_AGENT_AUDIENCE_UNKNOWN_MESSAGE, 409);
  }
  // Avocat : aucune question n'est écartée ici (les brouillons antérieurs peuvent porter d'anciennes clés). Seule
  // une liste courte est une restriction à rejouer.
  if (audience === "lawyer") return;
  const allowed: readonly string[] = INFORMATION_AGENT_QUESTION_KEYS_BY_AUDIENCE[audience];
  if (questionKeys.some((key) => !allowed.includes(key))) {
    throw new PublicApiError(informationAgentQuestionNotAllowedMessage(audience), 400);
  }
}
