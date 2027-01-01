/**
 * Clés d'opposition d'un destinataire de l'agent d'information. MODULE PUR et SEULE définition : le
 * brouillon, l'aperçu, l'envoi, la sélection du pilote et la mesure à blanc l'appellent tous, pour qu'une
 * opposition contrôlée à une étape le soit de la même façon aux autres.
 */
import {
  informationAgentAddressKind,
  informationAgentStructureCheckKeys,
  informationAgentStructureKeys,
  isInformationAgentStructureKey,
  type InformationAgentAddressKind,
} from "@/lib/information-agent/contact-structure";
import { lawyerFirmDomain } from "@/lib/information-agent/firm-domain";
import {
  informationAgentIdentityKeys,
  lawyerKeyPatternForNameWord,
  mayBeLawyerRole,
  normalizeInformationAgentIdentityName,
} from "@/lib/information-agent/identity";
import { informationAgentTitleQuality } from "@/lib/information-agent/listing-contacts";
import { withoutProfessionSuffix } from "@/lib/information-agent/recipient-name";

export type InformationAgentRecipientOppositionKeys = {
  /**
   * Clés PORTÉES par le destinataire (registre, mission) : celles de la personne, et celles de sa structure
   * si l'adresse est générique ou si seul son domaine l'identifie (`firmDomain`). Quand l'adresse s'oppose, le
   * déclencheur de la base les verse dans la liste d'opposition : l'opposition vaut alors pour la structure ; celle
   * d'une autre adresse nominative vaut pour la personne seule.
   */
  identityKeys: string[];
  /** Clés à CONTRÔLER avant d'écrire : les précédentes, la structure et ses domaines parents. */
  checkKeys: string[];
  /**
   * Domaine propre qui identifie un avocat connu par un seul mot (`lawyerFirmDomain`), `null` sinon : aucune adresse de
   * ce domaine ne doit être opposée (`assertInformationAgentContactAllowed`), et le rythme des demandes se compte sur tout
   * ce domaine (`firm-history.ts`).
   */
  firmDomain: string | null;
  /**
   * Clés de personne qui peuvent désigner cet avocat connu par un seul mot : aucune ne doit être opposée. Expression
   * régulière de `lawyerKeyPatternForNameWord` ; `null` si `firmDomain` l'est.
   */
  firmPersonKeyPattern: string | null;
};

/** Un greffe n'a ni nom de personne ni structure opposable : aucune clé. */
export const NO_RECIPIENT_OPPOSITION_KEYS: InformationAgentRecipientOppositionKeys = {
  identityKeys: [],
  checkKeys: [],
  firmDomain: null,
  firmPersonKeyPattern: null,
};

type RecipientIdentity = {
  role: string | null | undefined;
  name: string | null | undefined;
  place: { bar: string | null; city: string | null };
  /** SIREN du cabinet ou de l'étude, quand le brouillon le connaît. */
  siren?: string | null;
  email: string;
  /** Code de l'office notarial du destinataire, quand l'annonce le publie. */
  officeCode?: string | null;
  /** Nature de l'adresse quand l'annonce la désigne (boîte de service) ; sinon lue dans l'adresse. */
  addressKind?: InformationAgentAddressKind | null;
};

export function recipientOppositionKeys({
  role,
  name,
  place,
  email,
  officeCode = null,
  addressKind,
  siren = null,
}: RecipientIdentity): InformationAgentRecipientOppositionKeys {
  const personKeys = informationAgentIdentityKeys({ role, name, ...place, siren });
  const generic = (addressKind ?? informationAgentAddressKind(email)) === "generic";
  const firmDomain = personKeys.length ? null : lawyerFirmDomain({ role, name, place, email });
  const identityKeys = [
    ...new Set([
      ...personKeys,
      ...(generic || firmDomain ? informationAgentStructureKeys({ email, officeCode }) : []),
    ]),
  ];
  return {
    identityKeys,
    checkKeys: [
      ...new Set([...identityKeys, ...informationAgentStructureCheckKeys({ email, officeCode })]),
    ],
    firmDomain,
    firmPersonKeyPattern: firmDomain
      ? lawyerKeyPatternForNameWord(normalizeInformationAgentIdentityName(name), place)
      : null,
  };
}

/** Ce que l'annonce dit du nom d'un contact ; enregistré avec le brouillon (`metadata.contact_identity.listing`). */
export type InformationAgentListedIdentity = {
  /** Nom établi, propre au contact ou prêté par la vente (`informationAgentContactName`). */
  name: string | null;
  /** Nom de l'avocat de la vente, pour un contact avocat seulement. */
  saleLawyerName: string | null;
};

