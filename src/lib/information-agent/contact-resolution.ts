/**
 * Résolution des destinataires de l'agent d'information à partir des données déjà collectées d'une vente.
 * MODULE PUR : aucun accès réseau ni base. Le registre des contacts, les oppositions et les écritures sont
 * dans `contacts.ts`.
 */
import type { Json } from "@/integrations/supabase/types";
import type { AuctionSale } from "@/lib/types";
import type {
  InformationAgentAddressObserver,
  InformationAgentAddressSourceKind,
} from "@/lib/information-agent-compliance";
import {
  INFORMATION_AGENT_STRUCTURE_KIND_BY_ROLE,
  informationAgentAddressKind,
  isInformationAgentContactRole,
  ownMailDomainOf,
  type InformationAgentAddressKind,
  type InformationAgentContactRole,
  type InformationAgentStructureKind,
} from "@/lib/information-agent/contact-structure";
import { normalizedEmail } from "@/lib/information-agent/email-address";
import { emailRecallsName } from "@/lib/information-agent/firm-site-extract";
import {
  completedInformationAgentName,
  normalizeInformationAgentIdentityName,
} from "@/lib/information-agent/identity";
import { normalizedEmailsInText, replaceEmailsInText } from "@/lib/information-agent/email-in-text";
import { isInformationAgentExcludedAddress } from "@/lib/information-agent/excluded-addresses";
import {
  informationAgentCounselSharesName,
  informationAgentFieldNamesOtherParty,
  informationAgentImpliedOrganizerType,
  informationAgentListingBlockRole,
  informationAgentMentionedProfession,
  informationAgentOperatorContactRole,
  informationAgentSaleFieldRole,
  informationAgentSourceRole,
  informationAgentNamesProfessional,
  informationAgentTitleQuality,
  isInformationAgentCabinetMention,
  isInformationAgentOperatorContactsField,
  isInterlocutorRoleForSale,
  isNonInterlocutorMention,
  readInformationAgentOrganizerType,
  type InformationAgentListingBlockName,
  type InformationAgentListingContactBlock,
  type InformationAgentOrganizerType,
} from "@/lib/information-agent/listing-contacts";

export type InformationAgentRecipientKind =
  | "source_lawyer"
  | "source_contact"
  | "manual_professional";

export type { InformationAgentContactRole };

export type InformationAgentContactProvenance = {
  kind: "sale_field" | "source_block" | "source_text" | "agent_search" | "court_registry";
  field: string;
  sourceName: string | null;
  sourceUrl: string | null;
};

/**
 * Source typée d'une adresse retenue (art. 14(2)(f) RGPD) : nature, URL exacte, date de relevé et
 * auteur. Une adresse lue dans les données de l'annonce (découverte actuelle) est une
 * `sale_listing` relevée par l'agent ; une recherche ultérieure fournit les autres types.
 */
export type InformationAgentContactSource = {
  kind: InformationAgentAddressSourceKind;
  /** Nom de l'annuaire, obligatoire pour `official_directory`. */
  directoryName?: string | null;
  url: string | null;
  observedAt: string;
  observedBy: InformationAgentAddressObserver;
  /** Administrateur auteur du relevé (`observedBy: "admin"`). */
  observedByUserId?: string | null;
};

export type InformationAgentContactCandidate = {
  email: string;
  name: string | null;
  role: InformationAgentContactRole;
  recipientKind: Extract<InformationAgentRecipientKind, "source_lawyer" | "source_contact">;
  confidence: "high" | "medium" | "low";
  score: number;
  provenance: InformationAgentContactProvenance[];
  /** Source typée ; par défaut l'annonce de la vente, relevée par l'agent à l'enregistrement. */
  source?: InformationAgentContactSource;
  /** Clés d'identité du professionnel (opposition par identité). */
  identityKeys?: string[];
  /** Règle d'appariement de la recherche automatique (`same_name_and_phone`, `generic`…). */
  matchRule?: string;
  /** Structure de l'interlocuteur, quand l'annonce la désigne (cabinet, office notarial, service de l'État). */
  structureKind?: InformationAgentStructureKind | null;
  /** Adresse générique de la structure ou adresse nominative (`contact-structure.ts`). */
  addressKind?: InformationAgentAddressKind;
  /** Code de l'office notarial publié par l'annonce (CRPCEN), pour un notaire seulement. */
  officeCode?: string | null;
  /**
   * Une même rubrique de contact (champ ou bloc de la vente, registre interne, jamais un texte libre) donne le nom ET la
   * profession retenus (`informationAgentNamesProfessional`). Lu par le pilote pour une messagerie grand public.
   */
  namedInContactField?: boolean;
};

/** Motifs pour lesquels une adresse présente dans l'annonce n'est pas retenue (comptages de la mesure à blanc). */
export type InformationAgentContactRefusal =
  | "excluded_address"
  | "not_sale_interlocutor"
  | "role_not_sale_interlocutor"
  | "nominative_other_person";

export type InformationAgentContactResolution = {
  candidates: InformationAgentContactCandidate[];
  /** Nombre d'adresses écartées, par motif. Aucune adresse. */
  refused: Partial<Record<InformationAgentContactRefusal, number>>;
  /** Adresses écartées ; l'une d'elles peut rester candidate par un autre champ de l'annonce. */
  refusedAddresses: ReadonlySet<string>;
  /** Organisateur de la vente retenu pour fixer les rôles. */
  organizerType: InformationAgentOrganizerType;
  /** Source de l'annonce de la vente (`notaires`, `cessions_etat`, `licitor`…). */
  sourceName: string | null;
  /** Code d'office de la vente, quand ses blocs n'en publient qu'un seul ; sinon `null`. */
  officeCode: string | null;
};

/** Champ de provenance d'une adresse lue au registre interne (relevée par le pipeline, jamais publiée). */
export const INFORMATION_AGENT_REGISTRY_PROVENANCE_FIELD = "information_agent_contacts";

/**
 * Canal d'observation des adresses que le pipeline relève pour l'agent sans jamais les publier
 * (email Licitor décodé, `metadata.observation_channel`). Miroir de `OBSERVATION_CHANNEL` dans
 * `services/data-pipeline/src/storage/internal_contacts.py`.
 */
