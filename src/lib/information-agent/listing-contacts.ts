/**
 * Interlocuteurs publiés dans l'annonce elle-même, lus dans `raw_payload.source_property_features` :
 * contact de l'office notarial (`contact`), service gestionnaire de l'État (`manager`), avocat de la vente
 * (`lawyer`), notaire (`lawyer.notary`). MODULE PUR : aucun accès réseau ni base ; il ne lit que des données déjà collectées.
 *
 * Qui est l'interlocuteur dépend de la vente (`sale_procedure.organizer_type`) : le notaire d'une vente
 * notariale, le service de l'État d'une cession, l'organisateur d'une vente de l'AGRASC, l'avocat poursuivant sinon. Un notaire ou un avocat cité à
 * un autre titre (conseil d'une partie, syndic, liquidateur…) n'est jamais retenu.
 */
import { normalizedEmailsInText } from "@/lib/information-agent/email-in-text";
import {
  INFORMATION_AGENT_STRUCTURE_KIND_BY_ROLE,
  informationAgentAddressKind,
  isNotaryMailDomain,
  isOperatorMailDomain,
  normalizedOfficeCode,
  type InformationAgentAddressKind,
  type InformationAgentContactRole,
  type InformationAgentStructureKind,
} from "@/lib/information-agent/contact-structure";
import { normalizeInformationAgentIdentityName } from "@/lib/information-agent/identity";
import { asRecord } from "@/lib/guards";

const INFORMATION_AGENT_ORGANIZER_TYPES = [
  "pursuing_lawyer",
  "notary",
  "state_service",
  "unknown",
] as const;

export type InformationAgentOrganizerType = (typeof INFORMATION_AGENT_ORGANIZER_TYPES)[number];

export type InformationAgentListingBlockName = "contact" | "manager" | "lawyer" | "notary";

/** Une adresse publiée et la personne (ou le service) à laquelle l'annonce l'associe. */
type InformationAgentListingContactRecord = {
  email: string;
  name: string | null;
  /** Chemin du champ lu, pour la provenance (`source_property_features.contact.email`…). */
  field: string;
  /**
   * L'annonce associe cette adresse au contact qu'elle nomme pour la vente. Faux pour les autres personnes
   * d'une liste (`manager.managers[1..]`) : leur adresse nominative n'est jamais retenue.
   */
  principal: boolean;
  /** Adresse du notaire que le bloc avocat de la même annonce porte aussi. */
  alsoLawyer?: boolean;
  /** Générique ou nominative ; la boîte de service d'une cession est générique par désignation du pipeline. */
  addressKind: InformationAgentAddressKind;
};

/**
 * Mots d'une boîte fonctionnelle d'un service de l'État. SOURCE UNIQUE : le pipeline, qui choisit
 * `manager.direction_email` avec ces mots (`_FUNCTIONAL_MAILBOX_RE`,
 * `services/data-pipeline/src/sources/cessions_etat_page.py`, lignes 41 à 45). Cette copie ne sert qu'à
 * relire SON choix : quand aucune boîte fonctionnelle n'est publiée, le pipeline retient la première adresse,
 * qui est alors celle d'une personne. Un test compare les deux listes mot pour mot.
 */
export const INFORMATION_AGENT_STATE_FUNCTIONAL_MAILBOX_WORDS: readonly string[] = [
  "pole",
  "gestion",
  "domain",
  "pgp",
  "service",
  "ddfip",
  "drfip",
  "dgfip",
  "sgami",
  "cession",
  "immobilier",
  "patrimoine",
  "prie",
  "france-domaine",
  "bureau",
  "direction",
  "secretariat",
  "contact",
  "accueil",
];
const STATE_FUNCTIONAL_MAILBOX = new RegExp(
  `(?:${INFORMATION_AGENT_STATE_FUNCTIONAL_MAILBOX_WORDS.join("|")})`,
  "i",
);

/** Nature de l'adresse que le pipeline désigne comme boîte du service (`direction_email`). */
function serviceMailboxKind(email: string): InformationAgentAddressKind {
  return STATE_FUNCTIONAL_MAILBOX.test(email.split("@", 1)[0])
    ? "generic"
    : informationAgentAddressKind(email);
}

/** Blocs de contact d'une annonce (la vente, ou l'observation d'une autre source fusionnée). */
export type InformationAgentListingContactBlock = {
  sourceName: string | null;
  sourceUrl: string | null;
  /** Code de l'office notarial (`listing.office_crpcen`), identifiant stable de la structure. */
  officeCode: string | null;
  contact: InformationAgentListingContactRecord[];
  manager: InformationAgentListingContactRecord[];
  lawyer: InformationAgentListingContactRecord[];
  /** Absent quand l'annonce n'en nomme pas dans un champ fermé, cas de presque toutes les sources. */
  notary?: InformationAgentListingContactRecord[];
};

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 180) : null;
}

