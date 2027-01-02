/**
 * Browser/email-safe helpers for the GDPR guarantees of the supervised information agent
 * (plan P4-12). The agent contacts professionals whose address it did not collect from them, so
 * every message must carry the art. 14 GDPR information and a one-click objection link.
 */
import { safeExternalHttpUrl } from "@/lib/external-url";
import {
  INFORMATION_AGENT_STRUCTURE_KINDS,
  type InformationAgentStructureKind,
} from "@/lib/information-agent/contact-structure";
import type { InformationAgentAiProvider } from "@/lib/information-agent-ai-provider";
import { lawyerFactMentionText } from "@/lib/lawyer-fact-sources";
import type { ReplySenderType } from "@/lib/types";
import { sourceLabel } from "@/lib/sale-source-links";

export const INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS = 30;
/** Délai après la réponse à une demande qui l'annonçait : pause du pilote, et exception au délai ci-dessus. */
export const INFORMATION_AGENT_REPLY_PAUSE_DAYS = 7;
/** Demandes au plus par destinataire et par période de `INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS`, même s'il répond. */
export const INFORMATION_AGENT_MAX_REQUESTS_PER_PERIOD = 3;

export type InformationAgentLegalFooter = {
  /** Data controller (responsable de traitement). */
  controllerName: string;
  controllerAddress: string;
  /** Adresse de contact : obligatoire, c'est le moyen d'exercer ses droits sans compte. */
  contactEmail: string;
  /** Référence de la vente concernée, pour « vérifier des informations sur la vente ». */
  saleReference?: string | null;
  /** Where the recipient's address came from (art. 14(2)(f)): type, link and date. */
  addressOrigin: string;
  /**
   * Message à un greffe (greffe de secours) : plafond quotidien par tribunal réellement appliqué
   * (`INFORMATION_AGENT_COURT_REGISTRY_DAILY_CAP`). Sa présence choisit la variante « greffe » du pied
   * (fréquence, catégories de données) ; les professionnels gardent le pied à 30 jours.
   */
  courtRegistryDailyCap?: number | null;
  /** Public page where the address was found (listing, directory or firm page). */
  addressOriginUrl?: string | null;
  /** Adresse retrouvée par l'outil de recherche automatisé : le pied le dit. */
  automatedSearch?: boolean;
  /**
   * Message envoyé par le pilote automatique, sans relecture humaine avant l'envoi : rubrique « Envoi
   * automatique » et compléments de la conservation et de l'opposition (relecture juridique du 23/11/2026). Posé
   * seulement par l'envoi et l'aperçu du pilote (`trigger`). Avec `automatedSearch`, la mention de la recherche ne dit
   * pas le message « relu et validé par un membre de l'équipe ».
   */
  automaticSend?: boolean;
  /**
   * Version du pied qui annonce le remerciement automatique (`thank-you-switch.ts`), avocats poursuivants seulement.
   * Absente : pied habituel. Elle est inscrite avec le message envoyé.
   */
  thankYouFooterVersion?: string | null;
  /** Type de source de la recherche : l'autre annonce n'est pas « une page publique » consultée. */
  automatedSearchSource?: InformationAgentAddressSourceKind;
  /**
   * Variante « structure » du pied : le message part à l'adresse générique d'un cabinet, d'une étude ou d'un
   * service et AUCUNE personne n'est nommée (personne n'est connu tant que personne n'a répondu). Avec un
   * nom de personne, le pied ordinaire s'applique.
   */
  structureAddress?: InformationAgentFooterStructure | null;
  /** L'opposition de cette adresse vaudra pour toute sa structure : le pied le dit, avec le mot de la structure. */
  structureOpposition?: InformationAgentFooterStructure | null;
  /**
   * Ce que deviennent les réponses sur la fiche publique (J10 et relecture juridique-rgpd du 14/11/2026) :
   *  - `source_lawyer` : avocat poursuivant, la mention de source le rend identifiable ;
   *  - un type établi (`notary`, `state_service`…) : publiée sans relecture, la mention de source donne la qualité ;
   *  - `professional` : rôle non établi ou adresse saisie à la main, réponse relue, sans nom ni qualité ;
   *  - `court_registry` : un greffe, dont la réponse sert seulement à trouver l'avocat poursuivant.
   * Absent : aucune section (aperçu d'un modèle sans destinataire).
   */
  replyDisplay?: InformationAgentReplyDisplay | null;
  /** Prestataire d'IA qui lit les réponses (art. 14(1)(e)), tiré de la configuration. */
  aiProvider: InformationAgentAiProvider;
  privacyUrl: string;
  /** One-click objection link. */
  optOutUrl: string;
};

export type InformationAgentControllerIdentity = {
  name: string;
  address: string;
  contactEmail: string;
};

/**
 * Identity of the data controller, from the same public legal-entity variables as the legal
 * pages. Sending is refused while it is incomplete.
 */
