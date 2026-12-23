import { getSupabase } from "@/integrations/supabase/lazy";
import type { LawyerPieces } from "@/lib/lawyer-pieces";
import { fetchLawyerPieces, warnLawyerPiecesFailure } from "@/lib/lawyer-pieces-read";
import { assertCloudConfigured } from "@/lib/query-configuration";

/**
 * Pièces transmises par l'avocat poursuivant et pages des valeurs qu'il y a transmises, lues par le navigateur
 * (fiche des comptes). Module propre à la fiche, chargé à la demande. Une erreur est tracée (code seul) puis
 * levée, pour que la requête qui l'appelle ne la garde pas comme « aucune pièce » et la relise plus tard.
 */
export async function getSaleLawyerPieces(saleId: string): Promise<LawyerPieces> {
  if (!assertCloudConfigured()) return { pieces: [], facts: [], accepted: {} };
  try {
    return await fetchLawyerPieces(await getSupabase(), saleId);
  } catch (error) {
    warnLawyerPiecesFailure(error);
    throw error;
  }
}