/** `organizer_type` de la procédure de vente ; toute valeur absente ou hors liste vaut `unknown`. */
export function readInformationAgentOrganizerType(
  ...procedures: unknown[]
): InformationAgentOrganizerType {
  for (const procedure of procedures) {
    const value = asRecord(procedure).organizer_type;
    if (
      typeof value === "string" &&
      (INFORMATION_AGENT_ORGANIZER_TYPES as readonly string[]).includes(value) &&
      value !== "unknown"
    ) {
      return value as InformationAgentOrganizerType;
    }
  }
  return "unknown";
}

/**
 * Lit les blocs de contact de `source_property_features`. Seules les formes produites par le pipeline sont
 * lues (liste fermée) :
 * - `contact` : `name`, `email` ;
 * - `lawyer` : `name`, `email` ;
 * - `lawyer.notary` : `person`, `firm`, `email` ;
 * - `manager` : `manager_name`, `email`, `direction_email`, `managers[]` (`name`, `email`) et l'ancienne
 *   forme `contacts[]` (`nom`, `prenom`, `email`) ;
 * - `listing.office_crpcen`.
 * Rend `null` quand aucun bloc ne porte d'adresse.
 */
export function readInformationAgentListingContactBlock(
  features: unknown,
  sourceName: string | null,
  sourceUrl: string | null,
): InformationAgentListingContactBlock | null {
  const root = asRecord(features);
  const single = (path: string, block: unknown): InformationAgentListingContactRecord[] => {
    const value = asRecord(block);
    return normalizedEmailsInText(value.email).map((email) => ({
      email,
      name: text(value.name) ?? text(value.person) ?? text(value.firm),
      field: `source_property_features.${path}.email`,
      principal: true,
      addressKind: informationAgentAddressKind(email),
    }));
  };

  const manager = asRecord(root.manager);
  const managerName = text(manager.manager_name);
  const managerRecords: InformationAgentListingContactRecord[] = [];
  const seen = new Set<string>();
  const addManager = (record: InformationAgentListingContactRecord) => {
    if (seen.has(record.email)) return;
    seen.add(record.email);
    managerRecords.push(record);
  };
  // La boîte du service d'abord, quelle que soit sa forme : c'est l'adresse que le pipeline désigne pour une
  // demande d'information. Elle n'a pas de nom de personne.
  for (const email of normalizedEmailsInText(manager.direction_email)) {
    addManager({
      email,
      name: null,
      field: "source_property_features.manager.direction_email",
      principal: true,
      addressKind: serviceMailboxKind(email),
    });
  }
  // Puis les personnes : chaque adresse reste associée au nom que l'annonce lui donne. Le gestionnaire nommé
  // se reconnaît à son nom normalisé (« DURAND Marie » et « Marie Durand » sont la même personne).
  const namedManager = normalizeInformationAgentIdentityName(managerName);
  const people: InformationAgentListingContactRecord[] = [];
  for (const [listKey, list] of [
    ["managers", manager.managers],
    ["contacts", manager.contacts],
  ] as const) {
    if (!Array.isArray(list)) continue;
    list.forEach((raw, index) => {
      const person = asRecord(raw);
      const name =
        text(person.name) ??
        text([text(person.prenom), text(person.nom)].filter(Boolean).join(" "));
      for (const email of normalizedEmailsInText(person.email)) {
        people.push({
          email,
          name,
          field: `source_property_features.manager.${listKey}[${index}].email`,
          principal:
            namedManager.length > 0 && normalizeInformationAgentIdentityName(name) === namedManager,
          addressKind: informationAgentAddressKind(email),
        });
      }
    });
  }
  // Aucune personne ne porte le nom du gestionnaire (l'annonce nomme un service, ou personne) : la première
  // personne listée est le contact de la vente.
  if (people.length && !people.some((record) => record.principal)) {
    people[0] = { ...people[0], principal: true };
  }
  people.forEach(addManager);
  for (const email of normalizedEmailsInText(manager.email)) {
    addManager({
      email,
      name: managerRecords.length ? null : managerName,
      field: "source_property_features.manager.email",
      principal: true,
      addressKind: informationAgentAddressKind(email),
    });
  }

  const lawyer = asRecord(root.lawyer);
  const lawyerAddresses = [lawyer, asRecord(lawyer.lawyer)].flatMap(({ email }) =>
    normalizedEmailsInText(email),
  );
  const notary = single("lawyer.notary", lawyer.notary).map((record) => ({
    ...record,
    alsoLawyer: lawyerAddresses.includes(record.email),
  }));
  const block: InformationAgentListingContactBlock = {
    sourceName,
    sourceUrl,
    officeCode: normalizedOfficeCode(asRecord(root.listing).office_crpcen),
    contact: single("contact", root.contact),
    manager: managerRecords,
    lawyer: single("lawyer", root.lawyer),
    ...(notary.length ? { notary } : {}),
  };
  return block.contact.length || block.manager.length || block.lawyer.length || notary.length
    ? block
    : null;
}

