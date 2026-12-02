import { afterEach, describe, expect, it, vi } from "vitest";
import { INDEXNOW_KEY_PATH } from "@/lib/indexnow";
import { robotsRules } from "../robots.txt/rules";
import { GET, dynamic } from "./route";

const KEY = "test-test-test-test";

function env(values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
}

afterEach(() => vi.unstubAllEnvs());

describe("/indexnow-key.txt", () => {
  it("sert la clé seule, en texte, quand le site est ouvert", async () => {
    env({ INDEXNOW_KEY: KEY, SEO_INDEXING_ENABLED: "true", VERCEL_ENV: "production" });
    const response = GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await response.text()).toBe(KEY);
  });

  it.each([
    ["sans clé", { INDEXNOW_KEY: "", SEO_INDEXING_ENABLED: "true", VERCEL_ENV: "production" }],
    ["site fermé", { INDEXNOW_KEY: KEY, SEO_INDEXING_ENABLED: "false", VERCEL_ENV: "production" }],
    ["aperçu Vercel", { INDEXNOW_KEY: KEY, SEO_INDEXING_ENABLED: "true", VERCEL_ENV: "preview" }],
  ])("répond 404 %s", async (_label, values) => {
    env(values);
    const response = GET();
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain(KEY);
  });

  it("vit à l'adresse annoncée aux moteurs, lue à chaque requête et ouverte aux robots", async () => {
    expect(INDEXNOW_KEY_PATH).toBe("/indexnow-key.txt");
    expect(dynamic).toBe("force-dynamic");
    env({ SEO_INDEXING_ENABLED: "true", VERCEL_ENV: "production" });
    const { rules } = await robotsRules();
    for (const blocked of [rules.disallow].flat()) {
      expect(INDEXNOW_KEY_PATH.startsWith(blocked)).toBe(false);
    }
  });
});