export const INFORMATION_AGENT_PIPELINE_CHANNEL = "licitor_cloudflare_decoded";

/**
 * Canal de l'adresse du cabinet poursuivant décodée sur Avoventes, avec l'accord écrit du site : hors du réglage
 * Licitor, soumise à tous les autres contrôles du pilote. Miroir de `AVOVENTES_CHANNEL` du même fichier Python.
 */
export const INFORMATION_AGENT_AVOVENTES_CHANNEL = "avoventes_script_decoded";

/**
 * Canal de la personne qui suit la vente (négociateur d'une étude, responsable chez l'opérateur), relevée quand
 * l'annonce ne donne rien d'autre. Miroir de `NAMED_PERSON_CHANNEL` du même fichier Python.
 */
export const INFORMATION_AGENT_NAMED_PERSON_CHANNEL = "listing_named_person";

/** Canaux du registre interne que le résolveur lit. RÈGLE LIÉE : le filtre SQL de `admin_information_agent_queue`. */
export const INFORMATION_AGENT_REGISTRY_CHANNELS = [
  INFORMATION_AGENT_PIPELINE_CHANNEL,
  INFORMATION_AGENT_AVOVENTES_CHANNEL,
  INFORMATION_AGENT_NAMED_PERSON_CHANNEL,
] as const;

/**
 * Suffixe du canal d'une adresse que sa propre annonce, relue en entier, ne donne plus : elle ne sert plus. Miroir de
 * `_SUPERSEDED_SUFFIX` du même fichier Python.
 */
export const INFORMATION_AGENT_SUPERSEDED_CHANNEL_SUFFIX = "_superseded";

/** La ligne du registre (`metadata`) porte-t-elle une adresse que son annonce ne donne plus ? */
export function isSupersededInformationAgentContact(metadata: unknown): boolean {
  const channel = (metadata as { observation_channel?: unknown } | null | undefined)
    ?.observation_channel;
  return (
    typeof channel === "string" && channel.endsWith(INFORMATION_AGENT_SUPERSEDED_CHANNEL_SUFFIX)
  );
}

/**
 * Origines d'une adresse que l'agent a retrouvée lui-même (`address-search.ts`) ; une adresse saisie par l'équipe ou lue
 * dans un annuaire n'en est pas. RÈGLE LIÉE : file `admin_information_agent_queue` (migration 20270105002700) et
 * première collecte (migration 20270105003300).
 */
export const INFORMATION_AGENT_SEARCHED_SOURCE_KINDS = ["other_listing", "firm_website"] as const;
export type InformationAgentSearchedSourceKind =
  (typeof INFORMATION_AGENT_SEARCHED_SOURCE_KINDS)[number];

export function isInformationAgentSearchedSourceKind(
  kind: unknown,
): kind is InformationAgentSearchedSourceKind {
  return (INFORMATION_AGENT_SEARCHED_SOURCE_KINDS as readonly unknown[]).includes(kind);
}

/**
 * Adresse conservée uniquement dans le registre interne (`information_agent_contacts`, service_role), relevée par le
 * pipeline ou retrouvée par l'agent : elle ne figure ni dans la vente ni dans ses blocs.
 */
export type InformationAgentRegistryContact = {
  email: string;
  displayName: string | null;
  role: string;
  sourceName: string | null;
  sourceUrl: string | null;
  observedAt: string | null;
  /** Personne qui suit la vente : retenue seulement si l'annonce ne donne aucune autre adresse. */
  namedPerson?: boolean;
  /** Adresse décodée sur Licitor : le pilote ne l'admet que si son réglage l'ouvre. */
  licitorDecoded?: boolean;
  /** Adresse retrouvée par l'agent : retenue seulement si rien d'autre n'en donne une. */
  searchedKind?: InformationAgentSearchedSourceKind;
};

/**
 * Vente lue par le résolveur ; `source_block_urls` (chargeur admin) précise l'URL de chaque bloc et
 * `registry_contacts` porte les adresses du registre interne pour cette vente.
 */
export type InformationAgentContactSale = AuctionSale & {
  source_block_urls?: Record<string, string | null> | null;
  registry_contacts?: readonly InformationAgentRegistryContact[] | null;
  /** Blocs de contact de `source_property_features` (vente et observations), lus par le chargeur admin. */
  listing_contact_blocks?: readonly InformationAgentListingContactBlock[] | null;
  /** `organizer_type` de la procédure de vente ; à défaut, lu dans `sale_procedure`. */
  information_agent_organizer_type?: InformationAgentOrganizerType | null;
};

/**
 * Finds contacts already present in the collected listing payload.
 *
 * This is deliberately source-data-only: it never performs a network lookup
 * and it keeps enough provenance for an admin to understand why a contact was
 * suggested before approving a request.
 */
export function discoverInformationAgentContacts(
  sale: InformationAgentContactSale,
): InformationAgentContactCandidate[] {
  return resolveInformationAgentListingContacts(sale).candidates;
}

/**
 * Score d'une adresse que l'annonce associe à l'interlocuteur de la vente : champ `lawyer_contact`, bloc de
 * contact de `source_property_features`, adresse du registre interne (relevée dans l'annonce par le pipeline).
 */
const LISTING_CONTACT_SCORE = 100;
/**
 * Score d'un contact structuré (bloc `contact`, liste de l'opérateur) dont le rôle n'est pas établi : jamais choisi
 * seul devant un interlocuteur désigné.
 */
