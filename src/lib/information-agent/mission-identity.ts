import type { Database, Json } from "@/integrations/supabase/types";
import type { InformationAgentFooterStructure } from "@/lib/information-agent-compliance";
import { isAutopilotServiceContact } from "@/lib/information-agent/autopilot-rules";
import {
  INFORMATION_AGENT_STRUCTURE_KIND_BY_ROLE,
  informationAgentAddressKind,
  informationAgentOfficeCodeFor,
  informationAgentStructureKeyHolds,
  isInformationAgentContactRole,
  isInformationAgentStructureKind,
  type InformationAgentAddressKind,
} from "@/lib/information-agent/contact-structure";
import { normalizedEmail } from "@/lib/information-agent/email-address";
import {
  draftedRecipientOppositionKeys,
  type InformationAgentDraftedIdentity,
  type InformationAgentListedIdentity,
  type InformationAgentRecipientOppositionKeys,
} from "@/lib/information-agent/opposition-keys";
import {
  informationAgentRoleAudience,
  type InformationAgentQuestionAudience,
} from "@/lib/information-agent/recipient-questions";
import { tribunalBarAssociation } from "@/lib/lawyer-bar";
import type { AuctionSale } from "@/lib/types";

type MissionRow = Database["public"]["Tables"]["information_agent_missions"]["Row"];

