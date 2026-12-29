import type { Database } from "@/integrations/supabase/types";
import { asRecordOrNull } from "@/lib/guards";

/** Ce qu'il faut lire d'une ligne de `user_subscriptions` pour connaître son attribution manuelle. */
export type ManualGrantRow = Pick<
  Database["public"]["Tables"]["user_subscriptions"]["Row"],
  "plan_code" | "status" | "current_period_end"
> & {
  /** `metadata->manual_grant` : dernière attribution depuis l'administration. */
  manual_grant: unknown;
  /** `metadata->>synced_at` : dernière synchronisation de la ligne par le webhook. */
  synced_at: string | null;
};

/** Colonnes de `ManualGrantRow` : deux clés de `metadata` seulement. */
export const MANUAL_GRANT_COLUMNS =
  "plan_code,status,current_period_end,manual_grant:metadata->manual_grant,synced_at:metadata->>synced_at";

function sameInstant(left: unknown, right: unknown): boolean {
  if (left == null || right == null) return left == null && right == null;
  if (typeof left !== "string" || typeof right !== "string") return false;
  return Date.parse(left) === Date.parse(right);
}

/**
 * Moment de l'attribution manuelle de la ligne si elle est encore en vigueur, sinon `null`.
 * L'administration garde les identifiants Stripe et écrit `metadata.manual_grant`
 * (`manualSubscriptionPayload`) ; le webhook fusionne ensuite les métadonnées et pose
 * `metadata.synced_at` sans retirer `manual_grant`. Elle est en vigueur si elle suit la dernière
 * synchronisation et si la ligne porte encore le plan, l'état et la fin de période qu'elle a écrits.
 */
export function manualGrantInEffectSince(row: ManualGrantRow): number | null {
  const grant = asRecordOrNull(row.manual_grant);
  if (!grant || typeof grant.granted_at !== "string") return null;
  const grantedAt = Date.parse(grant.granted_at);
  if (!Number.isFinite(grantedAt)) return null;
  if (row.synced_at != null && !(grantedAt > Date.parse(row.synced_at))) return null;
  const sameGrant =
    grant.plan_code === row.plan_code &&
    grant.status === row.status &&
    sameInstant(grant.current_period_end, row.current_period_end);
  return sameGrant ? grantedAt : null;
}
