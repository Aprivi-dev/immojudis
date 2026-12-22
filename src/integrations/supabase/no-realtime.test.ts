import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import nextConfig from "../../../next.config";
import { RealtimeClient } from "./no-realtime";

const supabaseJs = join(
  dirname(createRequire(import.meta.url).resolve("@supabase/supabase-js")),
  "index.mjs",
);
const alias = nextConfig.turbopack?.resolveAlias?.["@supabase/realtime-js"] as { browser: string };

const NOW = Math.floor(Date.now() / 1000);

/** Jeton au bon format, non signé : le client n'en lit que l'échéance. */
function session(name: string) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return {
    access_token: `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: name, exp: NOW + 3600 })}.c2ln`,
    refresh_token: `refresh-${name}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: NOW + 3600,
    user: { id: "user-1", aud: "authenticated", app_metadata: {}, user_metadata: {} },
  };
}

describe("supabase-js sans le temps réel", () => {
  let directory: string;
  let createClient: typeof import("@supabase/supabase-js").createClient;

  beforeAll(async () => {
    // Le vrai supabase-js, assemblé comme dans le navigateur avec l'alias de next.config.ts.
    directory = mkdtempSync(join(tmpdir(), "supabase-no-realtime-"));
    const outfile = join(directory, "supabase.mjs");
    await build({
      entryPoints: [supabaseJs],
      outfile,
      bundle: true,
      format: "esm",
      platform: "browser",
      logLevel: "silent",
      alias: { "@supabase/realtime-js": resolve(alias.browser) },
    });
    ({ createClient } = await import(/* @vite-ignore */ pathToFileURL(outfile).href));
  });
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  function client(options: Parameters<typeof createClient>[2] = {}) {
    const request = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/logout")) return new Response(null, { status: 204 });
      return Response.json(session(url.includes("grant_type=refresh_token") ? "second" : "first"));
    });
    return createClient("https://example.test", "publishable-key", {
      ...options,
      global: { fetch: request },
    });
  }

  it("passe la connexion, le renouvellement et la déconnexion sans erreur", async () => {
    const supabase = client({ auth: { persistSession: false, autoRefreshToken: false } });
    const setAuth = vi.spyOn(supabase.realtime, "setAuth");
    const events: string[] = [];
    supabase.auth.onAuthStateChange((event) => {
      events.push(event);
    });

    const signedIn = await supabase.auth.signInWithPassword({
      email: "a@example.test",
      password: "secret",
    });
    expect(signedIn.error).toBeNull();
    const refreshed = await supabase.auth.refreshSession();
    expect(refreshed.error).toBeNull();
    expect(refreshed.data.session?.refresh_token).toBe("refresh-second");
    expect((await supabase.auth.signOut()).error).toBeNull();
    expect((await supabase.auth.getSession()).data.session).toBeNull();

    expect(events).toEqual(
      expect.arrayContaining(["INITIAL_SESSION", "SIGNED_IN", "TOKEN_REFRESHED", "SIGNED_OUT"]),
    );
    // supabase-js a bien transmis chaque changement de session au module inactif.
    expect(setAuth).toHaveBeenCalledWith(session("first").access_token);
    expect(setAuth).toHaveBeenCalledWith(session("second").access_token);
    expect(setAuth).toHaveBeenLastCalledWith();
    expect(console.error).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("accepte un jeton fourni par l'appelant dès la création", async () => {
    const accessToken = vi.fn(async () => "token");
    client({ accessToken });
    await vi.waitFor(() => expect(accessToken).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done, 0));
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("refuse d'ouvrir un canal et n'en connaît aucun", async () => {
    const supabase = client();
    expect(() => supabase.channel("ventes")).toThrow(/temps réel/);
    expect(supabase.getChannels()).toEqual([]);
    await expect(supabase.removeAllChannels()).resolves.toEqual([]);
    await expect(supabase.removeChannel({} as never)).resolves.toBe("ok");
  });

  it("fournit tout ce que la version installée de supabase-js lit sur `realtime`", () => {
    const source = readFileSync(supabaseJs, "utf8");
    const used = new Set(
      Array.from(source.matchAll(/\bthis\.realtime\??\.(\w+)/g), ([, member]) => member),
    );
    expect(used).toContain("setAuth");
    const provided = new RealtimeClient();
    expect([...used].filter((member) => !(member in provided))).toEqual([]);
  });
});
