import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { LAUNCH_OFFER_CACHE_SECONDS } from "@/lib/launch-offer-response";

/**
 * État de l'interrupteur de l'essai gratuit à l'inscription, lu dans la base (RPC
 * `get_launch_offer_status`, rôle service_role) et gardé en mémoire du processus
 * `LAUNCH_OFFER_CACHE_SECONDS` secondes. Il décide de ce que l'accueil annonce et de ce que lit
 * l'administrateur ; les droits d'un compte n'en dépendent pas (`resolvePlanEntitlements`).
 *
 * Fermé en cas d'erreur, et l'échec n'est mémorisé que `FAILURE_RETRY_MS`.
 */
const CACHE_MS = LAUNCH_OFFER_CACHE_SECONDS * 1000;
const FAILURE_RETRY_MS = 5_000;

/**
 * `degraded` : la valeur `false` vient d'une erreur de lecture et non de la base. La route publique
 * ne la laisse pas mettre en cache par le CDN (une erreur de 5 s y resterait 30 s).
 */
export type LaunchOfferState = { active: boolean; degraded: boolean };

type Cached = LaunchOfferState & { expiresAt: number };
let cached: Cached | null = null;
let inflight: Promise<LaunchOfferState> | null = null;

export async function readLaunchOfferState(now: number = Date.now()): Promise<LaunchOfferState> {
  if (cached && cached.expiresAt > now) {
    return { active: cached.active, degraded: cached.degraded };
  }
  if (!inflight) {
    inflight = readLaunchOfferStatus().finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

async function readLaunchOfferStatus(): Promise<LaunchOfferState> {
  const remember = (state: LaunchOfferState, ttlMs: number) => {
    cached = { ...state, expiresAt: Date.now() + ttlMs };
  };
  try {
    const { data, error } = await supabaseAdmin.rpc("get_launch_offer_status");
    if (error) throw error;
    const state = { active: data === true, degraded: false };
    remember(state, CACHE_MS);
    return state;
  } catch (error) {
    console.error(
      JSON.stringify({
        scope: "launch-offer.status",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    const state = { active: false, degraded: true };
    remember(state, FAILURE_RETRY_MS);
    return state;
  }
}
