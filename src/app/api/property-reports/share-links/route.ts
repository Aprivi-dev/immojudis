import { apiRoute } from "@/lib/api-route";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { listPropertyReportShareLinks } from "@/lib/property-reports";

export const GET = apiRoute(
  { scope: "api.property-reports.share-links.list", fallbackMessage: "Liens indisponibles." },
  async (request) => {
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    return listPropertyReportShareLinks({ auth });
  },
);