export function informationAgentControllerIdentity(
  env: Readonly<Record<string, string | undefined>> = process.env,
): InformationAgentControllerIdentity | null {
  const name = env.NEXT_PUBLIC_LEGAL_ENTITY_NAME?.trim();
  const address = env.NEXT_PUBLIC_LEGAL_ENTITY_ADDRESS?.trim();
  const contactEmail = env.NEXT_PUBLIC_LEGAL_CONTACT_EMAIL?.trim();
  if (!name || !address || !contactEmail) return null;
  return { name, address, contactEmail };
}

/**
 * Nature de la source d'une adresse retenue (art. 14(2)(f) RGPD) :
 * - `sale_listing` : l'annonce publique de cette vente ;
 * - `other_listing` : une autre annonce du même professionnel ;
 * - `firm_website` : le site du cabinet ou de l'étude ;
 * - `official_directory` : un annuaire officiel, désigné par son nom ;
 * - `admin_entry` : saisie d'un administrateur, d'après une page publique ;
 * - `court_registry_fallback` : adresse du greffe de la juridiction, reprise du référentiel des
 *   tribunaux d'Immojudis, quand l'annonce ne donne aucune adresse d'avocat ou de cabinet.
 */
export const INFORMATION_AGENT_ADDRESS_SOURCE_KINDS = [
  "sale_listing",
  "other_listing",
  "firm_website",
  "official_directory",
  "admin_entry",
  "court_registry_fallback",
] as const;

export type InformationAgentAddressSourceKind =
  (typeof INFORMATION_AGENT_ADDRESS_SOURCE_KINDS)[number];

/**
 * Annuaires officiels admis comme source d'une adresse (liste fermée, reprise par la contrainte SQL
 * `information_agent_contacts_directory_name_check`) et leur complément dans la phrase d'origine.
 */
const INFORMATION_AGENT_DIRECTORY_NAMES = {
  "annuaire officiel des commissaires de justice":
    "l’annuaire officiel des commissaires de justice",
  "annuaire du barreau de Lyon": "l’annuaire du barreau de Lyon",
  "annuaire du barreau de Bordeaux": "l’annuaire du barreau de Bordeaux",
  "annuaire des avocats du CNB": "l’annuaire des avocats du Conseil national des barreaux",
} as const;

type InformationAgentDirectoryName = keyof typeof INFORMATION_AGENT_DIRECTORY_NAMES;

function isInformationAgentDirectoryName(value: unknown): value is InformationAgentDirectoryName {
  return typeof value === "string" && Object.hasOwn(INFORMATION_AGENT_DIRECTORY_NAMES, value);
}

export type InformationAgentAddressObserver = "agent" | "admin";

export function isInformationAgentAddressSourceKind(
  value: unknown,
): value is InformationAgentAddressSourceKind {
  return (INFORMATION_AGENT_ADDRESS_SOURCE_KINDS as readonly unknown[]).includes(value);
}

export type InformationAgentAddressOrigin = {
  /** Phrase lisible : « … figure dans l’annonce publique de cette vente sur Licitor (…). » */
  text: string;
  /** Lien vers la page publique d'où vient l'adresse, quand il est connu. */
  url: string | null;
  /** Vrai quand l'outil de recherche automatisé a retrouvé l'adresse sur une page publique. */
  automated: boolean;
  /** Type de source quand l'adresse a été retrouvée par l'outil (absent sinon). */
  searchSource?: InformationAgentAddressSourceKind;
  /** Vrai pour l'adresse d'un greffe (référentiel des tribunaux) : variante « greffe » du pied et repère « Greffe ». */
  courtRegistry?: boolean;
  /** Adresse générique d'un cabinet, d'une étude ou d'un service, sans personne nommée : variante « structure » du pied. */
  structureAddress?: InformationAgentFooterStructure;
};

/**
 * Structure à laquelle un message est adressé, pour choisir le mot juste : « votre cabinet » pour un avocat,
 * « votre étude » pour un notaire ou un commissaire de justice, « votre service » pour un service de l'État,
 * « votre organisme » pour l'organisateur d'une vente ; `unknown` quand le brouillon ne sait pas laquelle
 * (adresse saisie par l'administrateur, contact de l'annonce).
 */
export const INFORMATION_AGENT_FOOTER_STRUCTURES = [
  ...INFORMATION_AGENT_STRUCTURE_KINDS,
  "unknown",
] as const;
export type InformationAgentFooterStructure = (typeof INFORMATION_AGENT_FOOTER_STRUCTURES)[number];

export type InformationAgentReplyDisplay =
  | "source_lawyer"
  | Exclude<ReplySenderType, "lawyer">
  | "professional"
  | "court_registry";

type StructureWords = {
  /** « de votre cabinet » */
  yours: string;
  /** « de ce cabinet » */
  that: string;
  /** « d’un cabinet » */
  any: string;
};

const OFFICE_WORDS: StructureWords = {
  yours: "de votre étude",
  that: "de cette étude",
  any: "d’une étude",
};

const KNOWN_STRUCTURE_WORDS: Record<InformationAgentStructureKind, StructureWords> = {
  notary_office: OFFICE_WORDS,
  judicial_officer_office: OFFICE_WORDS,
  law_firm: { yours: "de votre cabinet", that: "de ce cabinet", any: "d’un cabinet" },
  state_service: { yours: "de votre service", that: "de ce service", any: "d’un service" },
  sale_organizer: {
    yours: "de votre organisme",
    that: "de cet organisme",
    any: "d’un organisme",
  },
};

