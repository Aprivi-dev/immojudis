import { NextResponse } from "next/server";
import {
  bearerTokenFromRequest,
  requireSupabaseAuthContext,
} from "@/integrations/supabase/auth-middleware";
import { apiRoute } from "@/lib/api-route";
import {
  fileContractWithdrawal,
  listWithdrawableContracts,
  withdrawalFilingSchema,
} from "@/lib/contract-withdrawal-requests";
import { enforceUserRateLimit } from "@/lib/rate-limit";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";

export const GET = apiRoute(
  { scope: "api.privacy.withdrawal.list", fallbackMessage: "Contrats indisponibles." },
  async (request, { api }) => {
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    // Lecture de plusieurs tables par la clé de service : la politique des lectures du compte.
    await enforceUserRateLimit({
      userId: auth.userId,
      bucketKey: "contract-withdrawal.list",
      ...RATE_LIMIT_POLICIES.compute,
      context: api,
    });
    return listWithdrawableContracts(auth);
  },
);

export const POST = apiRoute(
  { scope: "api.privacy.withdrawal.create", fallbackMessage: "Rétractation impossible." },
  async (request, { api }) => {
    const auth = await requireSupabaseAuthContext(bearerTokenFromRequest(request));
    await enforceUserRateLimit({
      userId: auth.userId,
      bucketKey: "contract-withdrawal.create",
      ...RATE_LIMIT_POLICIES.formSubmit,
      context: api,
    });
    const input = withdrawalFilingSchema.parse(await request.json());
    const result = await fileContractWithdrawal({ auth, input });
    return NextResponse.json(result, { status: result.outcome === "created" ? 201 : 200 });
  },
);