export type InformationAgentListingRole = {
  role: InformationAgentContactRole;
  structureKind: InformationAgentStructureKind | null;
};

const LAWYER: InformationAgentListingRole = {
  role: "lawyer",
  structureKind: INFORMATION_AGENT_STRUCTURE_KIND_BY_ROLE.lawyer,
};
const NOTARY: InformationAgentListingRole = {
  role: "notary",
  structureKind: INFORMATION_AGENT_STRUCTURE_KIND_BY_ROLE.notary,
};
// Un organisateur n'a de structure connue que désigné par sa source ou par un champ fermé.
const STATE: InformationAgentListingRole = { role: "organizer", structureKind: "state_service" };
const ORGANIZER: InformationAgentListingRole = {
  role: "organizer",
  structureKind: "sale_organizer",
};
const PLAIN: InformationAgentListingRole = { role: "source_contact", structureKind: null };

/**
 * Rôle que la SOURCE de l'annonce donne à son contact : `notaires` ne publie que des notaires,
 * `cessions_etat` que des services de l'État, `agrasc` que l'organisateur de la vente. Les autres ne disent rien.
 */
export function informationAgentSourceRole(
  sourceName: string | null,
): InformationAgentListingRole | null {
  if (sourceName === "notaires") return NOTARY;
  if (sourceName === "cessions_etat") return STATE;
  if (sourceName === "agrasc") return ORGANIZER;
  return null;
}

/** Liste de la source `agrasc` : toutes les adresses que la description libre de l'opérateur cite. */
const OPERATOR_CONTACTS = /\.operator_contacts(?:\[\d+\])?$/;

const SEIZURE_WORDS = /confis(?:qu|c)|saisi/i;

/**
 * Titre de la vente pour l'agent : une annonce de l'AGRASC dont le titre dit d'où vient le bien n'en a pas, pour que
 * ni l'objet, ni le corps, ni le pied d'un message ne le répètent (le texte générique de `saleDisplayTitle` le remplace).
 */
export function informationAgentSaleTitle(
  title: string | null,
  sourceName: string | null,
): string | null {
  return title && informationAgentSourceRole(sourceName) === ORGANIZER && SEIZURE_WORDS.test(title)
    ? null
    : title;
}

/** Le champ est-il cette liste, ou l'une de ses adresses (`source_blocks.operator_contacts[0]`) ? */
export function isInformationAgentOperatorContactsField(field: string): boolean {
  return OPERATOR_CONTACTS.test(field);
}

/** Une adresse de cette liste ne vaut champ fermé que chez un opérateur connu : la description cite aussi des tiers. */
export function isInformationAgentOperatorContact(field: string, email: string): boolean {
  return isInformationAgentOperatorContactsField(field) && isOperatorMailDomain(email);
}

/** Rôle d'une adresse de cette liste : seul son domaine l'établit (étude notariale, autre opérateur connu). */
export function informationAgentOperatorContactRole(email: string): InformationAgentListingRole {
  if (isNotaryMailDomain(email)) return NOTARY;
  return isOperatorMailDomain(email) ? ORGANIZER : PLAIN;
}

/**
 * Organisateur que la source implique quand la procédure n'en déclare pas : `notaires` ne publie que des
 * ventes notariales, `cessions_etat` que des cessions de l'État. Un organisateur déclaré n'est jamais remplacé.
 */
export function informationAgentImpliedOrganizerType(
  organizerType: InformationAgentOrganizerType,
  sourceName: string | null,
): InformationAgentOrganizerType {
  if (organizerType !== "unknown") return organizerType;
  const bySource = informationAgentSourceRole(sourceName);
  if (bySource === NOTARY) return "notary";
  if (bySource === STATE) return "state_service";
  return "unknown";
}