/** « étude, cabinet ou service » : la formule générale, construite une seule fois de ces trois mots. */
function anyStructure(form: "yours" | "any"): string {
  const { notary_office, law_firm, state_service } = KNOWN_STRUCTURE_WORDS;
  return `${notary_office[form]}, ${law_firm[form]} ou ${state_service[form]}`;
}

const STRUCTURE_WORDS: Record<InformationAgentFooterStructure, StructureWords> = {
  ...KNOWN_STRUCTURE_WORDS,
  unknown: { yours: anyStructure("yours"), that: "de cette structure", any: anyStructure("any") },
};

/** Date de relevé au format JJ/MM/AAAA, à l'heure de Paris ; null si la date est absente. */
export function formatInformationAgentOriginDate(
  value: string | Date | null | undefined,
): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

/**
 * Origine de l'adresse du destinataire (art. 14 RGPD), avec le type de la source, le lien de la
 * page publique et la date de consultation. Le libellé suit le type : une adresse relevée dans un
 * annuaire ne « figure » jamais dans l'annonce de la vente. Formulations de l'avis juridique du
 * 14/10/2026 (section 7).
 *
 * `sourceKind` absent : `manual` (ancien paramètre) désigne une saisie d'administrateur, sinon
 * l'annonce publique de la vente.
 */
export function informationAgentAddressOrigin(
  input: Parameters<typeof originForKind>[0],
): InformationAgentAddressOrigin {
  const kindOrigin = originForKind(input);
  // Un greffe a sa propre variante : jamais la variante « structure ».
  const origin: InformationAgentAddressOrigin =
    input.structureAddress && !kindOrigin.courtRegistry
      ? { ...kindOrigin, structureAddress: input.structureAddress }
      : kindOrigin;
  return origin.automated && input.sourceKind
    ? { ...origin, searchSource: input.sourceKind }
    : origin;
}

function originForKind({
  sourceName,
  sourceUrl,
  manual = false,
  sourceKind,
  directoryName,
  observedAt,
  observedBy,
  matchRule,
  structureAddress = null,
}: {
  /** Adresse générique d'une structure, sans personne nommée (`missionRecipient().structureAddress`). */
  structureAddress?: InformationAgentFooterStructure | null;
  sourceName?: string | null;
  sourceUrl?: string | null;
  manual?: boolean;
  sourceKind?: InformationAgentAddressSourceKind | null;
  /** Nom de l'annuaire officiel (liste fermée `INFORMATION_AGENT_DIRECTORY_NAMES`). */
  directoryName?: string | null;
  observedAt?: string | Date | null;
  observedBy?: InformationAgentAddressObserver | null;
  /** Règle d'appariement de la recherche (`firm_site_generic` : adresse du cabinet, pas d'une personne). */
  matchRule?: string | null;
}): InformationAgentAddressOrigin {
  const kind: InformationAgentAddressSourceKind =
    sourceKind ?? (manual ? "admin_entry" : "sale_listing");
  const url = safeExternalHttpUrl(sourceUrl ?? null);
  const label = sourceName?.trim() || url ? sourceLabel(sourceName, url, "") : "";
  const observedOn = formatInformationAgentOriginDate(observedAt);
  const link = url ? ` (${url})` : "";
  const consulted = (feminine: boolean) =>
    observedOn ? `, ${feminine ? "consultée" : "consulté"} le ${observedOn}` : "";
  // Le greffe est repris du référentiel des tribunaux : ni page consultée, ni recherche automatique.
  const automated =
    observedBy === "agent" &&
    kind !== "sale_listing" &&
    kind !== "admin_entry" &&
    kind !== "court_registry_fallback";

  switch (kind) {
    case "sale_listing": {
      // Adresse générique : ce n'est pas « votre » adresse, c'est celle de la structure (relecture juridique
      // du 11/11/2026).
      const subject = structureAddress
        ? `L’adresse de contact ${STRUCTURE_WORDS[structureAddress].yours}`
        : "Votre adresse professionnelle";
      return {
        text: label
          ? `${subject} figure dans l’annonce publique de cette vente sur ${label}${link}${consulted(true)}.`
          : `${subject} figure dans l’avis de vente publié, accessible au public${link}${consulted(false)}.`,
        url,
        automated,
      };
    }
    case "other_listing":
      return {
        text: `Votre adresse professionnelle figure dans une autre annonce publique de vente qui vous mentionne comme interlocuteur${
          label ? `, sur ${label}` : ""
        }${link} ; Immojudis l’a reprise de cette annonce${observedOn ? ` le ${observedOn}` : ""}.`,
        url,
        automated,
      };
    case "official_directory": {
      const name = directoryName?.trim();
      return {
        text: `Votre adresse professionnelle figure sur votre fiche publique de ${
          isInformationAgentDirectoryName(name)
            ? INFORMATION_AGENT_DIRECTORY_NAMES[name]
            : "l’annuaire officiel de votre profession"
        }${link}${consulted(true)}.`,
        url,
        automated,
      };
    }
    case "firm_website":
      return {
        text:
          matchRule === "firm_site_generic"
            ? `L’adresse de contact de votre cabinet ou de votre étude figure sur son site${link}${consulted(false)}.`
            : `Votre adresse professionnelle figure sur le site de votre cabinet ou de votre étude${link}${consulted(false)}.`,
        url,
        automated,
      };
    case "court_registry_fallback": {
      // Texte validé mot pour mot (relecture juridique du 01/11/2026) : ni « publique », ni le nom du
      // tribunal, « adresse » en minuscule (la phrase suit « Origine : » dans le pied).
      return {
        text: `adresse de contact de votre juridiction, issue du référentiel des tribunaux tenu par Immojudis${observedOn ? `, relevée le ${observedOn}` : ""} ; l’annonce ne donne aucune adresse d’avocat.`,
        url: null,
        automated,
        courtRegistry: true,
      };
    }
    case "admin_entry":
      return {
        text: `Votre adresse professionnelle a été relevée par un membre de l’équipe Immojudis sur une page publique${
          url ? ` (${url})` : label ? ` (${label})` : ""
        }${observedOn ? `, le ${observedOn}` : ""}.`,
        url,
        automated,
      };
  }
}