const LISTING_PLAIN_CONTACT_SCORE = 76;
/** Bloc en texte libre qui nomme, à côté de l'adresse, le professionnel à qui elle appartient. */
const NAMED_PROFESSIONAL_SCORE = 88;
/** Bloc dont rien ne dit à qui appartient l'adresse : confiance basse, jamais choisi seul. */
const UNQUALIFIED_BLOCK_SCORE = 52;
/** Un rôle établi vaut quatre points de plus qu'un simple contact de l'annonce. */
const ESTABLISHED_ROLE_BONUS = 4;
/** Écart de score qui fait choisir un contact seul, et que la préférence générique donne à l'adresse générique. */
const INFORMATION_AGENT_SELECTION_MARGIN = 12;
/** Profession que la rubrique désigne elle-même ; les blocs `contact` et `manager` n'en désignent aucune. */
const BLOCK_PROFESSION: Partial<Record<InformationAgentListingBlockName, string>> = {
  lawyer: "lawyer",
  notary: "notary",
};
const LISTING_BLOCK_NAMES: readonly InformationAgentListingBlockName[] = [
  "contact",
  "manager",
  "lawyer",
  "notary",
];
/** Champs en texte libre : leur nom ne dit ni le rôle ni la valeur de l'adresse, qui peut être celle d'un particulier. */
const FREE_TEXT_FIELD = /organisat|visite|vendeur/;

function scoreForRole(base: number, role: InformationAgentContactRole): number {
  return base + (role === "source_contact" ? 0 : ESTABLISHED_ROLE_BONUS);
}

/**
 * Même lecture que `discoverInformationAgentContacts`, avec le compte des adresses écartées et leur motif.
 *
 * Trois lectures, dans cet ordre :
 * 1. les blocs de contact de l'annonce (`source_property_features` : notaire, service de l'État, organisateur, avocat),
 *    avec le rôle que la vente leur donne (`informationAgentListingBlockRole`) ;
 * 2. le champ `lawyer_contact` (rôle : `informationAgentSaleFieldRole`), les blocs cités et les descriptions ;
 * 3. le registre interne (adresses relevées par le pipeline), filtré comme les blocs ; la personne qui suit la vente
 *    n'y est lue que si aucune autre adresse n'a été retenue.
 * Puis trois règles : le code d'office unique d'une vente notariale vaut pour tous ses notaires, dans un même bloc de
 * contact l'adresse générique passe devant la nominative, et un nom d'avocat incomplet prend celui de la même annonce.
 */
