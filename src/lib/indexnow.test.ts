import { describe, expect, it, vi } from "vitest";
import { INDEXNOW_KEY_PATH, indexNowKey, submitToIndexNow } from "./indexnow";

const KEY = "test-test-test-test";
const OPEN = {
  INDEXNOW_KEY: KEY,
  SEO_INDEXING_ENABLED: "true",
  VERCEL_ENV: "production",
  SITE_URL: "https://immojudis.com",
};
const SALE = "/sales/005a914d-563c-427b-88a4-740cbf851afb";

function harness(status = 200) {
  const fetchImpl = vi.fn(async () => new Response(null, { status }));
  const log = vi.fn();
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls: fetchImpl.mock.calls, log };
}

describe("indexNowKey", () => {
  it("rend la clé bien formée, sans les espaces autour", () => {
    expect(indexNowKey({ INDEXNOW_KEY: ` ${KEY} ` })).toBe(KEY);
  });

  it.each([undefined, "", "court", "avec espace 12345", "é".repeat(12), "a".repeat(129)])(
    "compte %j comme absente",
    (value) => {
      expect(indexNowKey({ INDEXNOW_KEY: value })).toBeNull();
    },
  );
});

describe("submitToIndexNow", () => {
  it("envoie une seule requête, avec l'hôte, la clé, son fichier et les adresses absolues", async () => {
    const { fetchImpl, calls, log } = harness();
    const summary = await submitToIndexNow([SALE, SALE, "/sales/autre"], {
      env: OPEN,
      fetchImpl,
      log,
    });
    expect(summary).toEqual({ submitted: 2, status: 200 });
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.indexnow.org/indexnow");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      host: "immojudis.com",
      key: KEY,
      keyLocation: `https://immojudis.com${INDEXNOW_KEY_PATH}`,
      urlList: [`https://immojudis.com${SALE}`, "https://immojudis.com/sales/autre"],
    });
  });

  it("compte 202 (clé en cours de vérification) comme reçu", async () => {
    const { fetchImpl, log } = harness(202);
    expect(await submitToIndexNow([SALE], { env: OPEN, fetchImpl, log })).toEqual({
      submitted: 1,
      status: 202,
    });
  });

  it.each([
    ["sans adresse", [], OPEN, "no-url"],
    ["sans clé", [SALE], { ...OPEN, INDEXNOW_KEY: undefined }, "key-not-configured"],
    ["clé mal formée", [SALE], { ...OPEN, INDEXNOW_KEY: "trop court" }, "key-not-configured"],
    ["site fermé", [SALE], { ...OPEN, SEO_INDEXING_ENABLED: "false" }, "site-not-indexable"],
    ["aperçu Vercel", [SALE], { ...OPEN, VERCEL_ENV: "preview" }, "site-not-indexable"],
    ["sans origine", [SALE], { ...OPEN, SITE_URL: undefined }, "origin-not-configured"],
  ] as const)("n'envoie rien %s", async (_label, paths, env, skipped) => {
    const { fetchImpl, calls, log } = harness();
    expect(await submitToIndexNow(paths, { env, fetchImpl, log })).toEqual({
      submitted: 0,
      skipped,
    });
    expect(calls).toHaveLength(0);
  });

  it.each([400, 403, 422, 429, 500])("journalise un refus %i sans lever", async (status) => {
    const { fetchImpl, log } = harness(status);
    expect(await submitToIndexNow([SALE], { env: OPEN, fetchImpl, log })).toEqual({
      submitted: 0,
      status,
      failed: true,
    });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: "failed", status }));
  });

  it("ne lève pas quand le réseau échoue, et ne relance pas", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const log = vi.fn();
    expect(
      await submitToIndexNow([SALE], {
        env: OPEN,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        log,
      }),
    ).toEqual({ submitted: 0, failed: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("n'écrit jamais la clé dans le journal", async () => {
    const { fetchImpl, log } = harness(403);
    await submitToIndexNow([SALE], { env: OPEN, fetchImpl, log });
    expect(JSON.stringify(log.mock.calls)).not.toContain(KEY);
  });
});