/** Compatibilité : la phrase seule (sans le lien). */
export function describeInformationAgentAddressOrigin(
  input: Parameters<typeof informationAgentAddressOrigin>[0],
): string {
  return informationAgentAddressOrigin(input).text;
}

export type InformationAgentFooterSection = {
  /** Intertitre en gras (« Pourquoi ce message ? »). */
  label: string;
  text: string;
};

/**
 * Pied de message art. 14 RGPD (cadrage juridique 8.3) : finalité et base, catégories de données
 * et origine, destinataires et prestataires, conservation, droits, opposition et réclamation CNIL.
 * Les liens (politique, opposition, CNIL) sont ajoutés par le gabarit HTML et par
 * `informationAgentLegalFooterLines`.
 */
export function informationAgentLegalFooterSections(
  footer: InformationAgentLegalFooter,
): InformationAgentFooterSection[] {
  const sale = footer.saleReference?.trim();
  const controller = `${footer.controllerName}, ${footer.controllerAddress} — ${footer.contactEmail}`;
  const court = typeof footer.courtRegistryDailyCap === "number";
  const purpose = court
    ? informationAgentCourtRegistryPurposeStatement(footer.courtRegistryDailyCap as number)
    : `${INFORMATION_AGENT_PURPOSE_STATEMENT} ${footer.thankYouFooterVersion ? INFORMATION_AGENT_FREQUENCY_WITH_THANK_YOU_STATEMENT : INFORMATION_AGENT_FREQUENCY_STATEMENT}`;
  // La réponse d'un greffe ou d'un rôle non établi est toujours relue (`auto-publication-policy.ts`).
  const reviewed = footer.replyDisplay === "professional" || court;
  const lawyer = !footer.replyDisplay || footer.replyDisplay === "source_lawyer";
  const automatic = [
    AUTOMATIC_SEND_COMMON,
    reviewed ? AUTOMATIC_SEND_REVIEWED : AUTOMATIC_SEND_PUBLISHED,
    PIECES_NEVER_PUBLISHED,
    footer.automatedSearch
      ? SEARCHED_WRONG_RECIPIENT
      : lawyer
        ? LAWYER_WRONG_RECIPIENT
        : PROFESSIONAL_WRONG_RECIPIENT,
  ].join(" ");
  const sections: InformationAgentFooterSection[] = [
    {
      label: "Pourquoi ce message ?",
      text: `Immojudis vous écrit à titre professionnel pour vérifier des informations sur ${
        sale ? `la vente ${sale}` : "cette vente"
      }. ${INFORMATION_AGENT_NO_OFFER_STATEMENT} ${purpose} Responsable de traitement : ${controller}.`,
    },
    ...(footer.automaticSend ? [{ label: "Envoi automatique :", text: automatic }] : []),
    {
      label: "Vos données :",
      text: `${
        court
          ? INFORMATION_AGENT_COURT_REGISTRY_DATA_CATEGORIES_STATEMENT
          : footer.structureAddress
            ? informationAgentStructureDataCategoriesStatement(footer.structureAddress)
            : INFORMATION_AGENT_DATA_CATEGORIES_STATEMENT
      } Origine : ${footer.addressOrigin}`,
    },
  ];
  if (footer.automatedSearch) {
    sections.push({
      label: "Recherche de l’adresse :",
      text: informationAgentAutomatedSearchStatement(
        footer.automatedSearchSource,
        footer.automaticSend,
      ),
    });
  }
  sections.push(
    {
      label: "Destinataires :",
      text: informationAgentRecipientsStatement(footer.aiProvider, footer.contactEmail),
    },
    {
      label: "Conservation :",
      text: footer.automaticSend
        ? `${INFORMATION_AGENT_RETENTION_STATEMENT} ${AUTOMATIC_SEND_RETENTION}`
        : INFORMATION_AGENT_RETENTION_STATEMENT,
    },
    {
      label: "Vos droits :",
      text: `${informationAgentRightsStatement(footer.contactEmail)} ${INFORMATION_AGENT_COMPLAINT_STATEMENT}`,
    },
  );
  if (footer.replyDisplay) {
    sections.push({
      label: "Affichage sur la fiche :",
      text: INFORMATION_AGENT_REPLY_DISPLAY_STATEMENTS[footer.replyDisplay],
    });
  }
  const scope = informationAgentObjectionScopeStatement({
    structureOpposition: footer.structureOpposition ?? null,
    structureAddress: footer.structureAddress ?? null,
  });
  const objection = [
    INFORMATION_AGENT_OBJECTION_STATEMENT,
    ...(footer.automaticSend ? [INFORMATION_AGENT_AUTOMATIC_SEND_OBJECTION_STATEMENT] : []),
    ...(scope ? [scope] : []),
  ];
  sections.push({ label: "Opposition :", text: objection.join(" ") });
  return sections;
}