/**
 * Rôle d'un bloc de contact pour cette vente, ou `null` si le bloc ne désigne pas l'interlocuteur de la
 * vente (il est alors écarté). TABLE FERMÉE ; la source est celle du bloc (vente ou observation fusionnée).
 *
 * | organisateur       | `contact`                           | `manager`              | `lawyer` |
 * | vente notariale    | notaire si la source est `notaires`,| écarté                 | écarté   |
 * |                    | sinon contact de l'annonce          |                        |          |
 * | cession de l'État  | écarté                              | service de l'État si   | écarté   |
 * |                    |                                     | la source est          |          |
 * |                    |                                     | `cessions_etat`        |          |
 * | avocat poursuivant | avocat si l'adresse est aussi celle | écarté                 | avocat   |
 * |                    | de l'avocat et que la source n'est  |                        |          |
 * |                    | ni `notaires` ni `cessions_etat`,   |                        |          |
 * |                    | sinon contact de l'annonce          |                        |          |
 * | inconnu            | notaire si la source est `notaires`,| service de l'État si   | avocat   |
 * |                    | sinon contact de l'annonce          | la source est          |          |
 * |                    |                                     | `cessions_etat`        |          |
 *
 * Source `agrasc`, cession de l'État ou organisateur inconnu : `contact` et `manager` sont l'organisateur.
 * Bloc `notary` : notaire d'une vente notariale ou sans organisateur déclaré, écarté sinon.
 *
 * « Contact de l'annonce » (`source_contact`) n'est jamais choisi seul devant un interlocuteur désigné.
 */
export function informationAgentListingBlockRole({
  block,
  organizerType,
  sourceName,
  lawyerAddress,
}: {
  block: InformationAgentListingBlockName;
  organizerType: InformationAgentOrganizerType;
  sourceName: string | null;
  /** L'adresse du bloc `contact` est aussi celle que l'annonce donne pour l'avocat. */
  lawyerAddress: boolean;
}): InformationAgentListingRole | null {
  const bySource = informationAgentSourceRole(sourceName);
  const stateSale = organizerType === "state_service" || organizerType === "unknown";
  if (block === "lawyer") {
    return organizerType === "notary" || organizerType === "state_service" ? null : LAWYER;
  }
  if (block === "notary") {
    return organizerType === "notary" || organizerType === "unknown" ? NOTARY : null;
  }
  if (stateSale && bySource === ORGANIZER) return ORGANIZER;
  if (block === "manager") return stateSale && bySource === STATE ? STATE : null;
  if (organizerType === "state_service") return null;
  if (organizerType === "pursuing_lawyer") return lawyerAddress && !bySource ? LAWYER : PLAIN;
  return bySource === NOTARY ? NOTARY : PLAIN;
}

/**
 * Rôle du contact porté par le champ `lawyer_contact`. Le nom du champ ne dit RIEN : le pipeline y projette
 * le contact de l'organisateur quel qu'il soit (avocat, notaire, service de l'État). Le rôle vient donc de
 * l'organisateur de la vente et de la source, jamais du mot « lawyer ».
 *
 * - vente notariale : notaire si la source est `notaires`, sinon contact de l'annonce ;
 * - cession de l'État : service de l'État si la source est `cessions_etat`, organisateur si elle est `agrasc`,
 *   sinon contact de l'annonce ;
 * - avocat poursuivant : avocat, sauf sur une source qui fixe son propre rôle (contact de l'annonce) ;
 * - organisateur inconnu, absent ou hors liste : le rôle de la source ; à défaut, avocat seulement si un
 *   bloc `lawyer` de l'annonce porte la même adresse ; sinon contact de l'annonce.
 */
export function informationAgentSaleFieldRole({
  organizerType,
  sourceName,
  lawyerAddress,
}: {
  organizerType: InformationAgentOrganizerType;
  sourceName: string | null;
  /** Un bloc `lawyer` de l'annonce porte cette adresse. */
  lawyerAddress: boolean;
}): InformationAgentListingRole {
  const bySource = informationAgentSourceRole(sourceName);
  switch (organizerType) {
    case "notary":
      return bySource === NOTARY ? NOTARY : PLAIN;
    case "state_service":
      return bySource === STATE || bySource === ORGANIZER ? bySource : PLAIN;
    case "pursuing_lawyer":
      return bySource ? PLAIN : LAWYER;
    case "unknown":
      return bySource ?? (lawyerAddress ? LAWYER : PLAIN);
  }
}

/**
 * Un rôle lu dans un texte libre (bloc, description) est-il celui de l'interlocuteur de cette vente ? Un avocat
 * cité dans une vente notariale ou une cession de l'État, ou un notaire cité dans une vente au tribunal, y
 * figure à un autre titre : il est écarté. Organisateur inconnu : rien n'est écarté sur ce critère.
 */
export function isInterlocutorRoleForSale(
  role: InformationAgentContactRole,
  organizerType: InformationAgentOrganizerType,
): boolean {
  if (organizerType === "notary") return role !== "lawyer";
  if (organizerType === "state_service") return role !== "lawyer" && role !== "notary";
  if (organizerType === "pursuing_lawyer") return role !== "notary";
  return true;
}