export function resolveInformationAgentListingContacts(
  sale: InformationAgentContactSale,
): InformationAgentContactResolution {
  const sourceName = cleanContactValue(sale.source_name ?? sale.primary_source);
  const sourceUrl = firstSourceUrl(sale);
  const organizerType =
    sale.information_agent_organizer_type ?? readInformationAgentOrganizerType(sale.sale_procedure);
  // Pour dire qui est l'interlocuteur dans un texte libre ou au registre, l'organisateur non déclaré est
  // celui que la source implique : une annonce de `notaires` est une vente notariale, une annonce de
  // `cessions_etat` une cession. Un « avocat » y est refusé comme quand l'organisateur est déclaré.
  const interlocutorOrganizer = informationAgentImpliedOrganizerType(organizerType, sourceName);
  const refused: InformationAgentContactResolution["refused"] = {};
  const refusedAddresses = new Set<string>();
  const refuse = (reason: InformationAgentContactRefusal, email: string) => {
    refused[reason] = (refused[reason] ?? 0) + 1;
    refusedAddresses.add(email);
  };
  const byEmail = new Map<string, InformationAgentContactCandidate>();
  /**
   * Adresses données ensemble par l'annonce pour un même interlocuteur : un bloc de contact, ou le champ
   * `lawyer_contact`. Seul ce lien établit qu'une adresse générique est celle de la structure de la personne
   * nommée ; un domaine commun ou une mention dans un texte libre ne l'établit pas.
   */
  const groups = new Map<string, Set<string>>();
  const group = (key: string, email: string) => {
    const members = groups.get(key) ?? new Set<string>();
    members.add(email);
    groups.set(key, members);
  };

  // 1. Blocs de contact de l'annonce.
  const blocks = sale.listing_contact_blocks ?? [];
  const lawyerBlockAddresses = new Set(
    blocks.flatMap((block) => block.lawyer.map((record) => record.email)),
  );
  const lawyerAddresses = new Set([
    ...normalizedEmailsInText(sale.lawyer_contact),
    ...lawyerBlockAddresses,
  ]);
  const titles = saleLawyerTitles(sale);
  for (const email of titles.partyCounsel) refuse("not_sale_interlocutor", email);
  /** Une adresse d'« avocat » que son intitulé dément reste un contact de l'annonce. */
  const establishedRole = (email: string, role: InformationAgentContactRole) =>
    role === "lawyer" && titles.unestablished.has(email) ? "source_contact" : role;
  const accepted = new Set<string>();
  const otherPeople = new Set<string>();
  const refusedNotaries = new Set<string>();
  blocks.forEach((block, blockIndex) => {
    for (const blockName of LISTING_BLOCK_NAMES) {
      for (const record of block[blockName] ?? []) {
        if (titles.partyCounsel.has(record.email)) continue;
        const listingRole = informationAgentListingBlockRole({
          block: blockName,
          organizerType,
          sourceName: block.sourceName,
          lawyerAddress: lawyerAddresses.has(record.email),
        });
        if (!listingRole) {
          refuse("role_not_sale_interlocutor", record.email);
          if (
            blockName === "notary" &&
            !(organizerType === "pursuing_lawyer" && record.alsoLawyer)
          ) {
            refusedNotaries.add(record.email);
          }
          continue;
        }
        if (isInformationAgentExcludedAddress(record.email)) {
          refuse("excluded_address", record.email);
          continue;
        }
        // Adresse nominative d'une autre personne que le contact nommé par l'annonce : jamais retenue.
        if (record.addressKind === "nominative" && !record.principal) {
          otherPeople.add(record.email);
          continue;
        }
        accepted.add(record.email);
        const role = establishedRole(record.email, listingRole.role);
        group(`block|${blockIndex}|${blockName}`, record.email);
        upsertContactCandidate(byEmail, {
          email: record.email,
          name: record.name,
          role,
          structureKind: role === listingRole.role ? listingRole.structureKind : null,
          officeCode: listingRole.role === "notary" ? block.officeCode : null,
          addressKind: record.addressKind,
          namedInContactField: informationAgentNamesProfessional(
            record.name,
            role,
            BLOCK_PROFESSION[blockName] ?? null,
          ),
          score: scoreForRole(
            listingRole.role === "source_contact"
              ? LISTING_PLAIN_CONTACT_SCORE
              : LISTING_CONTACT_SCORE,
            role,
          ),
          provenance: {
            kind: "source_block",
            field: record.field,
            sourceName: block.sourceName ?? sourceName,
            sourceUrl: safeSourceUrlOrNull(block.sourceUrl) ?? sourceUrl,
          },
        });
      }
    }
  });
  // Écartée partout, y compris si un bloc cité, une description ou le registre la répète.
  const barred = new Set([...otherPeople].filter((email) => !accepted.has(email)));
  for (const email of barred) refuse("nominative_other_person", email);
  // Le notaire d'une vente au tribunal, que `contact` et `lawyer_contact` répètent faute d'avocat publié : le champ
  // fermé dit sa profession, aucun autre champ n'en fait un avocat. Une adresse que le bloc avocat porte aussi reste la sienne.
  for (const email of refusedNotaries) {
    barred.add(email);
    byEmail.delete(email);
  }

  // 2. Champ de la vente, blocs cités et descriptions.
  for (const email of titles.partyCounsel) barred.add(email);
  const observations: ContactObservation[] = [];
  addContactObservation(observations, {
    value: sale.lawyer_contact,
    kind: "sale_field",
    field: "lawyer_contact",
    sourceName,
    sourceUrl,
    name: cleanContactValue(sale.lawyer_name),
    score: LISTING_CONTACT_SCORE,
  });

  collectSourceBlockContacts(
    observations,
    sale.source_blocks,
    "source_blocks",
    sourceName,
    sourceUrl,
  );
  collectSourceBlockContacts(
    observations,
    sale.source_blocks_by_source,
    "source_blocks_by_source",
    sourceName,
    sourceUrl,
    sale.source_block_urls ?? null,
  );

  addContactObservation(observations, {
    value: sale.source_description,
    kind: "source_text",
    field: "source_description",
    sourceName,
    sourceUrl,
    score: 42,
  });
  if (sale.description !== sale.source_description) {
    addContactObservation(observations, {
      value: sale.description,
      kind: "source_text",
      field: "description",
      sourceName,
      sourceUrl,
      score: 35,
    });
  }

  for (const observation of observations) {
    for (const email of normalizedEmailsInText(observation.value)) {
      if (barred.has(email)) continue;
      if (isInformationAgentExcludedAddress(email)) {
        refuse("excluded_address", email);
        continue;
      }
      // La liste de l'opérateur reprend toutes les adresses de sa page : ce que la page dit de chacune prime.
      if (observation.operatorContact && !isOperatorInterlocutor(observations, email)) {
        refuse("not_sale_interlocutor", email);
        continue;
      }
      // Champ dont la source fixe le sens : son rôle ne se lit pas dans le texte.
      const designated = observation.operatorContact
        ? informationAgentOperatorContactRole(email)
        : observation.kind === "sale_field"
          ? informationAgentSaleFieldRole({
              organizerType,
              sourceName,
              lawyerAddress: lawyerBlockAddresses.has(email),
            })
          : null;
      // Rôle lu dans le texte ; il sert d'abord à écarter qui n'est pas l'interlocuteur de la vente.
      const textRole = designated ? null : contactRoleInText(observation, email);
      const role = establishedRole(
        email,
        designated?.role ?? textRoleForSource(textRole ?? "source_contact", observation.sourceName),
      );
      if (observation.kind === "sale_field") {
        // Deux adresses du champ ne sont celles d'une même structure que si elles partagent le même domaine
        // propre : « jean.dupont@cabinet-a » et « contact@cabinet-b » restent à départager par
        // l'administrateur.
        const domain = ownMailDomainOf(email);
        if (domain) group(`sale_field|${domain}`, email);
      } else if (!designated) {
        if (
          isNonInterlocutorMention(observation.field, String(observation.value), email) ||
          (isLawyerField(observation) &&
            informationAgentFieldNamesOtherParty(String(observation.value)))
        ) {
          refuse("not_sale_interlocutor", email);
          continue;
        }
        if (!isInterlocutorRoleForSale(textRole ?? role, interlocutorOrganizer)) {
          refuse("role_not_sale_interlocutor", email);
          continue;
        }
      }
      upsertContactCandidate(byEmail, {
        email,
        name: observation.name ?? null,
        role,
        structureKind: role === designated?.role ? designated.structureKind : null,
        officeCode: null,
        namedInContactField:
          observation.kind === "sale_field" &&
          informationAgentNamesProfessional(observation.name ?? null, role, "lawyer"),
        score: scoreForRole(
          observation.operatorContact && role === "source_contact"
            ? LISTING_PLAIN_CONTACT_SCORE
            : role !== "source_contact" && isFreeTextField(observation.field)
              ? NAMED_PROFESSIONAL_SCORE
              : observation.score,
          role,
        ),
        provenance: {
          kind: observation.kind,
          field: observation.field,
          sourceName: observation.sourceName,
          sourceUrl: observation.sourceUrl,
        },
      });
    }
  }

  // 3. Registre interne, avec le même filtre de rôle que les blocs de l'annonce. Même page et même intitulé : même bloc.
  const registryGroups = new Map<string, Set<string>>();
  const readRegistry = (contacts: readonly InformationAgentRegistryContact[]) => {
    for (const contact of contacts) {
      const email = normalizedEmail(contact.email);
      if (!email || barred.has(email)) continue;
      // Le professionnel que la vente publie est le conseil d'une autre partie : une adresse relevée sous un intitulé plus
      // ancien, ou retrouvée à son nom, peut être la sienne.
      const role =
        titles.publishesPartyCounsel || titles.servesOtherParty(contact.displayName)
          ? null
          : registryContactRole(contact);
      if (!role) refuse("not_sale_interlocutor", email);
      else if (!isInterlocutorRoleForSale(role, interlocutorOrganizer)) {
        refuse("role_not_sale_interlocutor", email);
      } else {
        // Un intitulé qui dément la profession de la ligne (notaire, commissaire de justice) ne l'établit pas.
        const quality = informationAgentTitleQuality(contact.displayName ?? "");
        const contradicted = quality !== null && quality !== role;
        const retained = contradicted ? "source_contact" : establishedRole(email, role);
        addRegistryContact(byEmail, contact, email, retained);
        const title = cleanContactValue(contact.displayName);
        if (title && contact.sourceUrl) {
          const key = JSON.stringify([contact.sourceUrl, title]);
          registryGroups.set(key, (registryGroups.get(key) ?? new Set<string>()).add(email));
        }
      }
    }
  };
  const registry = sale.registry_contacts ?? [];
  readRegistry(registry.filter((contact) => !contact.namedPerson && !contact.searchedKind));
  if (!byEmail.size) readRegistry(registry.filter((contact) => contact.namedPerson));
  if (!byEmail.size) readRegistry(registry.filter((contact) => contact.searchedKind));

  // Les blocs de l'annonce ne publient qu'un seul code d'office : c'est l'office de la vente, donc celui de
  // tout notaire retenu, que son adresse vienne d'un bloc, du champ, d'un texte ou du registre, et quel que
  // soit l'organisateur déclaré (une annonce de `notaires` sans `organizer_type` reste celle d'un office).
  const publishedOfficeCodes = new Set(
    blocks.flatMap((block) => (block.officeCode ? [block.officeCode] : [])),
  );
  const officeCode =
    publishedOfficeCodes.size === 1 ? ([...publishedOfficeCodes][0] ?? null) : null;
  for (const candidate of byEmail.values()) {
    candidate.addressKind ??= informationAgentAddressKind(candidate.email);
    if (officeCode && candidate.role === "notary") candidate.officeCode ??= officeCode;
  }
  for (const members of groups.values()) preferGenericAddress(byEmail, members);
  for (const members of registryGroups.values()) {
    preferGenericAddress(byEmail, members);
    preferPublishedNameAddress(byEmail, members, sale.lawyer_name);
  }
  completeLawyerNames(byEmail.values(), sale);

  return {
    candidates: [...byEmail.values()].sort(
      (left, right) => right.score - left.score || left.email.localeCompare(right.email),
    ),
    refused,
    refusedAddresses,
    organizerType,
    sourceName,
    officeCode,
  };
}

