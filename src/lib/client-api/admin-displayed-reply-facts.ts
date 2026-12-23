import { apiRequest } from "@/lib/client-api-core";

/** « Retirer de la fiche » une visite ou un DPE affiché (administration seulement). */
export function withdrawAdminDisplayedReplyFact(factId: string): Promise<{ ok: true }> {
  return apiRequest<{ ok: true }>("/api/admin/information-agent/displayed", {
    method: "DELETE",
    body: { factId },
  });
}
