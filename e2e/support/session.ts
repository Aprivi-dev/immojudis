import type { Page } from "@playwright/test";
import { SUPABASE_AUTH_STORAGE_KEY } from "@/integrations/supabase/lazy";

/**
 * Session Supabase d'un compte connecté, côté tests e2e : Supabase y est simulé par `page.route`,
 * le jeton d'accès n'est donc pas signé.
 */

/** Jeton d'accès au format JWT, valable une heure, sans signature vérifiable. */
export function fakeJwt(payload: Record<string, unknown>) {
  const encode = (value: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({
    ...payload,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.signature`;
}

/** La session d'un compte confirmé, telle que `supabase-js` la garde et que `/auth/v1/token` la rend. */
export function e2eSession({ userId, email }: { userId: string; email: string }) {
  const now = new Date().toISOString();
  return {
    access_token: fakeJwt({ sub: userId, email, role: "authenticated" }),
    refresh_token: "refresh-e2e",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: {
      id: userId,
      aud: "authenticated",
      role: "authenticated",
      email,
      email_confirmed_at: now,
      created_at: now,
      updated_at: now,
      app_metadata: { provider: "email", providers: ["email"] },
      user_metadata: { account_type: "b2c" },
    },
  };
}

/** Ouvre chaque page avec cette session déjà enregistrée dans le stockage du navigateur. */
export async function storeSession(page: Page, session: ReturnType<typeof e2eSession>) {
  await page.addInitScript(({ key, stored }) => localStorage.setItem(key, JSON.stringify(stored)), {
    key: SUPABASE_AUTH_STORAGE_KEY,
    stored: session,
  });
}