/** Professions en mots entiers, comme tous les motifs qui suivent, dans un texte passé par `plain`. LISTE FERMÉE. */
const NAMED_PROFESSION =
  /(?<commissaire_de_justice>\b(?:commissaire|huissier)s? de justice\b)|(?<notary>\b(?:notaires?|notariale?s?)\b)|(?<lawyer>\bavocate?s?\b)/g;

/** Le vendeur d'une licitation est aussi celui pour qui l'avocat poursuit : un intitulé qui le nomme n'écarte pas. */
const SELLER = "vendeurs?|venderesses?";
/** Personnes qu'une vente met en cause : jamais des interlocuteurs, pas plus que leur conseil. LISTE FERMÉE. */
const INVOLVED_PERSON =
  "partie saisie|debit(?:eur|rice)s?|proprietaires?|occupante?s?|locataires?|adjudicataires?|gardien(?:ne)?s?|concierges?|personnes? (?:condamnee|saisie)s?";
/** Copropriétaires d'un même bien : dans une licitation, leur avocat peut être celui qui poursuit la vente. */
const CO_OWNER = "heriti(?:er|ere)s?|epou(?:x|ses?)|indivisaires?";
/** Parties dont seul le conseil compte : seuls, ces mots s'adressent aussi aux acheteurs ou décrivent la procédure. */
const OPPOSING_PARTY =
  "defend(?:eur|eresse)s?|parties? (?:adverse|defenderesse)s?|adversaires?|creanciers? inscrits?|colicitants?|acquereurs?|vendeurs? particuliers?";
const COUNSEL = "(?:avocate?|conseil|notaire|huissier|commissaire de justice)s?";

/**
 * Conseil d'une partie : « avocat du débiteur », « avocat adverse », « locataire représenté par… », « propriétaire ou son
 * avocat ». Accord exigé pour « adverse » : « Cabinet d'avocats Adverse » est un nom.
 */
function counselOf(people: string): RegExp {
  return new RegExp(
    `\\b${COUNSEL} (?:du |de la |de l |des |de |d une? )(?:ancien(?:ne)?s? )?(?:${people}|${OPPOSING_PARTY}|saisie?s?(?! immobiliere))\\b` +
      "|\\b(?:(?:avocate?|conseil) adverse|(?:avocate?|conseil)s adverses)\\b" +
      `|\\b${COUNSEL} defend(?:eur|eresse)s?\\b` +
      `|\\b(?:${people})\\b(?:(?!poursuivant).)*\\b(?:(?:represente|assiste|defendu)e?s? par|(?:son|leurs?|dont l|dont le) ${COUNSEL})\\b`,
  );
}
const PARTY_COUNSEL_IN_TITLE = counselOf(INVOLVED_PERSON);
const CO_OWNER_COUNSEL_IN_TITLE = counselOf(CO_OWNER);

/** Qualités de celui qui poursuit la vente ou qui vend. LISTE FERMÉE. */
const SELLING_QUALITY =
  `(?:(?:partie|societe|creanci(?:er|ere)s?) )?(?:poursuivant|saisissant|requerant)e?s?|(?:(?:partie|societe) )?(?:${SELLER})` +
  "|liquidat(?:eur|rice)s?|mandataires? (?:judiciaires?(?! a la protection)|liquidateurs?)";
/** Créanciers qu'une vente a d'ordinaire pour poursuivants. LISTE FERMÉE. */
const SELLING_CREDITOR =
  "syndicats? (?:(?:principal|secondaire) )?(?:des coproprietaires|de (?:la )?copropriete)" +
  "|(?:societe )?(?:banque|caisse|credit(?![ -](?:preneur|bailleur)))s?|fonds communs? de titrisation";
/** Compléments d'« avocat » qui ne nomment personne : « du barreau de Paris », « de la cour ». LISTE FERMÉE. */
const NOT_A_CLIENT = "barreaux?|cour|ordre|permanence|vente|saisie immobiliere|affaires";

/**
 * « Avocat de X » où X n'est ni une partie qui poursuit la vente, ni un complément sans client : rien ne dit qu'il est
 * l'avocat de la vente. La qualité de X peut suivre son nom : « de la SELARL Y, liquidateur », « en qualité de ».
 */
