import type { AudienceOutlookResponse } from "@/lib/audience-outlook";
import { apiRequest } from "@/lib/client-api-core";
import type { DossierAnswer, DossierQuestionAvailability } from "@/lib/dossier-question";
import type { ListingGapsResponse } from "@/lib/listing-gaps";

/*
 * Appels des blocs « dossier » de la fiche d'une vente. À part de `sale-analysis.ts`, que chargent
 * la recherche et le compte : seule la fiche charge ce fichier.
 */

function salePath(saleId: string, leaf: string): string {
  return `/api/sales/${encodeURIComponent(saleId)}/${leaf}`;
}

export function fetchDossierQuestionAvailability(
  saleId: string,
): Promise<DossierQuestionAvailability> {
  return apiRequest<DossierQuestionAvailability>(salePath(saleId, "dossier-question"));
}

export async function askDossierQuestion(saleId: string, question: string): Promise<DossierAnswer> {
  const { result } = await apiRequest<{ result: DossierAnswer }>(
    salePath(saleId, "dossier-question"),
    // `maxDuration = 60` de la route.
    { method: "POST", body: { question }, timeoutMs: 60_000 },
  );
  return result;
}

export function fetchListingGaps(saleId: string): Promise<ListingGapsResponse> {
  // Le premier calcul appelle un modèle : `maxDuration = 60` de la route.
  return apiRequest<ListingGapsResponse>(salePath(saleId, "listing-gaps"), { timeoutMs: 60_000 });
}

export function fetchAudienceOutlook(saleId: string): Promise<AudienceOutlookResponse> {
  return apiRequest<AudienceOutlookResponse>(salePath(saleId, "audience-outlook"));
}
