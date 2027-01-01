import "server-only";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

/** Comptes administrateurs (`user_profiles.user_role = 'admin'`), destinataires des emails en mode `internal`. */
export async function readAdministratorUserIds(): Promise<string[]> {
  const { data, error } = await supabaseAdmin
    .from("user_profiles")
    .select("user_id")
    .eq("user_role", "admin");
  if (error) throw error;
  return data.map((row) => row.user_id);
}