const UNLISTED_CLIENT_IN_TITLE = new RegExp(
  "\\bavocate?s?(?: (?:postulant|plaidant|constitue|conseil)e?s?)* (?:du|des|de(?: la| l)?|d(?: une?)?) " +
    `(?!(?:la|l|une?) |(?:${NOT_A_CLIENT}|${SELLING_CREDITOR}|${SELLING_QUALITY})\\b` +
    `|[^,]*(?:, |,? (?:prise? )?(?:es|en(?: sa| leur)?)[ -]qualites? de )(?:${SELLING_QUALITY})\\b)`,
);

/** Mandataires de justice et syndics : professionnels, mais jamais l'avocat de la vente. */
const COURT_TRUSTEE =
  /\b(?:syndics?|liquidat(?:eur|rice)s?|mandataires? (?:judiciaires?|liquidateurs?|ad hoc)|administrat(?:eur|rice)s? (?:judiciaires?|provisoires?))\b/;

/**
 * Qualités qui écartent l'adresse OÙ QU'ELLES SOIENT dans ce que la même ligne ou la même phrase dit d'elle, avant ou
 * juste après. LISTE FERMÉE.
 */
const NON_INTERLOCUTOR_PATTERNS: readonly RegExp[] = [
  counselOf(`${INVOLVED_PERSON}|${CO_OWNER}|${SELLER}`),
  COURT_TRUSTEE,
  /\bsyndicat des coproprietaires\b/,
  /\bpartie saisie\b/,
  /\bdebit(?:eur|rice)s?\b/,
  /\bcreanciers? inscrits?\b/,
  /\blocataire\b/,
  /\boccupant\b/,
];
const NON_INTERLOCUTOR_FIELD =
  /syndic|debiteur|partie_saisie|liquidateur|mandataire|creancier_inscrit|locataire|occupant|colicitant|proprietaire|adjudicataire/;
const CONTEXT_WINDOW = 160;