function asRecord(value: Json): Record<string, Json | undefined> {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/** Barreau du tribunal de la vente, à défaut sa ville : le lieu de l'identité du professionnel. */
export function saleIdentityPlace(sale: Pick<AuctionSale, "tribunal" | "city">): {
  bar: string | null;
  city: string | null;
} {
  return { bar: tribunalBarAssociation(sale.tribunal), city: sale.city?.trim() || null };
}

function metadataText(value: Json | undefined): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** `metadata.contact_identity.listing` : l'identité lue dans l'annonce, et le nom qu'elle propose d'afficher. */
export function storedListedIdentity(
  identity: InformationAgentListedIdentity,
  proposedName: string | null,
): Json {
  return {
    name: identity.name,
    sale_lawyer_name: identity.saleLawyerName,
    drafted_name: proposedName,
  };
}

/** Relit `storedListedIdentity` ; rien si l'annonce ne donne pas cette adresse. */
function readListedIdentity(
  stored: Json | undefined,
): Pick<InformationAgentDraftedIdentity, "listed" | "proposedName"> {
  if (!stored) return { listed: null, proposedName: null };
  const listing = asRecord(stored);
  return {
    listed: {
      name: metadataText(listing.name),
      saleLawyerName: metadataText(listing.sale_lawyer_name),
    },
    proposedName: metadataText(listing.drafted_name),
  };
}

/**
 * Nature du destinataire enregistrée à l'envoi : celle du brouillon tant que l'adresse n'a pas changé ; une
 * adresse remplacée à l'approbation est celle d'un professionnel saisi à la main. L'aperçu la lit de la même
 * façon que l'envoi : le pied du message en dépend (affichage des réponses de l'avocat poursuivant).
 */
export function sentRecipientKind(
  mission: Pick<MissionRow, "recipient_email" | "recipient_kind">,
  recipientEmail: string,
): MissionRow["recipient_kind"] {
  return normalizedEmail(recipientEmail) === normalizedEmail(mission.recipient_email)
    ? mission.recipient_kind
    : "manual_professional";
}

/**
 * Ce que le brouillon sait du destinataire d'une mission, relu avec le nom et l'adresse éventuellement
 * corrigés par l'administrateur. Rôle, lieu et office viennent du brouillon (`metadata.contact_identity`).
 */
export type InformationAgentMissionRecipient = {
  /** Clés d'opposition (`recipientOppositionKeys`) : portées par la mission et à contrôler. */
  keys: InformationAgentRecipientOppositionKeys;
  role: string | null;
  addressKind: InformationAgentAddressKind;
  /**
   * Variante « structure » du pied : adresse générique ET aucune personne nommée. Avec un nom (« Me … »
   * attaché à l'adresse générique d'un cabinet), le pied ordinaire s'applique. `null` sinon.
   */
  structureAddress: InformationAgentFooterStructure | null;
  /** L'opposition de cette adresse vaudra pour toute sa structure (adresse générique d'une structure connue). */
  structureOpposition: InformationAgentFooterStructure | null;
  /**
   * `metadata.question_audience` tel qu'enregistré ; `undefined` pour un brouillon antérieur à ce champ, que
   * l'aperçu et l'envoi refusent (`assertInformationAgentMissionRecipient`) : il doit être régénéré.
   */
  questionAudience: Json | undefined;
  /**
   * `metadata.sale_audience` (`informationAgentSaleAudience`) : ce que la vente désigne, quel que soit le rôle du
   * destinataire. Lu par la fermeture des envois sur une vente notariale ; `undefined` pour un brouillon antérieur.
   */
  saleAudience: Json | undefined;
  /** Type que le rôle établi du destinataire désigne (`informationAgentRoleAudience`) ; lu par le pilote. */
  roleAudience: InformationAgentQuestionAudience | null;
  /** L'annonce désigne cette adresse comme celle d'une structure (`isAutopilotServiceContact`) ; lu par le pilote. */
  serviceContact: boolean;
  /** La rubrique de contact nomme ce professionnel (`namedInContactField`) ; lu par le pilote. */
  namedInContactField: boolean;
};

/** Ce que l'instantané du brouillon dit de cette adresse ; faux si l'annonce ne l'a pas proposée. */
function listedContact(
  candidates: Json | undefined,
  email: string,
): Pick<InformationAgentMissionRecipient, "serviceContact" | "namedInContactField"> {
  const entry = (Array.isArray(candidates) ? candidates : [])
    .map(asRecord)
    .find((candidate) => metadataText(candidate.email)?.toLowerCase() === email);
  if (!entry) return { serviceContact: false, namedInContactField: false };
  const serviceContact = isAutopilotServiceContact({
    email,
    structureKind: metadataText(entry.structure_kind),
    officeCode: metadataText(entry.office_code),
    addressKind: metadataText(entry.address_kind),
    provenance: (Array.isArray(entry.provenance) ? entry.provenance : []).map((raw) => {
      const { kind, field } = asRecord(raw);
      return { kind: metadataText(kind) ?? "", field: metadataText(field) ?? "" };
    }),
  });
  return { serviceContact, namedInContactField: entry.named_in_contact_field === true };
}

export function missionRecipient(
  mission: MissionRow,
  recipientName: string | null | undefined,
  recipientEmail: string,
): InformationAgentMissionRecipient {
  const metadata = asRecord(mission.metadata);
  const identity = asRecord(metadata.contact_identity ?? {});
  const discovery = asRecord(metadata.contact_discovery ?? {});
  const selected = metadataText(discovery.selected_email);
  const email = recipientEmail.trim().toLowerCase();
  // Ce que le brouillon sait de SON adresse (nature et nom selon l'annonce, office du notaire) ne vaut plus
  // pour une adresse saisie ensuite : seul l'office de la vente peut encore s'y appliquer.
  const sameAddress = selected?.toLowerCase() === email;
  const storedKind = metadataText(identity.address_kind);
  const addressKind: InformationAgentAddressKind =
    sameAddress && (storedKind === "generic" || storedKind === "nominative")
      ? storedKind
      : informationAgentAddressKind(email);
  const role =
    metadataText(identity.role) ?? (mission.recipient_kind === "source_lawyer" ? "lawyer" : null);
  const name = recipientName?.trim() || mission.recipient_name;
  const keys = draftedRecipientOppositionKeys(
    {
      // Le rôle du contact du brouillon ne dit rien de qui répond à une autre adresse.
      role: sameAddress ? role : null,
      name,
      place: { bar: metadataText(identity.bar), city: metadataText(identity.city) },
      siren: metadataText(identity.siren),
      email,
      officeCode: informationAgentOfficeCodeFor({
        email,
        officeCode: sameAddress ? metadataText(identity.office_code) : null,
        saleOfficeCode: metadataText(identity.sale_office_code),
      }),
      addressKind,
    },
    {
      ...readListedIdentity(sameAddress ? identity.listing : undefined),
      lawyerNames: (Array.isArray(identity.lawyer_names) ? identity.lawyer_names : []).flatMap(
        (lawyer) => metadataText(lawyer) ?? [],
      ),
      enteredName: recipientName,
    },
  );
  // Structure du destinataire : celle que le brouillon a retenue pour SON adresse, sinon celle du rôle.
  const storedStructure = sameAddress ? metadataText(identity.structure_kind) : null;
  const structure: InformationAgentFooterStructure = isInformationAgentStructureKind(
    storedStructure,
  )
    ? storedStructure
    : ((role && isInformationAgentContactRole(role)
        ? INFORMATION_AGENT_STRUCTURE_KIND_BY_ROLE[role]
        : null) ?? "unknown");
  return {
    keys,
    role,
    addressKind,
    structureAddress: addressKind === "generic" && !name?.trim() ? structure : null,
    // Promesse « toute la structure » du pied : seulement avec une clé qui vaut pour cette adresse, que la
    // personne soit nommée ou non (relecture juridique-rgpd du 14/11/2026, ronde 3).
    structureOpposition: keys.identityKeys.some((key) =>
      informationAgentStructureKeyHolds(key, email),
    )
      ? structure
      : null,
    questionAudience: metadata.question_audience,
    saleAudience: metadata.sale_audience,
    roleAudience: informationAgentRoleAudience({ role, structureKind: storedStructure }),
    ...listedContact(discovery.candidates, email),
  };
}

/** Référence de la vente pour le pied du message : titre, lieu et tribunal du brouillon. */
export function missionSaleReference(mission: MissionRow): string | null {
  const snapshot = asRecord(mission.sale_snapshot);
  const parts = [snapshot.title, snapshot.city, snapshot.tribunal]
    .map(metadataText)
    .filter((part): part is string => Boolean(part));
  return parts.length ? [...new Set(parts)].join(" — ") : null;
}
