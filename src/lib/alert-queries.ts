import { getSupabase } from "@/integrations/supabase/lazy";
import type { Database, Json } from "@/integrations/supabase/types";
import type { UserAlert } from "./types";
import { assertCloudConfigured } from "./query-configuration";

// Alerts
type UserAlertInsert = Database["public"]["Tables"]["user_alerts"]["Insert"];
export type CreateAlertPayload = Omit<
  UserAlertInsert,
  "id" | "user_id" | "created_at" | "updated_at" | "last_evaluated_at" | "last_match_count"
> & {
  is_active?: boolean;
};

export async function getAlerts(userId: string): Promise<UserAlert[]> {
  if (!assertCloudConfigured()) return [];
  const supabase = await getSupabase();
  const { data, error } = await supabase
    .from("user_alerts")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as UserAlert[];
}

type WatchedZoneRow = Database["public"]["Tables"]["user_watched_zones"]["Row"];

/**
 * Zones supprimées avec leur dernière alerte depuis l'ouverture de la page. « Annuler » recrée l'alerte
 * avec le même `watched_zone_id` : `createAlert` remet d'abord cette zone, que la base exige.
 */
const releasedZones = new Map<string, WatchedZoneRow>();

/**
 * Supprime la zone d'une alerte quand aucune autre alerte, même en pause, ne s'en sert : elle compterait
 * encore dans la limite de zones de l'offre. Un échec laisse la zone en place, où `/alertes` permet de la
 * supprimer : il n'annule pas ce que l'appelant a déjà fait.
 */
export async function releaseUnusedZone(userId: string, zoneId: string): Promise<void> {
  const supabase = await getSupabase();
  const { count, error } = await supabase
    .from("user_alerts")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("watched_zone_id", zoneId);
  if (error || count !== 0) return;
  const { data: zone } = await supabase
    .from("user_watched_zones")
    .delete()
    .eq("id", zoneId)
    .eq("user_id", userId)
    .select("*")
    .maybeSingle();
  if (zone) releasedZones.set(zoneId, zone);
}

export async function createAlert(userId: string, payload: CreateAlertPayload) {
  assertCloudConfigured();
  const insertPayload: UserAlertInsert = {
    user_id: userId,
    ...payload,
    is_active: payload.is_active ?? true,
    dpe_classes: payload.dpe_classes ?? [],
    require_house_with_land: payload.require_house_with_land ?? false,
    // "instant" was never delivered in real time: only daily and weekly exist.
    alert_frequency: payload.alert_frequency === "weekly" ? "weekly" : "daily",
    advanced_criteria: payload.advanced_criteria ?? {},
  };
  const supabase = await getSupabase();
  const released = payload.watched_zone_id ? releasedZones.get(payload.watched_zone_id) : undefined;
  if (released) insertPayload.watched_zone_id = await restoreZone(released);
  const { error } = await supabase.from("user_alerts").insert(insertPayload);
  if (!error) return;
  // La zone remise ne reste pas sans son alerte. Une autre zone, déjà là, n'est pas touchée.
  if (released && insertPayload.watched_zone_id === released.id) {
    await releaseUnusedZone(userId, released.id).catch(() => undefined);
  }
  throw error;
}

/**
 * Remet une zone supprimée et rend son identifiant ; si une zone du même nom a été créée entre-temps (la base
 * n'en accepte qu'une par compte), celui de cette dernière.
 */
async function restoreZone(zone: WatchedZoneRow): Promise<string> {
  const supabase = await getSupabase();
  const { error } = await supabase.from("user_watched_zones").insert(zone);
  if (!error) {
    releasedZones.delete(zone.id);
    return zone.id;
  }
  if (error.code !== "23505") throw error;
  const { data: sameName } = await supabase
    .from("user_watched_zones")
    .select("id")
    .eq("user_id", zone.user_id)
    .eq("name", zone.name)
    .maybeSingle();
  if (!sameName) throw error;
  return sameName.id;
}

export async function updateAlert(userId: string, alertId: string, patch: Partial<UserAlert>) {
  assertCloudConfigured();
  const { advanced_criteria: advancedCriteria, ...rest } = patch;
  const supabase = await getSupabase();
  const { error } = await supabase
    .from("user_alerts")
    .update({
      ...rest,
      ...(advancedCriteria === undefined ? {} : { advanced_criteria: advancedCriteria as Json }),
      updated_at: new Date().toISOString(),
    })
    .eq("id", alertId)
    .eq("user_id", userId);
  if (error) throw error;
}

export async function deleteAlert(userId: string, alertId: string) {
  assertCloudConfigured();
  const supabase = await getSupabase();
  const { data, error } = await supabase
    .from("user_alerts")
    .delete()
    .eq("id", alertId)
    .eq("user_id", userId)
    .select("watched_zone_id")
    .maybeSingle();
  if (error) throw error;
  if (data?.watched_zone_id) await releaseUnusedZone(userId, data.watched_zone_id);
}