/**
 * Rubrique « Envoi automatique » du pied d'un message du pilote : texte de la relecture juridique du 23/11/2026
 * (section 2.2), repris mot pour mot, sauf la deuxième phrase, commune à tous les destinataires, et la cinquième. Celle-ci disait « rien n’est publié
 * automatiquement » ; depuis la décision du propriétaire du 27/11/2026, certaines informations d'une réponse
 * authentifiée de l'avocat contacté sont publiées sur décision d'une IA, sans relecture préalable (politique de
 * confidentialité 2026-11-27.1). Depuis celle du 29/11/2026, pièces jointes comprises, lues dans la limite de 300
 * pages par pièce ; la pièce
 * n'est jamais diffusée (politique de confidentialité 2026-11-29.1) ; la phrase donne la liste fermée complète
 * (celle de `AUTO_PUBLICATION_STATEMENT`), la limite de lecture de 300 pages par pièce de la
 * politique, et l'article 22 formulé comme une analyse (corrections validées par le propriétaire le 29/11/2026, hors
 * empreinte du modèle : seuls l'objet et les blocs y entrent). La
 * phrase ne dit rien qui invite à joindre des pièces : la mention sous la signature garde « Inutile de nous transmettre des pièces ».
 * Elle vaut pour tout professionnel au type établi, dates de visite comprises ; un rôle non établi est toujours relu :
 * sa variante l'annonce. « Mauvais destinataire » d'un expéditeur
 * authentifié (`reply-intent.ts`, `wrong-recipient.ts`) exclut 24 mois et arrête l'envoi automatique : tout entier
 * pour un avocat, pour ce type de contact sinon, pour les seules adresses retrouvées par
 * recherche si c'en est une. Chaque variante change avec la règle qu'elle annonce.
 */
const AUTOMATIC_SEND_COMMON = [
  "Ce message a été préparé et envoyé automatiquement par un outil d’Immojudis, sans relecture par un membre de l’équipe avant son envoi.",
  "L’outil n’écrit qu’à un professionnel ou à un service qui intervient dans la vente, et ne pose que des questions d’une liste fixe sur les informations absentes de l’annonce. L’origine de votre adresse est indiquée sous « Vos données ».",
  "Le texte est un modèle fixe : il n’est pas rédigé par une IA.",
  "Cet envoi ne produit aucun effet juridique à votre égard et ne vous affecte d’aucune autre manière importante : selon notre analyse, ce n’est pas une décision prise à votre sujet au sens de l’article 22 du RGPD. Répondre est facultatif ; ne pas répondre n’a aucune conséquence pour vous.",
  "Vos réponses et leurs pièces jointes sont lues avec l’aide d’un outil d’IA, dans la limite de 300 pages par pièce.",
].join(" ");
const PIECES_NEVER_PUBLISHED =
  "Les pièces elles-mêmes ne sont jamais diffusées. Vous pouvez demander le retrait d’une information à tout moment.";
/** Complément de la conservation : l’exclusion porte toujours l’adresse, et la personne quand elle est nommée. */
const AUTOMATIC_SEND_RETENTION =
  "Si vous signalez une erreur de destinataire, votre adresse et, si nous la connaissons, votre identité professionnelle sont conservées 24 mois, à cette seule fin. Le journal de l’envoi automatique ne contient pas votre adresse.";

/** Rubrique « Envoi automatique » : phrases qui dépendent du destinataire. */
const AUTOMATIC_SEND_REVIEWED =
  "Un membre de l’équipe vérifie chaque information avant toute mise à jour de la fiche.";
const AUTOMATIC_SEND_PUBLISHED =
  "Certaines informations d’une réponse par email, pièces jointes comprises (surface, surface du terrain, nombre de pièces, mise à prix, occupation : libre, occupé ou loué), ainsi que les dates de visite écrites dans le message, peuvent être reprises sur la fiche telles qu’elles sont écrites, sur décision de cet outil et sans relecture préalable par un membre de l’équipe ; les autres sont vérifiées par un membre de l’équipe avant toute mise à jour de la fiche.";