/**
 * Clés d'un contact que l'annonce donne. Les clés PORTÉES suivent le nom établi. Les clés à CONTRÔLER ajoutent celles du
 * nom tel qu'il est publié et, pour un avocat sans nom, celles de l'avocat de la vente : son opposition écarte aussi une
 * adresse qui pourrait être la sienne. Un domaine n'identifie personne (`firmDomain` et `firmPersonKeyPattern` nuls) si la
 * vente n'établit pas le rôle de son avocat : un seul mot ne dit pas s'il s'agit du même.
 */
export function listedRecipientOppositionKeys(
  { name, saleLawyerName }: InformationAgentListedIdentity,
  recipient: Omit<RecipientIdentity, "name">,
): InformationAgentRecipientOppositionKeys {
  const keys = recipientOppositionKeys({
    ...recipient,
    name: withoutProfessionSuffix(name ?? ""),
  });
  const possible = recipientOppositionKeys({ ...recipient, name: name ?? saleLawyerName });
  const saleLawyerQuality = informationAgentTitleQuality(saleLawyerName ?? "");
  return {
    ...keys,
    checkKeys: [...new Set([...keys.checkKeys, ...possible.checkKeys])],
    ...(saleLawyerQuality && saleLawyerQuality !== "lawyer"
      ? { firmDomain: null, firmPersonKeyPattern: null }
      : {}),
  };
}

/** Ce qu'un brouillon sait des personnes que son adresse peut désigner. */
export type InformationAgentDraftedIdentity = {
  /** Identité que l'annonce donne à cette adresse ; `null` si elle ne la donne pas. */
  listed: InformationAgentListedIdentity | null;
  /** Nom que l'annonce propose d'afficher pour cette adresse. */
  proposedName: string | null;
  /** Noms de l'annonce qui peuvent désigner un avocat : celui de la vente et ceux de ses contacts (`listingLawyerNames`). */
  lawyerNames: readonly string[];
  /** Nom saisi par l'administrateur, ou envoyé par l'écran. */
  enteredName: string | null | undefined;
};

/**
 * Clés du destinataire d'un brouillon, de sa création à l'envoi. Sans autre nom que celui de l'annonce : les clés du tri
 * (`listedRecipientOppositionKeys`). Sinon les clés PORTÉES suivent `name`. Tant que le nom saisi ne désigne personne en
 * entier, l'adresse peut être celle d'une personne que l'annonce nomme : le contact à cette adresse, ou l'un de ses avocats
 * si le rôle du destinataire le permet. Leurs clés s'ajoutent à celles à CONTRÔLER, jamais à celles portées. Si le domaine
 * de l'adresse porte le nom de leur cabinet, le destinataire est identifié par ce domaine, dont il porte alors la clé.
 */
export function draftedRecipientOppositionKeys(
  recipient: RecipientIdentity,
  { listed, proposedName, lawyerNames, enteredName }: InformationAgentDraftedIdentity,
): InformationAgentRecipientOppositionKeys {
  const { role, place, email, officeCode } = recipient;
  const name = recipient.name?.trim();
  if (listed && (!name || name === proposedName)) {
    return listedRecipientOppositionKeys(listed, recipient);
  }
  const keys = recipientOppositionKeys(recipient);
  if (informationAgentIdentityKeys({ role, name: enteredName, ...place }).length) return keys;
  const keysOfNamed = (named: string, namedRole: string | null | undefined) =>
    listedRecipientOppositionKeys(
      { name: named, saleLawyerName: named },
      { ...recipient, role: namedRole },
    );
  const possible = [
    keys,
    ...(listed?.name ? [keysOfNamed(listed.name, role)] : []),
    ...(mayBeLawyerRole(role) ? lawyerNames.map((lawyer) => keysOfNamed(lawyer, null)) : []),
  ];
  const firmDomain = possible.find((entry) => entry.firmDomain)?.firmDomain ?? null;
  const patterns = new Set(possible.flatMap((entry) => entry.firmPersonKeyPattern ?? []));
  return {
    identityKeys:
      firmDomain && !keys.identityKeys.length
        ? informationAgentStructureKeys({ email, officeCode })
        : keys.identityKeys,
    checkKeys: [...new Set(possible.flatMap((entry) => entry.checkKeys))],
    firmDomain,
    firmPersonKeyPattern: [...patterns].join("|") || null,
  };
}

/**
 * Clé de l'adresse exacte, pour exclure du pilote toute nouvelle demande à cette adresse, quels que soient le nom et la
 * ville du destinataire. Elle ne sert qu'aux exclusions du pilote, jamais à l'opposition.
 */
export function recipientAddressExclusionKey(email: string): string {
  return `address|${email.trim().toLowerCase()}`;
}

/** Clés de la personne seule : une clé de structure n'identifie pas un professionnel. */
export function personIdentityKeys(keys: readonly string[]): string[] {
  return keys.filter((key) => !isInformationAgentStructureKey(key));
}