/**
 * Adresses de l'« avocat » de l'annonce (`lawyer_contact`, bloc avocat) dont l'intitulé dit qu'il est le conseil d'une
 * autre partie, ou n'établit pas son rôle. Le nom de la vente vaut aussi pour le bloc qui nomme la même personne.
 * `publishesPartyCounsel` : le nom ou le contact publié est celui de ce conseil, qu'il porte une adresse ou non, ou une autre
 * rubrique avocat donne cette qualité au même nom. `servesOtherParty` : la même question pour un autre nom.
 */
function saleLawyerTitles(sale: InformationAgentContactSale) {
  const partyCounsel = new Set<string>();
  const unestablished = new Set<string>();
  const read = (email: string, title: string | null | undefined) => {
    const quality = informationAgentTitleQuality(title ?? "");
    if (quality === "party_counsel") partyCounsel.add(email);
    if (quality === "unestablished") unestablished.add(email);
  };
  const counsels = partyCounselNames(sale);
  const servesOtherParty = (name: string | null | undefined) =>
    counsels.some((counsel) => informationAgentCounselSharesName(counsel, name));
  const otherParty =
    informationAgentFieldNamesOtherParty(sale.lawyer_contact ?? "") ||
    servesOtherParty(sale.lawyer_name);
  for (const email of normalizedEmailsInText(sale.lawyer_contact)) {
    read(email, sale.lawyer_name);
    if (otherParty) partyCounsel.add(email);
  }
  const saleName = new Set(normalizeInformationAgentIdentityName(sale.lawyer_name).split(" "));
  for (const { email, name } of (sale.listing_contact_blocks ?? []).flatMap(
    ({ lawyer }) => lawyer,
  )) {
    read(email, name);
    if (servesOtherParty(name)) partyCounsel.add(email);
    const words = normalizeInformationAgentIdentityName(name).split(" ").filter(Boolean);
    if (words.every((word) => saleName.has(word))) read(email, sale.lawyer_name);
  }
  const publishesPartyCounsel =
    otherParty || informationAgentTitleQuality(sale.lawyer_name ?? "") === "party_counsel";
  return { partyCounsel, unestablished, publishesPartyCounsel, servesOtherParty };
}

/**
 * Noms que les rubriques avocat de l'annonce (bloc structuré, bloc cité) donnent au conseil d'une autre partie. Si la ligne
 * de sa qualité ne le nomme pas, toutes les lignes de la rubrique comptent.
 */
function partyCounselNames(sale: InformationAgentContactSale): string[] {
  const titles = [
    sale.lawyer_name ?? "",
    ...(sale.listing_contact_blocks ?? []).flatMap(({ lawyer }) =>
      lawyer.map(({ name }) => name ?? ""),
    ),
    ...lawyerBlockTexts(sale.source_blocks),
    ...lawyerBlockTexts(sale.source_blocks_by_source),
  ];
  return titles.flatMap((title) => {
    const lines = replaceEmailsInText(title, " ").split(/[|;\n\r]/);
    const counsels = lines.filter((line) => informationAgentTitleQuality(line) === "party_counsel");
    const named = counsels.filter((line) => informationAgentCounselSharesName(line, line));
    return named.length || !counsels.length ? named : lines;
  });
}

function lawyerBlockTexts(value: unknown, field = ""): string[] {
  if (typeof value === "string") return /avocat|lawyer/.test(field) ? [value] : [];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => lawyerBlockTexts(child, key));
}

/**
 * Rôle lu dans un texte libre (bloc cité, description), corrigé par la source : `notaires` ne publie que des
 * notaires et `cessions_etat` que des services de l'État. Les mots « cabinet » ou « avocat » d'un de leurs
 * textes ne font donc jamais un avocat : l'adresse reste un contact de l'annonce, à confirmer.
 */
function textRoleForSource(
  role: InformationAgentContactRole,
  sourceName: string | null,
): InformationAgentContactRole {
  return role === "lawyer" && informationAgentSourceRole(sourceName) ? "source_contact" : role;
}