const PROFESSIONAL_WRONG_RECIPIENT =
  "Si ce message ne vous concerne pas, répondez « mauvais destinataire » : l’envoi automatique n’écrira plus à cette adresse pendant 24 mois, et il est arrêté pour ce type de contact jusqu’à vérification.";
const LAWYER_WRONG_RECIPIENT =
  "Si ce message ne vous concerne pas, répondez « mauvais destinataire » : l’envoi automatique ne vous écrira plus pendant 24 mois, et il est arrêté jusqu’à vérification.";

/** Adresse retrouvée par recherche : seul l'envoi à ces adresses s'arrête (`wrong-recipient.ts`). */
const SEARCHED_WRONG_RECIPIENT =
  "Si ce message ne vous concerne pas, répondez « mauvais destinataire » : l’envoi automatique ne vous écrira plus pendant 24 mois, et il est arrêté pour les adresses retrouvées par recherche jusqu’à vérification.";

/** Complément de l'opposition, variante automatique (page à un seul bouton, désinscription en un clic, « STOP »). */
const INFORMATION_AGENT_AUTOMATIC_SEND_OBJECTION_STATEMENT =
  "Le lien « Ne plus être contacté » ouvre une page où un seul bouton enregistre votre opposition, sans compte ni motif. Si votre messagerie affiche un bouton « Se désinscrire », il l’enregistre directement. Vous pouvez aussi répondre « STOP ».";

/** Plain-text rendering, kept identical in meaning to the HTML footer. */
export function informationAgentLegalFooterLines(footer: InformationAgentLegalFooter): string[] {
  return [
    ...informationAgentLegalFooterSections(footer).map(({ label, text }) => `${label} ${text}`),
    `Politique de confidentialité et vos droits : ${footer.privacyUrl}`,
    `Ne plus être contacté : ${footer.optOutUrl}`,
  ];
}

/** Ce message reste purement informatif (décision du 13 octobre 2026). */
const INFORMATION_AGENT_NO_OFFER_STATEMENT = "Ce message ne contient aucune offre commerciale.";

/**
 * Finalité et base légale (art. 14(1)(c) RGPD). Le rythme annoncé est celui du code
 * (`assertInformationAgentRecipientCooldown`), sans relance. Le délai après une réponse ne vaut que si la demande
 * l'annonçait (`announced_reply_pause_days`, inscrit avec le message envoyé).
 */
const INFORMATION_AGENT_PURPOSE_STATEMENT =
  "Base : intérêt légitime à publier des informations exactes sur les ventes aux enchères (art. 6.1.f RGPD).";
/** « trois » : `INFORMATION_AGENT_MAX_REQUESTS_PER_PERIOD` (un test lie les deux). */
const REQUEST_LIMIT = `dans la limite de trois demandes par période de ${INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS} jours`;
export const INFORMATION_AGENT_FREQUENCY_STATEMENT = `Nous vous écrivons au plus une fois par période de ${INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS} jours, toutes ventes confondues, et sans relance. Si vous répondez, nous pouvons vous écrire au sujet d’une autre vente, au plus tôt ${INFORMATION_AGENT_REPLY_PAUSE_DAYS} jours après votre réponse, ${REQUEST_LIMIT}.`;
/** Demande dont la réponse peut être suivie d'un remerciement automatique (`thankYouFooterVersion`). */
export const INFORMATION_AGENT_FREQUENCY_WITH_THANK_YOU_STATEMENT = `Nous vous envoyons au plus une demande par période de ${INFORMATION_AGENT_RECIPIENT_COOLDOWN_DAYS} jours, toutes ventes confondues, et sans relance. Si vous répondez, nous pouvons vous en envoyer une au sujet d’une autre vente, au plus tôt ${INFORMATION_AGENT_REPLY_PAUSE_DAYS} jours après votre réponse, ${REQUEST_LIMIT}. Vous pouvez recevoir en plus, une seule fois par demande, un message automatique de remerciement, sans nouvelle question.`;

/**
 * Finalité et fréquence d'un message à un greffe (greffe de secours) : une fois par vente et, pour un même
 * tribunal, au plus `dailyCap` messages par jour (valeur réellement appliquée, jamais écrite en dur). Le
 * délai de 30 jours par adresse ne s'applique pas à ces messages ; les professionnels gardent le leur.
 */
function informationAgentCourtRegistryPurposeStatement(dailyCap: number): string {
  return `Base : intérêt légitime à obtenir des informations exactes sur les ventes aux enchères (art. 6.1.f RGPD). Nous écrivons au plus une fois par vente et, pour un même tribunal, au plus ${dailyCap} message${dailyCap > 1 ? "s" : ""} par jour, sans relance.`;
}

/** Catégories de données d'un message à un greffe : adresse de service, puis la personne qui répond. */
const INFORMATION_AGENT_COURT_REGISTRY_DATA_CATEGORIES_STATEMENT =
  "l’adresse de contact de votre greffe et, si vous répondez, le nom, la fonction et les coordonnées de la personne qui répond, ainsi que nos échanges.";

