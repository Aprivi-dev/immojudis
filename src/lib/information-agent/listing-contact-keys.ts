/**
 * Clés d'opposition d'un contact lu dans l'annonce. MODULE PUR et SEUL calcul avant le brouillon : la préparation, la
 * sélection du pilote et la mesure à blanc l'appellent toutes.
 */
import {
  informationAgentContactName,
  type InformationAgentContactCandidate,
} from "@/lib/information-agent/contact-resolution";
import { saleIdentityPlace } from "@/lib/information-agent/mission-identity";
import {
  recipientOppositionKeys,
  type InformationAgentRecipientOppositionKeys,
} from "@/lib/information-agent/opposition-keys";
import type { AuctionSale } from "@/lib/types";

/**
 * Les clés PORTÉES suivent le nom établi (`informationAgentContactName`). Les clés à CONTRÔLER ajoutent, pour tout
 * avocat sans nom, celles de l'avocat de la vente : son opposition écarte aussi une adresse qui pourrait être la sienne.
 */
export function listingContactOppositionKeys(
  sale: Pick<AuctionSale, "tribunal" | "city" | "lawyer_name">,
  contact: InformationAgentContactCandidate,
): InformationAgentRecipientOppositionKeys {
  const keysFor = (name: string | null | undefined) =>
    recipientOppositionKeys({
      role: contact.role,
      name,
      place: saleIdentityPlace(sale),
      email: contact.email,
      officeCode: contact.officeCode,
      addressKind: contact.addressKind,
    });
  const { identityKeys, checkKeys } = keysFor(
    informationAgentContactName(contact, sale.lawyer_name),
  );
  const possible = contact.role === "lawyer" ? keysFor(contact.name ?? sale.lawyer_name) : null;
  return {
    identityKeys,
    checkKeys: [...new Set([...checkKeys, ...(possible?.checkKeys ?? [])])],
  };
}