function recipientKindForRole(
  role: InformationAgentContactRole,
): InformationAgentContactCandidate["recipientKind"] {
  return role === "lawyer" ? "source_lawyer" : "source_contact";
}

/** Ajoute une adresse ou complète celle déjà connue : la meilleure observation fixe le score et le rôle. */
function upsertContactCandidate(
  byEmail: Map<string, InformationAgentContactCandidate>,
  observed: {
    email: string;
    name: string | null;
    role: InformationAgentContactRole;
    structureKind: InformationAgentStructureKind | null;
    officeCode: string | null;
    /** Nature désignée par l'annonce (boîte de service) ; absente : lue dans l'adresse à la fin. */
    addressKind?: InformationAgentAddressKind;
    namedInContactField: boolean;
    score: number;
    provenance: InformationAgentContactProvenance;
  },
) {
  const current = byEmail.get(observed.email);
  if (!current) {
    byEmail.set(observed.email, {
      email: observed.email,
      name: observed.name,
      role: observed.role,
      recipientKind: recipientKindForRole(observed.role),
      confidence: confidenceForContactScore(observed.score),
      score: observed.score,
      provenance: [observed.provenance],
      ...(observed.structureKind ? { structureKind: observed.structureKind } : {}),
      ...(observed.officeCode ? { officeCode: observed.officeCode } : {}),
      ...(observed.addressKind ? { addressKind: observed.addressKind } : {}),
      ...(observed.namedInContactField ? { namedInContactField: true } : {}),
    });
    return;
  }
  if (!current.provenance.some((item) => sameContactProvenance(item, observed.provenance))) {
    current.provenance.push(observed.provenance);
  }
  if (observed.score > current.score) {
    if (current.role !== observed.role) delete current.namedInContactField;
    current.score = observed.score;
    current.confidence = confidenceForContactScore(observed.score);
    current.role = observed.role;
    current.recipientKind = recipientKindForRole(observed.role);
    current.structureKind = observed.structureKind ?? undefined;
  } else if (!current.structureKind && observed.structureKind && current.role === observed.role) {
    current.structureKind = observed.structureKind;
  }
  if (!current.officeCode && observed.officeCode) current.officeCode = observed.officeCode;
  if (!current.addressKind && observed.addressKind) current.addressKind = observed.addressKind;
  if (!current.name && observed.name) current.name = observed.name;
  if (observed.namedInContactField) markNamedInContactField(current, observed);
}

/** La rubrique nomme la personne et la profession RETENUES : un autre nom ou un autre rôle ne dit rien d'elles. */
function markNamedInContactField(
  candidate: InformationAgentContactCandidate,
  observed: { name: string | null; role: InformationAgentContactRole },
) {
  if (
    candidate.role === observed.role &&
    normalizeInformationAgentIdentityName(candidate.name) ===
      normalizeInformationAgentIdentityName(observed.name)
  ) {
    candidate.namedInContactField = true;
  }
}

/**
 * Règle de préférence entre les adresses que l'annonce donne ENSEMBLE pour un même interlocuteur (même bloc
 * de contact, ou champ `lawyer_contact`) : la meilleure adresse générique passe devant la meilleure
 * nominative, avec l'écart qui la fait choisir seule. Rien n'est transféré d'une adresse à l'autre : le rôle
 * de chacune vient du bloc, le nom du professionnel reste attaché à son adresse nominative.
 */
function preferGenericAddress(
  byEmail: Map<string, InformationAgentContactCandidate>,
  members: ReadonlySet<string>,
) {
  const ranked = [...members]
    .map((email) => byEmail.get(email))
    .filter((candidate): candidate is InformationAgentContactCandidate => Boolean(candidate))
    .sort((left, right) => right.score - left.score || left.email.localeCompare(right.email));
  const generic = ranked.find((candidate) => candidate.addressKind === "generic");
  const nominative = ranked.find((candidate) => candidate.addressKind === "nominative");
  if (!generic || !nominative) return;
  const preferred = nominative.score + INFORMATION_AGENT_SELECTION_MARGIN;
  if (generic.score < preferred) {
    generic.score = preferred;
    generic.confidence = confidenceForContactScore(preferred);
  }
}

/** Sans adresse générique dans le bloc, la SEULE qui porte le nom du professionnel publié passe devant les autres. */
function preferPublishedNameAddress(
  byEmail: Map<string, InformationAgentContactCandidate>,
  members: ReadonlySet<string>,
  publishedName: string | null,
) {
  const block = [...members].flatMap((email) => byEmail.get(email) ?? []);
  const named = block.filter((candidate) => emailRecallsName(candidate.email, publishedName));
  if (block.length < 2 || named.length !== 1) return;
  if (block.some((candidate) => candidate.addressKind === "generic")) return;
  const others = block.filter((candidate) => candidate !== named[0]);
  named[0].score = Math.max(
    named[0].score,
    ...others.map((candidate) => candidate.score + INFORMATION_AGENT_SELECTION_MARGIN),
  );
  named[0].confidence = confidenceForContactScore(named[0].score);
}

/**
 * Complète le nom d'un avocat par celui de la vente (`completedInformationAgentName`), seulement si la vente n'a qu'une
 * annonce et que l'adresse en vient : le nom d'une vente réunie peut venir d'une autre annonce.
 */
function completeLawyerNames(
  candidates: Iterable<InformationAgentContactCandidate>,
  sale: InformationAgentContactSale,
) {
  const url = firstSourceUrl(sale);
  const urls = [
    sale.source_url,
    ...(Array.isArray(sale.source_urls) ? sale.source_urls : []),
    ...Object.values(sale.source_block_urls ?? {}),
  ];
  if (!url || urls.some((value) => value && safeSourceUrlOrNull(value) !== url)) return;
  const quality = informationAgentTitleQuality(sale.lawyer_name ?? "");
  if (quality && quality !== "lawyer") return;
  for (const candidate of candidates) {
    if (candidate.role !== "lawyer") continue;
    if (candidate.provenance.some(({ sourceUrl }) => sourceUrl !== url)) continue;
    candidate.name = completedInformationAgentName(candidate.name, sale.lawyer_name);
  }
}