/** Catégories de données d'un message à l'adresse générique d'une structure : l'adresse, puis la personne qui répond. */
function informationAgentStructureDataCategoriesStatement(
  structure: InformationAgentFooterStructure,
): string {
  return `l’adresse de contact ${STRUCTURE_WORDS[structure].yours} et, si vous répondez, le nom, la fonction et les coordonnées de la personne qui répond, ainsi que nos échanges.`;
}

/**
 * Portée de l'opposition faite depuis l'adresse générique d'une structure, quand celle-ci n'est pas connue
 * (page de confirmation de l'opposition, structure `unknown` du pied). Affichée seulement quand l'adresse porte
 * une clé de structure qui vaut pour elle (`informationAgentStructureKeyHolds`) : sans elle, l'opposition ne
 * vaut que pour l'adresse, et rien de plus n'est promis.
 */
export const INFORMATION_AGENT_STRUCTURE_OBJECTION_SCOPE_STATEMENT = `Si vous vous opposez depuis l’adresse de contact ${STRUCTURE_WORDS.unknown.any}, nous n’écrirons plus à aucune adresse ${STRUCTURE_WORDS.unknown.that}.`;

/**
 * Portée de l'opposition, avec le mot de la structure du destinataire (relecture juridique-rgpd du 14/11/2026),
 * pour le pied du message et la page de confirmation de l'opposition :
 *  - une clé de structure tient pour l'adresse (`structureOpposition`, quel que soit le type de structure, qu'une
 *    personne soit nommée ou non) : l'opposition vaut pour toute la structure ;
 *  - sinon, l'adresse générique d'une structure (`structureAddress`) : l'opposition vaut pour cette adresse
 *    seule, et la phrase le dit ;
 *  - sinon (personne nommée, sans clé qui tienne) : aucune phrase, l'opposition générale suffit.
 */
function informationAgentObjectionScopeStatement({
  structureOpposition,
  structureAddress,
}: {
  structureOpposition: InformationAgentFooterStructure | null;
  structureAddress: InformationAgentFooterStructure | null;
}): string | null {
  if (structureOpposition) {
    const words = STRUCTURE_WORDS[structureOpposition];
    return `Si vous vous opposez depuis l’adresse de contact ${words.yours}, nous n’écrirons plus à aucune adresse ${words.that}.`;
  }
  if (structureAddress) {
    const words = STRUCTURE_WORDS[structureAddress];
    return `Si vous vous opposez depuis l’adresse de contact ${words.yours}, nous n’écrirons plus à cette adresse ; les autres adresses ${words.that} ne sont pas concernées.`;
  }
  return null;
}

/** Catégories de données (art. 14(1)(d) RGPD). */
const INFORMATION_AGENT_DATA_CATEGORIES_STATEMENT =
  "votre nom, votre fonction, votre adresse professionnelle et nos échanges.";

/**
 * Mention de la recherche automatique (avis juridique du 14/10/2026, section 7), ajoutée quand
 * l'adresse a été retrouvée par l'outil de recherche (niveau 1 : `src/lib/information-agent/
 * address-search.ts`). Elle ne peut apparaître que pour une source `other_listing`,
 * `firm_website` ou `official_directory` relevée par l'agent.
 */
function informationAgentAutomatedSearchStatement(
  source?: InformationAgentAddressSourceKind | null,
  automaticSend = false,
): string {
  const from =
    source === "other_listing"
      ? "une annonce publique déjà enregistrée par Immojudis"
      : "une page publique";
  return `Cette adresse a été retrouvée automatiquement par un outil d’Immojudis à partir d’${from} (voir l’origine ci-dessus). L’outil ne conserve aucune copie de la page : seuls l’adresse, le lien de la page, la date de relevé et le critère de rapprochement utilisé sont enregistrés.${automaticSend ? "" : " Ce message a été relu et validé par un membre de l’équipe avant son envoi."}`;
}

/**
 * Durées de conservation annoncées au destinataire (art. 14(2)(a) RGPD), identiques à la purge
 * (`app_private.purge_information_agent_data`, hebdomadaire) ; les demandes qui n'ont pas été
 * envoyées sont supprimées au plus tard 28 jours après leur création (seuil de 21 jours ; matrice de
 * conservation, `docs/data-retention-matrix.md`).
 */
const INFORMATION_AGENT_RETENTION_STATEMENT =
  "12 mois si vous ne répondez pas ; 24 mois après le dernier échange si vous répondez.";

/** Droits (art. 14(2)(c) RGPD), exercés sans compte. */
function informationAgentRightsStatement(contactEmail: string): string {
  return `accès, rectification, effacement et limitation du traitement. Pour les exercer sans créer de compte, écrivez à ${contactEmail} ou répondez à ce message.`;
}

/** Droit d'opposition formulé clairement et séparément (art. 21(4) RGPD). */
export const INFORMATION_AGENT_OBJECTION_STATEMENT =
  "Vous pouvez vous opposer à tout moment, sans motif, à ce que nous vous contactions : utilisez le lien « Ne plus être contacté » ci-dessous ou répondez à ce message. Nous ne vous solliciterons plus, sur aucun de nos canaux. Les données qui ne servent qu’à vous contacter sont supprimées ; les échanges déjà intervenus sont conservés jusqu’à la fin de leur durée normale (12 ou 24 mois), puis supprimés. Seule l’information strictement nécessaire pour ne plus vous solliciter (adresse, identité professionnelle, date de l’opposition) est conservée au-delà, à cette seule fin.";

