/**
 * Remplace `@supabase/realtime-js` dans le navigateur (`turbopack.resolveAlias`, `next.config.ts`).
 *
 * Le site n'ouvre aucun canal temps réel, mais `supabase-js` construit toujours ce client et lui
 * transmet le jeton à chaque changement de session. Ces appels ne font donc rien ici ; ouvrir un
 * canal lève une erreur au lieu de rester muet. Pour se servir du temps réel, retirer l'alias.
 */
export class RealtimeClient {
  async setAuth(): Promise<void> {}

  channel(): never {
    throw new Error(
      "Le temps réel de Supabase est retiré du navigateur : voir `resolveAlias` dans next.config.ts.",
    );
  }

  getChannels(): [] {
    return [];
  }

  async removeChannel(): Promise<"ok"> {
    return "ok";
  }

  async removeAllChannels(): Promise<[]> {
    return [];
  }
}