/**
 * Une adresse de la liste de l'opérateur est-elle celle de l'organisateur ? Non si un texte de l'annonce la donne à une
 * partie, à son conseil ou à un avocat : aucun avocat n'organise une vente de l'AGRASC.
 */
function isOperatorInterlocutor(observations: readonly ContactObservation[], email: string) {
  return observations
    .filter(({ operatorContact, kind }) => !operatorContact && kind !== "sale_field")
    .every(
      ({ field, value }) =>
        !normalizedEmailsInText(value).includes(email) ||
        (!isNonInterlocutorMention(field, String(value), email) &&
          informationAgentMentionedProfession(String(value), email) !== "lawyer"),
    );
}

/**
 * Rôle d'une ligne du registre interne, `null` pour le conseil d'une autre partie, jamais retenu. Le nom affiché est
 * celui de l'annonce : il corrige une ligne dite « avocat » qui porte une autre profession ou dont le rôle n'est pas
 * établi. Toute valeur hors liste vaut « contact de l'annonce ».
 */
function registryContactRole(
  contact: InformationAgentRegistryContact,
): InformationAgentContactRole | null {
  const quality = informationAgentTitleQuality(contact.displayName ?? "");
  if (quality === "party_counsel") return null;
  if (!isInformationAgentContactRole(contact.role)) return "source_contact";
  if (contact.role !== "lawyer") return contact.role;
  return quality === "unestablished" ? "source_contact" : (quality ?? "lawyer");
}

/**
 * Adresse du registre interne pour cette vente (jamais publiée). Mêmes exclusions que pour les données de l'annonce
 * (juridiction, RPVA, Ordre, barreau, CARPA) ; l'origine est l'annonce (`sale_listing`), ou la page où l'agent a
 * retrouvé l'adresse, avec son lien et sa date de relevé pour le pied du message.
 */
function addRegistryContact(
  byEmail: Map<string, InformationAgentContactCandidate>,
  contact: InformationAgentRegistryContact,
  email: string,
  role: InformationAgentContactRole,
) {
  if (isInformationAgentExcludedAddress(email)) return;
  const sourceUrl = safeSourceUrlOrNull(contact.sourceUrl);
  const provenance: InformationAgentContactProvenance = {
    kind: contact.searchedKind ? "agent_search" : "source_block",
    field: contact.searchedKind ?? INFORMATION_AGENT_REGISTRY_PROVENANCE_FIELD,
    sourceName: cleanContactValue(contact.sourceName),
    sourceUrl,
  };
  const source: InformationAgentContactSource | undefined = contact.observedAt
    ? {
        kind: contact.searchedKind ?? "sale_listing",
        url: sourceUrl,
        observedAt: contact.observedAt,
        observedBy: "agent",
      }
    : undefined;
  const score = scoreForRole(LISTING_CONTACT_SCORE, role);
  // « Organisateur » ne dit pas lequel : la source de l'annonce le précise (service de l'État, opérateur).
  const bySource = informationAgentSourceRole(provenance.sourceName);
  const structureKind =
    INFORMATION_AGENT_STRUCTURE_KIND_BY_ROLE[role] ??
    (bySource?.role === role ? bySource.structureKind : null);
  const name = cleanContactValue(contact.displayName);
  // L'annonce ne nomme pas le titulaire d'une adresse retrouvée ailleurs. Le rôle d'une personne qui suit la vente vient de
  // la source, pas de l'annonce : il ne prouve pas sa profession.
  const named =
    !contact.searchedKind &&
    informationAgentNamesProfessional(name, role, contact.namedPerson ? null : contact.role);
  const current = byEmail.get(email);
  if (!current) {
    byEmail.set(email, {
      email,
      name,
      role,
      recipientKind: recipientKindForRole(role),
      confidence: confidenceForContactScore(score),
      score,
      provenance: [provenance],
      ...(source ? { source } : {}),
      ...(structureKind ? { structureKind } : {}),
      ...(named ? { namedInContactField: true } : {}),
    });
    return;
  }
  if (!current.provenance.some((item) => sameContactProvenance(item, provenance))) {
    current.provenance.push(provenance);
  }
  if (!current.source && source) current.source = source;
  if (!current.name) current.name = name;
  if (named) markNamedInContactField(current, { name, role });
}

/**
 * Auto-selection is intentionally conservative. A tie between equally
 * plausible contacts must be resolved by an admin in the draft form.
 */
export function selectInformationAgentContact(
  candidates: readonly InformationAgentContactCandidate[],
): InformationAgentContactCandidate | null {
  const [first, second] = [...candidates].sort(
    (left, right) => right.score - left.score || left.email.localeCompare(right.email),
  );
  if (!first || first.confidence === "low") return null;
  if (second && first.score - second.score < INFORMATION_AGENT_SELECTION_MARGIN) return null;
  return first;
}

type ContactObservation = {
  value: unknown;
  kind: InformationAgentContactProvenance["kind"];
  field: string;
  sourceName: string | null;
  sourceUrl: string | null;
  name?: string | null;
  score: number;
  /** Adresse de la liste de l'opérateur (`isInformationAgentOperatorContactsField`). */
  operatorContact?: boolean;
};

function collectSourceBlockContacts(
  observations: ContactObservation[],
  value: unknown,
  rootField: string,
  sourceName: string | null,
  sourceUrl: string | null,
  blockUrls: Record<string, string | null> | null = null,
) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    const operatorList = isInformationAgentOperatorContactsField(rootField);
    value.forEach((item, index) => {
      const field = `${rootField}[${index}]`;
      if (operatorList) {
        addContactObservation(observations, {
          value: item,
          kind: "source_block",
          field,
          sourceName,
          sourceUrl,
          score: LISTING_CONTACT_SCORE,
          operatorContact: true,
        });
      } else {
        collectSourceBlockContacts(observations, item, field, sourceName, sourceUrl);
      }
    });
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const field = `${rootField}.${key}`;
    const bySource = rootField === "source_blocks_by_source";
    // Clés « licitor:primary », « notaires:2 » : la source est avant les deux-points et l'URL est
    // celle de l'observation qui porte ce bloc, pas celle de l'annonce principale.
    const childSourceName = bySource ? key.split(":")[0] || sourceName : sourceName;
    const childSourceUrl = bySource
      ? (safeSourceUrlOrNull(blockUrls?.[key]) ?? sourceUrl)
      : sourceUrl;
    if (typeof child === "string") {
      addContactObservation(observations, {
        value: child,
        kind: "source_block",
        field,
        sourceName: childSourceName,
        sourceUrl: childSourceUrl,
        name: inferNameFromSourceBlock(child, field),
        score: contactScoreForField(field),
      });
      continue;
    }
    collectSourceBlockContacts(observations, child, field, childSourceName, childSourceUrl);
  }
}

