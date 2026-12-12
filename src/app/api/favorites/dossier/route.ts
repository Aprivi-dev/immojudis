import { apiRoute } from "@/lib/api-route";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { getFavoriteDossier, saveFavoriteDossier } from "@/lib/favorite-dossier";
import {
  favoriteDossierInputSchema,
  favoriteDossierQuerySchema,
} from "@/lib/favorite-dossier-input";

// « Mon dossier » gratuit (point 68) d'une vente suivie : droits et frontière dans getFavoriteDossier et
// saveFavoriteDossier (src/lib/favorite-dossier.ts).

export const GET = apiRoute(
  { scope: "api.favorites.dossier.read", fallbackMessage: "Dossier indisponible" },
  async (request) => {
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    const url = new URL(request.url);
    const { saleId } = favoriteDossierQuerySchema.parse({
      saleId: url.searchParams.get("saleId"),
    });
    return getFavoriteDossier({ auth, saleId });
  },
);

export const PUT = apiRoute(
  { scope: "api.favorites.dossier.save", fallbackMessage: "Enregistrement du dossier impossible" },
  async (request) => {
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    const input = favoriteDossierInputSchema.parse(await request.json());
    return saveFavoriteDossier({ auth, input });
  },
);
