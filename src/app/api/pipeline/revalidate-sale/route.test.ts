import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
  after: vi.fn(),
  warmSalePages: vi.fn(),
  submitToIndexNow: vi.fn(),
  from: vi.fn(),
  loadDirectory: vi.fn(),
  loadHearings: vi.fn(),
}));

// `after()` only exists inside a request: the test keeps the callbacks and runs them by hand.
vi.mock("next/server", async () => ({
  ...(await vi.importActual<typeof import("next/server")>("next/server")),
  after: mocks.after,
}));
vi.mock("@/lib/sale-page-warmup", async () => ({
  ...(await vi.importActual<typeof import("@/lib/sale-page-warmup")>("@/lib/sale-page-warmup")),
  warmSalePages: mocks.warmSalePages,
}));
vi.mock("@/lib/public-tribunal-directory.server", () => ({
  tryLoadPublicTribunalDirectory: mocks.loadDirectory,
}));
vi.mock("@/lib/upcoming-hearings.server", async () => ({
  ...(await vi.importActual<typeof import("@/lib/upcoming-hearings.server")>(
    "@/lib/upcoming-hearings.server",
  )),
  tryLoadUpcomingHearings: mocks.loadHearings,
}));
vi.mock("@/lib/indexnow", () => ({ submitToIndexNow: mocks.submitToIndexNow }));
// The route reads no sale from the database: any read would be a regression of the warm-up below.
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: mocks.from } }));

vi.mock("next/cache", () => ({
  revalidateTag: mocks.revalidateTag,
  revalidatePath: mocks.revalidatePath,
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return { ...actual, cache: <T extends (...args: never[]) => unknown>(fn: T) => fn };
});

import { DEPARTMENT_CATALOGUE_CACHE_TAG } from "@/lib/department-pages.server";
import { PUBLIC_CATALOGUE_CACHE_TAG } from "@/lib/public-catalogue.server";
import { SITEMAP_CACHE_TAG } from "@/lib/public-sitemap.server";
import { PUBLIC_TRIBUNAL_ACTIVITY_CACHE_TAG } from "@/lib/public-tribunal-activity.server";
import { TRIBUNAL_SALES_CACHE_TAG } from "@/lib/tribunal-pages.server";
import { HEARINGS_CACHE_TAG } from "@/lib/upcoming-hearings.server";
import { LISTING_READ_TIMEOUT_MS } from "@/lib/sale-listing-expiry.server";
import { MAX_WARMUP_PAGES } from "@/lib/sale-page-warmup";
import { maxDuration, POST } from "./route";

const SECRET = "cron-secret-for-tests";
const ID = "005a914d-563c-427b-88a4-740cbf851afb";
const ELSEWHERE_ID = "22222222-3333-4444-8555-666666666666";
const OTHER_ID = "11111111-2222-4333-8444-555555555555";

function request(body: unknown, authorization?: string, raw = false) {
  return new Request("https://example.test/api/pipeline/revalidate-sale", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(authorization ? { authorization } : {}),
    },
    body: raw ? (body as string) : JSON.stringify(body),
  });
}