function addContactObservation(
  observations: ContactObservation[],
  observation: ContactObservation,
) {
  if (typeof observation.value !== "string" || !observation.value.trim()) return;
  if (!normalizedEmailsInText(observation.value).length) return;
  observations.push(observation);
}

/**
 * Rôle lu dans un texte. La profession nommée à côté de l'adresse prime. À défaut, un bloc cité, court et qui porte un
 * libellé, se lit en entier, sauf un champ en texte libre ; dans une description, seule compte la phrase de l'adresse.
 */
function contactRoleInText(
  { field, kind, value }: ContactObservation,
  email: string,
): InformationAgentContactRole {
  const text = String(value);
  const named = informationAgentMentionedProfession(text, email);
  if (named) return named;
  if (kind === "source_text") {
    return isInformationAgentCabinetMention(text, email) ? "lawyer" : "source_contact";
  }
  if (isFreeTextField(field)) return "source_contact";
  const normalized = stripDiacritics(`${field} ${text}`).toLowerCase();
  if (/avocat|lawyer|cabinet/.test(normalized)) return "lawyer";
  // « étude » seule ne dit pas notaire : c'est aussi le mot d'un commissaire de justice.
  return /notair|notari|notary/.test(normalized) ? "notary" : "source_contact";
}

/** Le champ désigne-t-il, par lui-même, l'avocat de la vente : champ de la vente, bloc avocat, registre interne ? */
function isLawyerField({ kind, field }: InformationAgentContactProvenance): boolean {
  if (kind === "sale_field") return true;
  if (kind !== "source_block" || isFreeTextField(field)) return false;
  return (
    field === INFORMATION_AGENT_REGISTRY_PROVENANCE_FIELD ||
    field.startsWith("source_property_features.") ||
    /avocat|lawyer/.test(field.split(".").pop() ?? "")
  );
}

/**
 * Nom du professionnel à qui appartient l'adresse. SEULE règle de prêt du nom de l'avocat de la vente : il ne va qu'à
 * un avocat dont l'adresse vient d'un champ fermé ; dans un texte libre, rien ne dit que l'adresse est la sienne.
 */
export function informationAgentContactName(
  contact: Pick<InformationAgentContactCandidate, "name" | "role" | "provenance">,
  saleLawyerName: string | null | undefined,
): string | null {
  if (contact.name) return contact.name;
  return contact.role === "lawyer" && contact.provenance.some(isLawyerField)
    ? (saleLawyerName ?? null)
    : null;
}

function isFreeTextField(field: string): boolean {
  return FREE_TEXT_FIELD.test(stripDiacritics(field).toLowerCase());
}

function inferNameFromSourceBlock(value: string, field: string): string | null {
  if (!/(?:nom|name|avocat|notaire|notary|organisateur|organizer)/i.test(field)) return null;
  const withoutEmail = replaceEmailsInText(value, " ");
  const candidate = withoutEmail
    .replace(/[|,:;()[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return candidate.length >= 2 && candidate.length <= 180 ? candidate : null;
}

function contactScoreForField(field: string): number {
  if (isFreeTextField(field)) return UNQUALIFIED_BLOCK_SCORE;
  const normalized = stripDiacritics(field).toLowerCase();
  if (/contact_avocat|lawyer_contact/.test(normalized)) return 96;
  if (/notair|notary/.test(normalized)) return 92;
  if (/(?:contact|email|mail)/.test(normalized)) return 76;
  return UNQUALIFIED_BLOCK_SCORE;
}

function confidenceForContactScore(score: number): InformationAgentContactCandidate["confidence"] {
  return score >= 90 ? "high" : score >= 70 ? "medium" : "low";
}

function sameContactProvenance(
  left: InformationAgentContactProvenance,
  right: InformationAgentContactProvenance,
): boolean {
  return (
    left.kind === right.kind &&
    left.field === right.field &&
    left.sourceName === right.sourceName &&
    left.sourceUrl === right.sourceUrl
  );
}

export function contactCandidateSnapshot(candidate: InformationAgentContactCandidate): Json {
  return {
    email: candidate.email,
    name: candidate.name,
    role: candidate.role,
    recipient_kind: candidate.recipientKind,
    confidence: candidate.confidence,
    score: candidate.score,
    structure_kind: candidate.structureKind ?? null,
    address_kind: candidate.addressKind ?? informationAgentAddressKind(candidate.email),
    office_code: candidate.officeCode ?? null,
    named_in_contact_field: candidate.namedInContactField ?? false,
    provenance: candidate.provenance.map((item) => ({
      kind: item.kind,
      field: item.field,
      source_name: item.sourceName,
      source_url: item.sourceUrl,
    })),
  };
}

function firstSourceUrl(sale: AuctionSale): string | null {
  const values: unknown[] = [sale.source_url, sale.source_urls];
  for (const value of values) {
    const candidate = firstUrl(value);
    if (candidate) return candidate;
  }
  return null;
}

function firstUrl(value: unknown): string | null {
  if (typeof value === "string") return safeSourceUrl(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const candidate = firstUrl(item);
      if (candidate) return candidate;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) {
      const candidate = firstUrl(child);
      if (candidate) return candidate;
    }
  }
  return null;
}

function safeSourceUrlOrNull(value: unknown): string | null {
  return typeof value === "string" ? safeSourceUrl(value) : null;
}

function safeSourceUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return null;
  }
}

function stripDiacritics(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

function cleanContactValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
