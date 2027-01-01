import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  discoverInformationAgentContacts,
  type InformationAgentContactSale,
} from "@/lib/information-agent/contact-resolution";
import {
  INFORMATION_AGENT_COURT_REGISTRY_FALLBACK,
  isCourtRegistryFallbackSale,
  type CourtRegistryFallbackSale,
} from "@/lib/information-agent/court-registry-fallback";

type CourtRegistrySale = InformationAgentContactSale & CourtRegistryFallbackSale;

/** Ce que l'annonce seule suffit à refuser : vente hors tribunal, ou professionnel qu'elle nomme, même sans adresse. */
export function courtRegistryListingRefusal(sale: CourtRegistrySale): string | null {
  if (!isCourtRegistryFallbackSale(sale)) return "court_registry_sale";
  const named =
    Boolean(sale.lawyer_name?.trim()) ||
    (sale.listing_contact_blocks ?? []).some(
      ({ lawyer, notary }) => lawyer.length || notary?.length,
    );
  return named || discoverInformationAgentContacts(sale).length
    ? "court_registry_professional_known"
    : null;
}

/**
 * Le pilote n'écrit au greffe que si AUCUN professionnel n'est connu pour la vente : ni l'annonce, ni une ligne du
 * registre, opposée ou en rebond comprise. Même règle à la sélection et à l'envoi ; une lecture impossible est propagée.
 */
export async function courtRegistrySaleRefusal(sale: CourtRegistrySale): Promise<string | null> {
  const listing = courtRegistryListingRefusal(sale);
  if (listing) return listing;
  const { data, error } = await supabaseAdmin
    .from("information_agent_contacts")
    .select("id")
    .eq("scope_sale_id", sale.id)
    // Une origine absente ne se compare pas : elle doit compter comme un professionnel connu.
    .or(`source_kind.is.null,source_kind.neq.${INFORMATION_AGENT_COURT_REGISTRY_FALLBACK}`)
    .limit(1);
  if (error) throw error;
  return data?.length ? "court_registry_professional_known" : null;
}