describe("POST /api/pipeline/revalidate-sale", () => {
  it("allows the warm-up run after the response enough time (32 pages x 5 s / 4 = 40 s)", () => {
    expect(maxDuration).toBe(60);
    expect((MAX_WARMUP_PAGES * 5_000) / 4 + 20_000).toBeLessThanOrEqual(maxDuration * 1_000);
  });

  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", SECRET);
    mocks.revalidateTag.mockReset();
    mocks.revalidatePath.mockReset();
    mocks.after.mockReset();
    mocks.warmSalePages.mockReset().mockResolvedValue({ requested: 0, warmed: 0, failed: 0 });
    mocks.submitToIndexNow.mockReset().mockResolvedValue({ submitted: 0 });
    mocks.from.mockReset();
    mocks.loadHearings.mockReset().mockResolvedValue({
      status: "ok",
      hearings: [
        { id: OTHER_ID, tribunalCode: "essai" },
        { id: ELSEWHERE_ID, tribunalCode: "autre" },
      ],
      totalCount: 2,
    });
    mocks.loadDirectory.mockReset().mockResolvedValue({
      status: "ok",
      items: [
        {
          code: "essai",
          name: "Bordeaux",
          searchName: "TJ Bordeaux",
          city: null,
          department: "33",
        },
      ],
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("refuses a request without the secret", async () => {
    const response = await POST(request({ saleId: ID }));
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ ok: false, code: "AUTH_REQUIRED" });
    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses a wrong secret", async () => {
    const response = await POST(request({ saleId: ID }, "Bearer not-the-secret"));
    expect(response.status).toBe(401);
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  describe("dedicated PIPELINE_CALLBACK_SECRET", () => {
    const DEDICATED = "pipeline-callback-secret-for-tests";

    it("accepts the dedicated secret", async () => {
      vi.stubEnv("PIPELINE_CALLBACK_SECRET", DEDICATED);
      const response = await POST(request({ saleId: ID }, `Bearer ${DEDICATED}`));
      expect(response.status).toBe(200);
    });

    it("no longer accepts CRON_SECRET once the dedicated secret is set", async () => {
      vi.stubEnv("PIPELINE_CALLBACK_SECRET", DEDICATED);
      const response = await POST(request({ saleId: ID }, `Bearer ${SECRET}`));
      expect(response.status).toBe(401);
      expect(mocks.revalidateTag).not.toHaveBeenCalled();
    });

    it("falls back on CRON_SECRET, with a warning, while the dedicated secret is unset", async () => {
      vi.stubEnv("PIPELINE_CALLBACK_SECRET", "");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const response = await POST(request({ saleId: ID }, `Bearer ${SECRET}`));
      expect(response.status).toBe(200);
      expect(warn.mock.calls.some(([line]) => String(line).includes("cron_secret_fallback"))).toBe(
        true,
      );
      warn.mockRestore();
    });

    it("refuses the dedicated secret value as a bearer when only CRON_SECRET is configured", async () => {
      vi.stubEnv("PIPELINE_CALLBACK_SECRET", "");
      const response = await POST(request({ saleId: ID }, `Bearer ${DEDICATED}`));
      expect(response.status).toBe(401);
    });
  });

  it("refuses every request when no secret is configured (fails closed)", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const response = await POST(request({ saleId: ID }, "Bearer "));
    expect(response.status).toBe(401);
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it("expires the tag and the page of one sale", async () => {
    const response = await POST(request({ saleId: ID.toUpperCase() }, `Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ ok: true, revalidated: [`sale-${ID}`] });
    expect(mocks.revalidateTag).toHaveBeenCalledWith(`sale-${ID}`, { expire: 0 });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/sales/${ID}`);
  });

  it("also expires the catalogue: its data-cache tag and the page behind the rewrite of /sales", async () => {
    const response = await POST(request({ saleId: ID }, `Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(mocks.revalidateTag).toHaveBeenCalledWith(PUBLIC_CATALOGUE_CACHE_TAG, { expire: 0 });
    // The destination of the rewrite: the proxy does not run for revalidations, and a path that
    // matches no route file would expire nothing.
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/sales/defaut");
    // Pages 2 et 3 du catalogue : leurs variantes statiques sont expirées avec la première.
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/sales/defaut/[page]", "page");
    expect(mocks.revalidatePath).not.toHaveBeenCalledWith("/sales");
    expect(mocks.revalidateTag).toHaveBeenCalledTimes(7);
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(14);
  });

  it("also expires the tribunal pages and the upcoming hearings, once per call", async () => {
    const response = await POST(request({ saleIds: [ID, OTHER_ID] }, `Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(TRIBUNAL_SALES_CACHE_TAG).toBe("tribunal-pages");
    expect(HEARINGS_CACHE_TAG).toBe("upcoming-hearings");
    for (const tag of [TRIBUNAL_SALES_CACHE_TAG, HEARINGS_CACHE_TAG]) {
      expect(mocks.revalidateTag.mock.calls.filter(([name]) => name === tag)).toEqual([
        [tag, { expire: 0 }],
      ]);
    }
    // Route dynamique : le motif avec le type « page », comme pour les variantes du catalogue.
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/tribunaux/[slug]", "page");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/audiences-a-venir");
  });

  it("also expires the court activity (data cache) and the court directory, once per call", async () => {
    const response = await POST(request({ saleIds: [ID, OTHER_ID] }, `Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(PUBLIC_TRIBUNAL_ACTIVITY_CACHE_TAG).toBe("public-tribunal-activity");
    expect(
      mocks.revalidateTag.mock.calls.filter(([name]) => name === "public-tribunal-activity"),
    ).toEqual([["public-tribunal-activity", { expire: 0 }]]);
    expect(mocks.revalidatePath.mock.calls.filter(([path]) => path === "/tribunaux")).toEqual([
      ["/tribunaux"],
    ]);
  });

  it("also expires the department pages and the sitemaps, once per call", async () => {
    // Une page de département ou de tribunal qui perd sa dernière vente peut passer en `noindex` : elle ne doit
    // pas rester annoncée par `/sitemap.xml`, ni une vente retirée par `/sales/sitemap/<n>.xml`.
    const response = await POST(request({ saleIds: [ID, OTHER_ID] }, `Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(DEPARTMENT_CATALOGUE_CACHE_TAG).toBe("department-pages");
    expect(SITEMAP_CACHE_TAG).toBe("public-sitemap");
    for (const tag of [DEPARTMENT_CATALOGUE_CACHE_TAG, SITEMAP_CACHE_TAG]) {
      expect(mocks.revalidateTag.mock.calls.filter(([name]) => name === tag)).toEqual([
        [tag, { expire: 0 }],
      ]);
    }
    for (const call of [
      ["/ventes-encheres-immobilieres"],
      ["/ventes-encheres-immobilieres/[departement]", "page"],
      ["/sitemap.xml"],
    ]) {
      expect(mocks.revalidatePath.mock.calls.filter(([path]) => path === call[0])).toEqual([call]);
    }
  });

  it("also expires the pages by type of property or sale, once per call", async () => {
    // Leurs lectures sont sous l'étiquette du catalogue public (expirée une fois) ; les pages, ici.
    const response = await POST(request({ saleIds: [ID, OTHER_ID] }, `Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    for (const path of [
      "/maison-aux-encheres",
      "/appartement-aux-encheres",
      "/encheres-notariales",
      "/ventes-immobilieres-etat",
    ]) {
      expect(mocks.revalidatePath.mock.calls.filter(([called]) => called === path)).toEqual([
        [path],
      ]);
    }
  });

  it("expires the catalogue once per call, however many sales are withdrawn or changed", async () => {
    const response = await POST(request({ saleIds: [ID, OTHER_ID, ID] }, `Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    const catalogueTags = mocks.revalidateTag.mock.calls.filter(
      ([tag]) => tag === PUBLIC_CATALOGUE_CACHE_TAG,
    );
    expect(catalogueTags).toEqual([[PUBLIC_CATALOGUE_CACHE_TAG, { expire: 0 }]]);
    const defaultPages = mocks.revalidatePath.mock.calls.filter(
      ([path]) => path === "/sales/defaut",
    );
    expect(defaultPages).toHaveLength(1);
    // Two sales: two tags and two pages for them, plus the catalogue (first page and page variants),
    // the home page, the tribunal pages and the hearings, the court activity and the court directory,
    // the department pages, the four pages by type of property or sale and the sitemaps.
    expect(mocks.revalidateTag).toHaveBeenCalledTimes(8);
    expect(mocks.revalidatePath).toHaveBeenCalledTimes(15);
  });

  describe("listedOn: where the withdrawn sales were listed", () => {
    const SHARED_TAGS = [
      TRIBUNAL_SALES_CACHE_TAG,
      PUBLIC_TRIBUNAL_ACTIVITY_CACHE_TAG,
      DEPARTMENT_CATALOGUE_CACHE_TAG,
    ];
    const paths = () => mocks.revalidatePath.mock.calls.map(([path]) => path as string);
    const tags = () => mocks.revalidateTag.mock.calls.map(([tag]) => tag as string);
    const detailPages = () =>
      paths().filter((path) => /^\/(tribunaux|ventes-encheres-immobilieres)\/./.test(path));

    it("expires only the tribunal and department pages that showed them", async () => {
      const response = await POST(
        request(
          { saleIds: [ID], listedOn: [{ tribunal: "essai", department: "33" }] },
          `Bearer ${SECRET}`,
        ),
      );
      expect(response.status).toBe(200);
      expect(detailPages().sort()).toEqual([
        "/tribunaux/tribunal-judiciaire-bordeaux",
        "/ventes-encheres-immobilieres/charente-maritime",
        "/ventes-encheres-immobilieres/dordogne",
        "/ventes-encheres-immobilieres/gironde",
        "/ventes-encheres-immobilieres/landes",
        "/ventes-encheres-immobilieres/lot-et-garonne",
      ]);
      // Une étiquette partagée expirerait toutes les pages qui ont lu ces données.
      for (const tag of SHARED_TAGS) expect(tags()).not.toContain(tag);
      // Les pages qui lisent les mêmes données partagées sont expirées par leur chemin.
      for (const path of [
        "/",
        "/tribunaux",
        "/ventes-encheres-immobilieres",
        "/audiences-a-venir",
        "/sitemap.xml",
      ]) {
        expect(paths(), path).toContain(path);
      }
    });

    it("expires the pages of the sales of the same court, not of every sale", async () => {
      const response = await POST(
        request(
          { saleIds: [ID], listedOn: [{ tribunal: "essai", department: "33" }] },
          `Bearer ${SECRET}`,
        ),
      );
      expect(response.status).toBe(200);
      // Chaque fiche lit les audiences : leur étiquette expirerait toutes les fiches.
      expect(tags()).not.toContain(HEARINGS_CACHE_TAG);
      expect(paths()).toContain("/audiences-a-venir");
      expect(paths()).toContain(`/sales/${OTHER_ID}`);
      expect(paths()).not.toContain(`/sales/${ELSEWHERE_ID}`);
    });

    it("expires them all when the court directory does not answer in time", async () => {
      vi.useFakeTimers();
      try {
        mocks.loadDirectory.mockReturnValue(new Promise(() => undefined));
        mocks.loadHearings.mockReturnValue(new Promise(() => undefined));
        const response = POST(
          request(
            { saleIds: [ID], listedOn: [{ tribunal: "essai", department: "33" }] },
            `Bearer ${SECRET}`,
          ),
        );
        // Ce qui ne demande aucune lecture n'attend pas.
        await vi.advanceTimersByTimeAsync(LISTING_READ_TIMEOUT_MS - 1);
        for (const path of ["/", "/maison-aux-encheres", "/sitemap.xml"]) {
          expect(paths(), path).toContain(path);
        }
        expect(tags()).not.toContain(HEARINGS_CACHE_TAG);
        await vi.advanceTimersByTimeAsync(1);
        expect((await response).status).toBe(200);
        expect(tags()).toEqual(expect.arrayContaining([...SHARED_TAGS, HEARINGS_CACHE_TAG]));
      } finally {
        vi.useRealTimers();
      }
    });

    it("expires every sale page when the hearings cannot be read", async () => {
      mocks.loadHearings.mockResolvedValue({ status: "error" });
      await POST(
        request(
          { saleIds: [ID], listedOn: [{ tribunal: "essai", department: "33" }] },
          `Bearer ${SECRET}`,
        ),
      );
      expect(tags()).toContain(HEARINGS_CACHE_TAG);
    });

    it.each([
      ["an unknown court", [{ tribunal: "inconnu", department: "33" }]],
      ["no listing at all", undefined],
    ])("expires them all with %s", async (_label, listedOn) => {
      const response = await POST(request({ saleIds: [ID], listedOn }, `Bearer ${SECRET}`));
      expect(response.status).toBe(200);
      expect(detailPages()).toEqual([
        "/tribunaux/[slug]",
        "/ventes-encheres-immobilieres/[departement]",
      ]);
      for (const tag of SHARED_TAGS) expect(tags()).toContain(tag);
      if (!listedOn) expect(tags()).toContain(HEARINGS_CACHE_TAG);
    });
  });

  it("expires several sales once each", async () => {
    const response = await POST(request({ saleIds: [ID, OTHER_ID, ID] }, `Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      revalidated: [`sale-${ID}`, `sale-${OTHER_ID}`],
    });
    // Two sales, plus the catalogue, the tribunal pages, the hearings, the court activity, the
    // department catalogue and the sales sitemap.
    expect(mocks.revalidateTag).toHaveBeenCalledWith(`sale-${ID}`, { expire: 0 });
    expect(mocks.revalidateTag).toHaveBeenCalledWith(`sale-${OTHER_ID}`, { expire: 0 });
    expect(mocks.revalidateTag).toHaveBeenCalledTimes(8);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/sales/${OTHER_ID}`);
  });

  it("schedules one warm-up of the list pages after the response, without running it", async () => {
    const response = await POST(
      request({ saleIds: [ID, OTHER_ID, ID.toUpperCase()] }, `Bearer ${SECRET}`),
    );
    expect(response.status).toBe(200);
    // Scheduled, not awaited: the response does not wait for any request to the site.
    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(mocks.warmSalePages).not.toHaveBeenCalled();

    const [callback] = mocks.after.mock.calls[0] as [() => unknown];
    await callback();

    // Only the public `/sales`, its static pages 2 and 3 (rewritten to the variants that were just
    // expired) and the upcoming hearings: the sale and court pages are left to their first visitor
    // (Vercel ISR writes and active CPU, 30/10/2026), so no court is read either.
    expect(mocks.warmSalePages).toHaveBeenCalledTimes(1);
    expect(mocks.warmSalePages).toHaveBeenCalledWith([], {
      requestId: response.headers.get("x-request-id"),
      extraPaths: ["/sales", "/sales?page=2", "/sales?page=3", "/audiences-a-venir"],
    });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("announces the pages of the sales to IndexNow after the response, once per sale", async () => {
    const response = await POST(
      request({ saleIds: [ID, OTHER_ID, ID.toUpperCase()] }, `Bearer ${SECRET}`),
    );
    expect(mocks.submitToIndexNow).not.toHaveBeenCalled();

    const [callback] = mocks.after.mock.calls[0] as [() => unknown];
    await callback();

    expect(mocks.submitToIndexNow).toHaveBeenCalledTimes(1);
    expect(mocks.submitToIndexNow).toHaveBeenCalledWith([`/sales/${ID}`, `/sales/${OTHER_ID}`], {
      requestId: response.headers.get("x-request-id"),
    });
  });

  it.each([
    ["an empty object", {}],
    ["a malformed identifier", { saleId: "not-a-uuid" }],
    ["an empty list", { saleIds: [] }],
    ["a path traversal attempt", { saleId: `${ID}/../../admin` }],
    ["unexpected fields", { saleId: ID, path: "/admin" }],
    ["an incomplete listing", { saleIds: [ID], listedOn: [{ department: "33" }] }],
    ["too many sales", { saleIds: Array.from({ length: 101 }, () => ID) }],
  ])("rejects %s with 400 and invalidates nothing", async (_label, body) => {
    const response = await POST(request(body, `Bearer ${SECRET}`));
    expect(response.status).toBe(400);
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("rejects a body that is not JSON", async () => {
    const response = await POST(request("{nope", `Bearer ${SECRET}`, true));
    expect(response.status).toBe(400);
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });
});