function plain(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[’']/g, " ")
    .replace(/\s+/g, " ");
}

/** Fin de ligne ou de phrase ; le point d'une abréviation (« M. », « Tél. ») ne termine pas une phrase. */
const PHRASE_END = /[\n\r|;]|(?<!\b(?:mm?|mes?|mr|mmes?|mlle|dr|t[ée]l|av|bd))\.\s/i;

/** Ce qui précède l'adresse dans la même ligne ou la même phrase. Vide si l'adresse n'est pas dans le texte. */
function mentionBefore(value: string, email: string): string {
  const index = value.toLowerCase().indexOf(email.toLowerCase());
  if (index < 0) return "";
  return plain(
    value
      .slice(Math.max(0, index - CONTEXT_WINDOW), index)
      .split(PHRASE_END)
      .pop() ?? "",
  );
}

/**
 * Ce que la même phrase dit de l'adresse juste après elle, par segments (« x@… (Me Durand, notaire) »). Un segment
 * suivi de deux-points ou d'une autre adresse annonce la suite : il ne la qualifie pas.
 */
function mentionsAfter(value: string, email: string): string[] {
  const index = value.toLowerCase().indexOf(email.toLowerCase());
  if (index < 0) return [];
  const start = index + email.length;
  const rest = value.slice(start, start + CONTEXT_WINDOW).split(PHRASE_END)[0] ?? "";
  const next = rest.search(/:|[^\s<>()]+@/);
  const segments = plain(next < 0 ? rest : rest.slice(0, next)).split(/[,()–—/]|\s-\s/);
  return (next < 0 ? segments : segments.slice(0, -1)).map((segment) =>
    segment.trim().replace(/^(?:(?:en qualite de|pour|le|la|l|du|de|des) )+/, ""),
  );
}

/** Une partie nommée. « Le saisi » en est une ; « la saisie » est la procédure, sauf seule (« x@… (saisie) »). */
const NAMED_PARTY = new RegExp(
  `\\b(?:${INVOLVED_PERSON}|${CO_OWNER}|${SELLER}|(?:le|au|du) saisi|(?:les|aux|des) saisis)\\b|^saisie?s?(?: ?:)? ?$`,
);

/**
 * Qualités nommées dans une phrase. « huissier » seul n'y est une profession que parce que c'est une phrase : dans un
 * nom, c'est aussi un patronyme (`informationAgentTitleQuality`).
 */
const MENTIONED_QUALITY = new RegExp(
  `(?<party>${NAMED_PARTY.source})|${NAMED_PROFESSION.source}` +
    "|(?<huissier>\\bhuissiers?\\b)|(?<cabinet>\\bcabinets?\\b)",
  "g",
);

type Profession = "commissaire_de_justice" | "notary" | "lawyer";

/** Groupes nommés que `pattern` reconnaît dans le texte, dans l'ordre. */
function qualitiesIn<Quality extends string>(text: string, pattern: RegExp): Quality[] {
  return [...text.matchAll(pattern)].flatMap(
    ({ groups }) => Object.keys(groups ?? {}).filter((key) => groups?.[key]) as Quality[],
  );
}

type MentionedQuality = Profession | "party" | "cabinet";

function mentionedQualities(text: string): MentionedQuality[] {
  return qualitiesIn<MentionedQuality | "huissier">(text, MENTIONED_QUALITY).map((quality) =>
    quality === "huissier" ? "commissaire_de_justice" : quality,
  );
}

/**
 * L'adresse est-elle citée à un autre titre que celui d'interlocuteur de la vente ? `value` est le texte
 * complet où elle figure ; le reste du texte parle d'autre chose et ne la qualifie pas. Une partie nommée avant
 * l'adresse ne l'écarte que si elle est la dernière qualité nommée : « occupé par le propriétaire » décrit le bien.
 */
export function isNonInterlocutorMention(field: string, value: string, email: string): boolean {
  if (NON_INTERLOCUTOR_FIELD.test(plain(field).replace(/[\s.-]/g, "_"))) return true;
  const before = mentionBefore(value, email);
  const after = mentionsAfter(value, email);
  return (
    mentionedQualities(before).pop() === "party" ||
    [...NON_INTERLOCUTOR_PATTERNS, NAMED_PARTY].some((pattern) =>
      after.some((segment) => segment.search(pattern) === 0),
    ) ||
    NON_INTERLOCUTOR_PATTERNS.some((pattern) => pattern.test(before))
  );
}

/**
 * Ce que dit un nom affiché ou un intitulé : sa profession, `party_counsel` (conseil d'une autre partie),
 * `unestablished` (mandataire de justice, syndic, conseil de copropriétaires qui poursuivent peut-être, avocat d'un client
 * qui n'est pas dans la liste de ceux qui vendent), ou `null` s'il ne dit rien. « Avocat » l'emporte sur toute autre
 * profession du même nom, sinon la dernière nommée vaut. MIROIR de `title_quality`
 * (`services/data-pipeline/src/sources/licitor_extraction.py`), cas communs dans `tests/fixtures/professional_title_cases.json`.
 */
export type InformationAgentTitleQuality = Profession | "party_counsel" | "unestablished";

export function informationAgentTitleQuality(title: string): InformationAgentTitleQuality | null {
  const text = plain(title).trim();
  if (PARTY_COUNSEL_IN_TITLE.test(text)) return "party_counsel";
  if (CO_OWNER_COUNSEL_IN_TITLE.test(text) || UNLISTED_CLIENT_IN_TITLE.test(text)) {
    return "unestablished";
  }
  const professions = qualitiesIn<Profession>(text, NAMED_PROFESSION);
  if (professions.includes("lawyer")) return "lawyer";
  return professions.at(-1) ?? (COURT_TRUSTEE.test(text) ? "unestablished" : null);
}

/** Mots d'un intitulé qui ne sont pas le nom : civilités, formes d'exercice, professions, liaisons. */
const NOT_A_NAME = new Set(
  (
    "maitre maitres me mes mr mm mme mmes mlle monsieur madame mademoiselle messieurs mesdames scp sel selarl selas " +
    "selafa selurl aarpi sarl sas sasu eurl societe cabinet etude office avocat avocate avocats avocates conseil " +
    "conseils notaire notaires huissier huissiers commissaire commissaires justice associe associee associes associees " +
    "membre poursuivant poursuivante postulant plaidant constitue de du des la le les un une et ou en au aux par pour"
  ).split(" "),
);

/** Mots du nom que porte l'intitulé entier, et de sa première partie qui en a (« Maître X, membre de la SCP Y »). */
function nameWords(title: string): string[][] {
  const text = plain(title)
    .replace(/[–—]/g, "-")
    .replace(new RegExp(PARTY_COUNSEL_IN_TITLE, "g"), " ")
    .replace(/\b(?:barreau|a la cour)\b[^,;:|()]*/g, " ");
  const words = (part: string) =>
    (part.match(/[a-z0-9]+/g) ?? []).filter(
      (word) => word.length > 1 && !/^\d+$/.test(word) && !NOT_A_NAME.has(word),
    );
  const named = text
    .split(/[,;:|()]| - /)
    .map(words)
    .find((part) => part.length);
  return named ? [words(text), named] : [];
}

/**
 * Le conseil d'une autre partie peut-il être ce professionnel : les mots d'un nom sont-ils tous dans l'autre ?
 * Comparaison large, pour REFUSER une adresse seulement : « Maître Exemple » y est « Maître Jeanne Exemple ». Un intitulé
 * sans nom ne compare rien. MIROIR de `counsel_shares_name` (`licitor_extraction.py`), cas communs dans
 * `tests/fixtures/party_counsel_name_cases.json`.
 */
export function informationAgentCounselSharesName(
  counsel: string,
  name: string | null | undefined,
): boolean {
  const within = (left: string[], right: string[]) => left.every((word) => right.includes(word));
  const names = nameWords(name ?? "");
  return nameWords(counsel).some((left) =>
    names.some((right) => within(left, right) || within(right, left)),
  );
}

const OTHER_PARTY_TITLE = new RegExp(
  `^(?:(?:le|la|les|l) )?(?:${INVOLVED_PERSON}|${OPPOSING_PARTY}|saisie?s?(?! immobiliere))\\b`,
);

/**
 * Une ligne du champ de contact de l'avocat désigne-t-elle une autre partie ou son conseil ? Rien n'y dit où finit un
 * interlocuteur : la réponse vaut pour tout le champ.
 */
export function informationAgentFieldNamesOtherParty(value: string): boolean {
  return value
    .split(/[|;·\n\r]/)
    .some(
      (line) =>
        informationAgentTitleQuality(line) === "party_counsel" ||
        OTHER_PARTY_TITLE.test(plain(line).trim()),
    );
}

const ONE_PERSON_TITLE = /\b(?:me|maitre|m|mr|mme|mlle|monsieur|madame)\b/g;
const SEVERAL_PEOPLE_TITLE = /\b(?:mes|maitres|mm|mmes|messieurs|mesdames)\b/;
/** Ce qui fait d'un nom sans titre de personne celui d'une structure ou de plusieurs associés. */
const STRUCTURE_NAME =
  /&|\b(?:et|scp|sel|selarl|selas|selafa|selurl|aarpi|sarl|sas|sasu|eurl|etude|office|cabinet|societe|associes?|notaires|avocats|huissiers)\b/;

/**
 * La rubrique de contact nomme-t-elle UNE personne et sa profession ? `stated` est la profession que la rubrique désigne
 * elle-même (bloc avocat, bloc notaire, ligne du registre) ; l'intitulé l'emporte. Le nom d'une étude, d'un cabinet ou de
 * plusieurs associés ne nomme personne.
 */
export function informationAgentNamesProfessional(
  title: string | null,
  role: string,
  stated: string | null,
): boolean {
  if (!title || (informationAgentTitleQuality(title) ?? stated) !== role) return false;
  const text = plain(title).replaceAll(".", "");
  if (SEVERAL_PEOPLE_TITLE.test(text)) return false;
  const titles = text.match(ONE_PERSON_TITLE)?.length ?? 0;
  return titles === 1 || (titles === 0 && !STRUCTURE_NAME.test(text));
}

/** Une autre personne est nommée (« auprès de M. … ») : ce qui la précède ne la qualifie pas, sauf un libellé « … : ». */
const OTHER_PERSON = /(?<!:\s?)\b(?:m|mr|mme|mlle|monsieur|madame|mademoiselle)\b\.?\s/;

/** Un professionnel nommé par son titre. */
const TITLED_PERSON = /\b(?:mes?|maitres?)\b/;

/**
 * Profession que le texte donne au titulaire de l'adresse : la dernière personne ou qualité nommée avant elle ou, à
 * défaut, celle qui est écrite juste après. Seul contexte lu : « vente devant notaire » ailleurs dans le texte ne
 * qualifie pas l'adresse.
 */
export function informationAgentMentionedProfession(
  value: string,
  email: string,
): InformationAgentContactRole | null {
  const people = mentionBefore(value, email).split(OTHER_PERSON);
  const quality =
    mentionedQualities(people.at(-1) ?? "")
      .filter((mentioned) => mentioned !== "cabinet")
      .pop() ?? qualityAfter(value, email, people.length > 1);
  return !quality || quality === "party" || quality === "cabinet" ? null : quality;
}

/** Qualité écrite juste après l'adresse. « M. X, x@…, avocat Me Y » : celle de Me Y, pas de la personne déjà nommée. */
function qualityAfter(
  value: string,
  email: string,
  personNamed: boolean,
): MentionedQuality | undefined {
  const after = mentionsAfter(value, email);
  if (personNamed && after.some((segment) => TITLED_PERSON.test(segment))) return undefined;
  const segment = after.find((text) => text.search(MENTIONED_QUALITY) === 0);
  return mentionedQualities(segment ?? "")[0];
}

/** L'adresse est-elle celle d'un « cabinet », nommé juste avant elle ? Mot d'usage des avocats, pas une profession. */
export function isInformationAgentCabinetMention(value: string, email: string): boolean {
  return mentionBefore(value, email).includes("cabinet");
}