/**
 * Affichage des réponses sur la fiche publique (J10 et relecture juridique-rgpd du 14/11/2026, textes repris mot pour
 * mot). Pour l'avocat poursuivant, la mention citée est celle que la fiche affichera (`lawyerFactMentionText`), la
 * date restant à venir : les deux textes changent ensemble.
 */
export const INFORMATION_AGENT_LAWYER_REPLY_DISPLAY_STATEMENT = `Les informations que vous nous transmettez peuvent être affichées sur la fiche publique de cette vente, sans votre nom ; certaines y portent la mention « ${lawyerFactMentionText("[date]")} » La fiche reprenant le nom de l’avocat poursuivant donné par l’annonce, cette mention vous rend identifiable. Pour les faire retirer, au plus tard un mois après votre demande : répondez à cet email ou utilisez le lien « Ne plus être contacté ».`;

/** Même annonce pour un autre professionnel au type établi, dont la mention donne la qualité. */
function professionalReplyDisplayStatement(sender: Exclude<ReplySenderType, "lawyer">): string {
  return `Les informations que vous nous transmettez peuvent être affichées sur la fiche publique de cette vente, sans votre nom ; certaines y portent la mention « ${lawyerFactMentionText("[date]", false, sender)} » Cette mention peut vous rendre identifiable. Pour les faire retirer, au plus tard un mois après votre demande : répondez à cet email ou utilisez le lien « Ne plus être contacté ». ${AUTO_PUBLICATION_STATEMENT}`;
}

/**
 * Publication automatique annoncée à un professionnel au type établi, que le message parte du pilote ou d'un membre
 * de l'équipe (correction validée par le propriétaire le 29/11/2026, risque R13 de l'avenant AIPD v1.3) : la réponse
 * à un envoi manuel peut aussi être publiée sans relecture. Liste fermée de la décision du 29/11/2026, celle que
 * `auto-publication-policy.ts` applique avec le lot de code associé : les deux changent ensemble.
 */
const AUTO_PUBLICATION_STATEMENT =
  "Certaines informations de votre réponse par email, pièces jointes comprises (surface, surface du terrain, nombre de pièces, mise à prix, occupation : libre, occupé ou loué), ainsi que les dates de visite écrites dans le message, peuvent être reprises sur la fiche sans relecture préalable, après une analyse par un outil d’IA. Vous pouvez en demander le retrait à tout moment. Vos pièces ne sont jamais diffusées.";

const INFORMATION_AGENT_REPLY_DISPLAY_STATEMENTS: Record<InformationAgentReplyDisplay, string> = {
  source_lawyer: `${INFORMATION_AGENT_LAWYER_REPLY_DISPLAY_STATEMENT} ${AUTO_PUBLICATION_STATEMENT}`,
  notary: professionalReplyDisplayStatement("notary"),
  state_service: professionalReplyDisplayStatement("state_service"),
  judicial_officer: professionalReplyDisplayStatement("judicial_officer"),
  sale_organizer: professionalReplyDisplayStatement("sale_organizer"),
  professional:
    "Les informations que vous nous transmettez peuvent compléter ou corriger la fiche publique de cette vente, sans votre nom ni votre qualité. Pour les faire retirer : répondez à cet email.",
  court_registry:
    "Votre réponse sert à identifier l’avocat poursuivant, à qui nous écrirons ensuite, ou à indiquer aux candidats où consulter le cahier.",
};

/** Droit de réclamation (art. 14(2)(e) RGPD). */
const INFORMATION_AGENT_COMPLAINT_STATEMENT =
  "Vous pouvez aussi saisir la CNIL d’une réclamation (cnil.fr/plaintes).";

export const INFORMATION_AGENT_CNIL_COMPLAINT_URL = "https://www.cnil.fr/fr/plaintes";

/**
 * Destinataires et prestataires (art. 14(1)(e)-(f) RGPD). Le prestataire d'IA est
 * `INFORMATION_AGENT_AI_PROVIDER`. Aucun mécanisme de transfert n'est affirmé tant
 * qu'il n'est pas vérifié pour chaque prestataire : le destinataire peut le demander.
 */
function informationAgentRecipientsStatement(
  aiProvider: InformationAgentAiProvider,
  contactEmail: string,
): string {
  return `l’équipe Immojudis et ses prestataires : Vercel et Supabase (hébergement), Resend (envoi et réception des courriels), GitHub (exécution des traitements automatisés) et ${aiProvider.name} (${aiProvider.country}), outil d’IA qui aide à lire et classer les réponses. Ces prestataires peuvent traiter des données hors de l’Union européenne, notamment aux États-Unis. Pour savoir quelle garantie s’applique à chacun, ou en obtenir une copie, écrivez à ${contactEmail} ; aucun compte n’est nécessaire.`;
}
