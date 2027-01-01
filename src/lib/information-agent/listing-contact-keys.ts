/**
 * Clés d'opposition d'un contact lu dans l'annonce. MODULE PUR : la préparation, le brouillon, la sélection du pilote et
 * la mesure à blanc l'appellent toutes ; l'aperçu et l'envoi relisent l'identité que le brouillon a enregistrée
 * (`missionRecipient`).
 */
import {
  informationAgentContactName,
  type InformationAgentContactCandidate,
} from "@/lib/information-agent/contact-resolution";
import { saleIdentityPlace } from "@/lib/information-agent/mission-identity";
import {
  listedRecipientOppositionKeys,
  type InformationAgentListedIdentity,
  type InformationAgentRecipientOppositionKeys,
} from "@/lib/information-agent/opposition-keys";
import type { AuctionSale } from "@/lib/types";

/** Ce que l'annonce dit du nom de ce contact. */
export function listingContactIdentity(
  sale: Pick<AuctionSale, "lawyer_name">,
  contact: InformationAgentContactCandidate,
): InformationAgentListedIdentity {
  return {
    name: informationAgentContactName(contact, sale.lawyer_name),
    saleLawyerName: contact.role === "lawyer" ? (sale.lawyer_name ?? null) : null,
  };
}

export function listingContactOppositionKeys(
  sale: Pick<AuctionSale, "tribunal" | "city" | "lawyer_name">,
  contact: InformationAgentContactCandidate,
): InformationAgentRecipientOppositionKeys {
  return listedRecipientOppositionKeys(listingContactIdentity(sale, contact), {
    role: contact.role,
    place: saleIdentityPlace(sale),
    email: contact.email,
    officeCode: contact.officeCode,
    addressKind: contact.addressKind,
  });
}
