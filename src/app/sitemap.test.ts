import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadSitemapSales: vi.fn(),
  loadSitemapSaleTotal: vi.fn(),
  loadTribunalActivity: vi.fn(),
  loadDepartments: vi.fn(),
  loadHearings: vi.fn(),
  loadSaleLandingPaths: vi.fn(),
  loadListingPageDates: vi.fn(),
}));

vi.mock("@/lib/listing-page-dates.server", async () => ({
  ...(await vi.importActual<typeof import("@/lib/listing-page-dates.server")>(
    "@/lib/listing-page-dates.server",
  )),
  loadListingPageDates: mocks.loadListingPageDates,
}));

vi.mock("@/lib/sale-landing-pages.server", () => ({
  loadIndexableSaleLandingPaths: mocks.loadSaleLandingPaths,
}));

vi.mock("@/lib/upcoming-hearings.server", () => ({
  tryLoadUpcomingHearings: mocks.loadHearings,
}));

vi.mock("@/lib/department-pages.server", () => ({
  tryLoadDepartmentCatalogue: mocks.loadDepartments,
}));

vi.mock("@/lib/public-tribunal-activity.server", () => ({
  loadPublicTribunalActivity: mocks.loadTribunalActivity,
}));

vi.mock("@/lib/public-sitemap.server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/public-sitemap.server")>(
    "@/lib/public-sitemap.server",
  );
  return {
    ...actual,
    loadSitemapSales: mocks.loadSitemapSales,
    loadSitemapSaleTotal: mocks.loadSitemapSaleTotal,
  };
});

import sitemap, { maxDuration } from "./sitemap";
import { robotsRules as robots, robotsTxt } from "./robots.txt/rules";
import { GET as robotsRoute } from "./robots.txt/route";
import resourcesSitemap from "./ressources/sitemap";
import formerTribunalSitemap from "./tribunaux/sitemap";
import { contactReportPath, lawyerReportPath } from "@/lib/contact-message";
import { salesCompareHref } from "@/lib/navigation";
import salesSitemap, { generateSitemaps as generateSalesSitemaps } from "./sales/sitemap";
import nextConfig from "../../next.config";
import { listingPageDates } from "@/lib/listing-page-dates.server";
import { SITEMAP_URL_LIMIT } from "@/lib/public-sitemap.server";
import { OBSERVATORY_EDITION } from "@/lib/observatory";
import { GUIDE_LAST_UPDATED } from "@/lib/guide-dates";
import {
  aggregateDepartments,
  DEPARTMENT_PAGES_MAX_DURATION_SECONDS,
  type DepartmentSaleInput,
} from "@/lib/department-pages";
import { SALE_LANDING_KEYS, SALE_LANDING_PAGES } from "@/lib/sale-landing-pages";
import { CHANGELOG_PAGE, CONTENT_PAGES, COVERAGE_PAGE } from "@/lib/page-content";

function departmentSales(department: string, count: number): DepartmentSaleInput[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${department}-${index}`,
    department,
    city: "Ville",
    propertyType: "house",
    saleDate: "2026-11-10T13:00:00Z",
    startingPriceEur: 60_000,
    surfaceM2: 70,
    venueType: "tribunal",
    status: "scheduled",
  }));
}

const manySales = Array.from({ length: 2276 }, (_, index) => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  lastModified: new Date(Date.UTC(2026, 9, 9, 12, 0, 0) - index * 60_000).toISOString(),
}));

describe("sitemap.xml (static pages)", () => {
  beforeEach(() => {
    process.env.SITE_URL = "https://immojudis.com";
    mocks.loadSitemapSales.mockReset();
    mocks.loadSitemapSaleTotal.mockReset();
    mocks.loadTribunalActivity.mockReset();
    mocks.loadTribunalActivity.mockResolvedValue({ status: "ok", items: [{ code: "pau" }] });
    mocks.loadDepartments.mockReset();
    mocks.loadDepartments.mockResolvedValue({ status: "error" });
    mocks.loadHearings.mockReset();
    mocks.loadHearings.mockResolvedValue({ status: "error" });
    mocks.loadSaleLandingPaths.mockReset();
    mocks.loadSaleLandingPaths.mockResolvedValue([]);
    mocks.loadListingPageDates.mockReset();
    mocks.loadListingPageDates.mockResolvedValue(listingPageDates([]));
  });
  afterEach(() => {
    delete process.env.SITE_URL;
    vi.restoreAllMocks();
  });

  it("allows the render the duration of a full catalogue read", () => {
    expect(maxDuration).toBe(60);
    expect(maxDuration).toBe(DEPARTMENT_PAGES_MAX_DURATION_SECONDS);
  });

  it("is served from the cache and rebuilt every hour, never on every request", async () => {
    const module = await import("./sitemap");
    const { PUBLIC_TRIBUNAL_ACTIVITY_REVALIDATE_SECONDS } = await vi.importActual<
      typeof import("@/lib/public-tribunal-activity.server")
    >("@/lib/public-tribunal-activity.server");
    expect(module.revalidate).toBe(3600);
    expect(module.revalidate).toBe(PUBLIC_TRIBUNAL_ACTIVITY_REVALIDATE_SECONDS);
    // `force-dynamic` would rebuild the file (3.5 s of readings) on every request.
    expect(module).not.toHaveProperty("dynamic");
  });

  it("reads the courts, the departments and the hearings together, not one after the other", async () => {
    const order: string[] = [];
    const slow = <T>(label: string, value: T) =>
      new Promise<T>((resolve) => {
        order.push(`start ${label}`);
        setTimeout(() => {
          order.push(`end ${label}`);
          resolve(value);
        }, 0);
      });
    mocks.loadTribunalActivity.mockImplementation(() =>
      slow("courts", { status: "ok", items: [{ code: "pau" }] }),
    );
    mocks.loadDepartments.mockImplementation(() => slow("departments", { status: "error" }));
    mocks.loadHearings.mockImplementation(() => slow("hearings", { status: "error" }));
    mocks.loadSaleLandingPaths.mockImplementation(() => slow("pages by type", []));
    mocks.loadListingPageDates.mockImplementation(() => slow("dates", listingPageDates([])));
    await sitemap();
    // The readings have all started before the first one ends.
    const firstEnd = order.findIndex((step) => step.startsWith("end"));
    // (The courts are asked twice: by the page list and by the courts-and-hearings paths.)
    expect(new Set(order.slice(0, firstEnd))).toEqual(
      new Set([
        "start courts",
        "start departments",
        "start hearings",
        "start pages by type",
        "start dates",
      ]),
    );
  });

  it("lists the pages only: no sale and no article", async () => {
    mocks.loadSitemapSales.mockResolvedValue(manySales);
    const entries = await sitemap();
    const paths = entries.map((entry) => new URL(entry.url).pathname);
    expect(paths).toContain("/");
    expect(paths).toContain("/ressources");
    expect(paths).toContain("/ventes-immobilieres-judiciaires");
    expect(paths.filter((path) => path.startsWith("/sales/"))).toEqual([]);
    expect(paths.filter((path) => path.startsWith("/ressources/"))).toEqual([]);
    expect(entries.every((entry) => new URL(entry.url).origin === "https://immojudis.com")).toBe(
      true,
    );
  });

  it("includes /tribunaux and gives every static page a real last-modified date", async () => {
    mocks.loadSitemapSales.mockResolvedValue(manySales);
    const entries = await sitemap();
    const byUrl = new Map(entries.map((entry) => [entry.url, entry]));
    expect(byUrl.has("https://immojudis.com/tribunaux")).toBe(true);
    expect(byUrl.has("https://immojudis.com/annonce-exemple")).toBe(true);
    for (const path of [
      "",
      "/avocats",
      "/offres",
      "/ressources",
      "/annonce-exemple",
      "/legal",
      "/classement-des-annonces",
    ]) {
      expect(byUrl.get(`https://immojudis.com${path}`)?.lastModified).toBeTruthy();
    }
  });

  it("dates the pages that list sales by the last change of their list", async () => {
    mocks.loadDepartments.mockResolvedValue({
      status: "ok",
      catalogue: aggregateDepartments(departmentSales("33", 3)),
    });
    mocks.loadListingPageDates.mockResolvedValue(
      listingPageDates([
        { kind: "catalogue", key: "", changed_at: "2026-12-28T09:00:00Z" },
        { kind: "department", key: "33", changed_at: "2026-12-20T09:00:00Z" },
        { kind: "department", key: "57", changed_at: "2026-12-27T09:00:00Z" },
        { kind: "tribunal", key: "pau", changed_at: "2026-12-25T09:00:00Z" },
      ]),
    );
    const byUrl = new Map((await sitemap()).map((entry) => [entry.url, entry.lastModified]));
    const date = (path: string) => byUrl.get(`https://immojudis.com${path}`);
    expect(date("/sales")).toBe("2026-12-28T09:00:00Z");
    expect(date("/ventes-encheres-immobilieres/gironde")).toBe("2026-12-20T09:00:00Z");
    // The index changes with any department, even one that has just lost its last sale.
    expect(date("/ventes-encheres-immobilieres")).toBe("2026-12-27T09:00:00Z");
    expect(date("/tribunaux")).toBe("2026-12-25T09:00:00Z");
  });

  it("gives no date, never a technical one, to a list whose last change is unknown", async () => {
    mocks.loadDepartments.mockResolvedValue({
      status: "ok",
      catalogue: aggregateDepartments(departmentSales("33", 3)),
    });
    const entries = (await sitemap()).filter(({ url }) =>
      /\/(sales|tribunaux|ventes-encheres-immobilieres(\/.*)?)$/.test(url),
    );
    expect(entries.length).toBeGreaterThan(3);
    for (const entry of entries) expect(entry).not.toHaveProperty("lastModified");
  });

  it("never reads the sales themselves for a date", async () => {
    mocks.loadSitemapSales.mockResolvedValue(manySales);
    const entries = await sitemap();
    expect(mocks.loadSitemapSales).not.toHaveBeenCalled();
    expect(entries.find((entry) => entry.url === "https://immojudis.com/sales")).toEqual({
      url: "https://immojudis.com/sales",
    });
  });

  it("dates the pages that changed after 8 October by their real last change", async () => {
    mocks.loadSitemapSales.mockResolvedValue([]);
    const byUrl = new Map((await sitemap()).map((entry) => [entry.url, entry.lastModified]));
    expect(byUrl.get("https://immojudis.com/offres")).toBe("2026-10-28");
    const articleDates = resourcesSitemap().map((entry) => String(entry.lastModified));
    expect(articleDates).toContain(byUrl.get("https://immojudis.com/ressources"));
    expect(byUrl.get("https://immojudis.com/ressources")).toBe([...articleDates].sort().at(-1));
    expect(byUrl.get("https://immojudis.com/annonce-exemple")).toBe("2026-10-28");
  });

  it("dates the home page by the 28 October rework (hero, example, pillar links)", async () => {
    mocks.loadSitemapSales.mockResolvedValue([]);
    const byUrl = new Map((await sitemap()).map((entry) => [entry.url, entry.lastModified]));
    expect(byUrl.get("https://immojudis.com")).toBe("2026-10-28");
  });

  it("dates the guide with the date it displays (GUIDE_LAST_UPDATED), not its own copy", async () => {
    mocks.loadSitemapSales.mockResolvedValue([]);
    const byUrl = new Map((await sitemap()).map((entry) => [entry.url, entry.lastModified]));
    expect(byUrl.get("https://immojudis.com/ventes-immobilieres-judiciaires")).toBe(
      GUIDE_LAST_UPDATED,
    );
    // The guide re-exports the same constant its page displays.
    const guide = await import("./ventes-immobilieres-judiciaires/resources-guide");
    expect(guide.GUIDE_LAST_UPDATED).toBe(GUIDE_LAST_UPDATED);
  });

  it("stays available when the catalogue cannot be read", async () => {
    mocks.loadSitemapSales.mockRejectedValue(new Error("down"));
    const entries = await sitemap();
    const sales = entries.find((entry) => entry.url === "https://immojudis.com/sales");
    expect(sales).toBeDefined();
    expect(sales).not.toHaveProperty("lastModified");
    expect(entries.length).toBeGreaterThan(10);
  });

  it("lists /offres, the address of the offers page, not its /accompagnement redirect", async () => {
    mocks.loadSitemapSales.mockResolvedValue([]);
    const urls = (await sitemap()).map((entry) => entry.url);
    expect(urls).toContain("https://immojudis.com/offres");
    expect(urls).not.toContain("https://immojudis.com/accompagnement");
  });

  it("does not list /tribunaux while no court is listed", async () => {
    mocks.loadSitemapSales.mockResolvedValue([]);
    mocks.loadTribunalActivity.mockResolvedValue({ status: "ok", items: [] });
    const urls = (await sitemap()).map((entry) => entry.url);
    expect(urls).not.toContain("https://immojudis.com/tribunaux");
    expect(urls).toContain("https://immojudis.com/sales");
  });

  it("keeps /tribunaux listed when the courts could not be read", async () => {
    mocks.loadSitemapSales.mockResolvedValue([]);
    mocks.loadTribunalActivity.mockResolvedValue({ status: "error" });
    const urls = (await sitemap()).map((entry) => entry.url);
    expect(urls).toContain("https://immojudis.com/tribunaux");
  });

  it("lists the « Préparer une enchère » page with the date of its publication", async () => {
    mocks.loadSitemapSales.mockResolvedValue([]);
    const byUrl = new Map((await sitemap()).map((entry) => [entry.url, entry.lastModified]));
    expect(byUrl.get("https://immojudis.com/preparer-une-enchere")).toBe("2026-12-09");
  });

  it("lists the market-gap method page with its real last change", async () => {
    mocks.loadSitemapSales.mockResolvedValue([]);
    const byUrl = new Map((await sitemap()).map((entry) => [entry.url, entry.lastModified]));
    expect(byUrl.get("https://immojudis.com/methode-ecart-marche")).toBe("2026-10-15");
  });

  it("lists the observatory page with the date of its last revision", async () => {
    mocks.loadSitemapSales.mockResolvedValue([]);
    const byUrl = new Map((await sitemap()).map((entry) => [entry.url, entry.lastModified]));
    expect(byUrl.get("https://immojudis.com/observatoire-encheres-immobilieres")).toBe(
      OBSERVATORY_EDITION.date,
    );
  });

  it("lists the pepite method page, and dates the pages changed on 26 October by their real last change", async () => {
    mocks.loadSitemapSales.mockResolvedValue([]);
    const byUrl = new Map((await sitemap()).map((entry) => [entry.url, entry.lastModified]));
    expect(byUrl.get("https://immojudis.com/methode-pepites")).toBe("2026-10-28");
    expect(byUrl.get("https://immojudis.com/classement-des-annonces")).toBe("2026-10-26");
    expect(byUrl.get("https://immojudis.com/a-propos")).toBe("2026-10-26");
    expect(byUrl.get("https://immojudis.com/legal")).toBe("2026-10-26");
    // La fonction de rétractation en ligne, trouvable par les moteurs comme les autres pages légales.
    expect(byUrl.get("https://immojudis.com/renoncer-au-contrat")).toBe("2026-12-21");
    expect(byUrl.get("https://immojudis.com/conditions-generales")).toBe("2026-10-26");
  });

  it("lists the pages of src/content/pages/, dated by the updatedAt of their file", async () => {
    mocks.loadSitemapSales.mockResolvedValue([]);
    const byUrl = new Map((await sitemap()).map((entry) => [entry.url, entry.lastModified]));
    expect(byUrl.get("https://immojudis.com/couverture")).toBe(COVERAGE_PAGE.updatedAt);
    expect(byUrl.get("https://immojudis.com/nouveautes")).toBe(CHANGELOG_PAGE.updatedAt);
    for (const page of CONTENT_PAGES) {
      expect(byUrl.get(`https://immojudis.com${page.path}`), page.path).toMatch(
        /^\d{4}-\d{2}-\d{2}$/,
      );
    }
  });

  describe("department pages", () => {
    const catalogue = aggregateDepartments([
      ...departmentSales("33", 3),
      ...departmentSales("57", 1),
    ]);

    it("lists the index and every department with a sale or a history, same rule as their robots tag", async () => {
      mocks.loadSitemapSales.mockResolvedValue([]);
      mocks.loadDepartments.mockResolvedValue({ status: "ok", catalogue });
      const paths = (await sitemap()).map((entry) => new URL(entry.url).pathname);
      expect(paths).toContain("/ventes-encheres-immobilieres");
      expect(paths).toContain("/ventes-encheres-immobilieres/gironde");
      // No upcoming sale, but recorded adjudications since 2014.
      expect(paths).toContain("/ventes-encheres-immobilieres/martinique");
      // Moselle has no recorded history: its one sale lists it. Bas-Rhin has neither.
      expect(paths).toContain("/ventes-encheres-immobilieres/moselle");
      expect(paths).not.toContain("/ventes-encheres-immobilieres/bas-rhin");
      expect(
        paths.filter((path) => path.startsWith("/ventes-encheres-immobilieres/")),
      ).toHaveLength(98);
    });

    it("keeps the index and the departments with a history when the catalogue cannot be read", async () => {
      mocks.loadSitemapSales.mockResolvedValue([]);
      mocks.loadDepartments.mockResolvedValue({ status: "error" });
      const paths = (await sitemap()).map((entry) => new URL(entry.url).pathname);
      expect(paths).toContain("/ventes-encheres-immobilieres");
      expect(paths).toContain("/ventes-encheres-immobilieres/martinique");
      expect(paths).not.toContain("/ventes-encheres-immobilieres/moselle");
    });

    it("never lists a department page from /sales or from the articles sitemap", async () => {
      mocks.loadSitemapSales.mockResolvedValue([]);
      mocks.loadDepartments.mockResolvedValue({ status: "ok", catalogue });
      const urls = (await sitemap()).map((entry) => entry.url);
      expect(new Set(urls).size).toBe(urls.length);
      // Le chemin des pages de département, pas le mot : un article peut avoir « ventes-encheres »
      // dans son slug (/ressources/ou-trouver-ventes-encheres-judiciaires-immobilieres).
      expect(
        resourcesSitemap().some((entry) => entry.url.includes("/ventes-encheres-immobilieres")),
      ).toBe(false);
    });
  });

  describe("pages by type of property or sale", () => {
    it("lists the indexable ones (at least 3 upcoming sales, same threshold as their robots tag)", async () => {
      mocks.loadSitemapSales.mockResolvedValue([]);
      mocks.loadSaleLandingPaths.mockResolvedValue([
        "/maison-aux-encheres",
        "/encheres-notariales",
      ]);
      const entries = await sitemap();
      const paths = entries.map((entry) => new URL(entry.url).pathname);
      expect(paths).toContain("/maison-aux-encheres");
      expect(paths).toContain("/encheres-notariales");
      expect(paths).not.toContain("/appartement-aux-encheres");
      expect(paths).not.toContain("/ventes-immobilieres-etat");
      // No last-modified date: the list changes with every collection, not the page itself.
      const registry = new Set(SALE_LANDING_KEYS.map((key) => SALE_LANDING_PAGES[key].path));
      const landing = entries.filter((item) => registry.has(new URL(item.url).pathname));
      expect(landing).toHaveLength(2);
      for (const entry of landing) expect(entry).not.toHaveProperty("lastModified");
    });

    it("lists none of them when none qualifies or the readings failed", async () => {
      mocks.loadSitemapSales.mockResolvedValue([]);
      mocks.loadSaleLandingPaths.mockResolvedValue([]);
      const paths = (await sitemap()).map((entry) => new URL(entry.url).pathname);
      for (const path of [
        "/maison-aux-encheres",
        "/appartement-aux-encheres",
        "/encheres-notariales",
        "/ventes-immobilieres-etat",
      ]) {
        expect(paths).not.toContain(path);
      }
    });
  });

  it("leaves out changeFrequency and priority, which search engines ignore", async () => {
    mocks.loadSitemapSales.mockResolvedValue(manySales.slice(0, 3));
    const entries = [...(await sitemap()), ...resourcesSitemap()];
    expect(entries.some((entry) => "changeFrequency" in entry || "priority" in entry)).toBe(false);
  });

  it("never lists the source of a redirect declared in next.config.ts", async () => {
    mocks.loadSitemapSales.mockResolvedValue(manySales.slice(0, 3));
    const paths = [...(await sitemap()), ...resourcesSitemap()].map(
      (entry) => new URL(entry.url).pathname,
    );
    const redirects = await nextConfig.redirects!();
    expect(redirects.length).toBeGreaterThan(0);
    for (const { source } of redirects) {
      const pattern = new RegExp(
        `^${source.replace(/:[A-Za-z]+\*/g, ".*").replace(/:[A-Za-z]+/g, "[^/]+")}$`,
      );
      expect(
        paths.filter((path) => pattern.test(path)),
        `le sitemap liste une source de redirection (${source})`,
      ).toEqual([]);
    }
  });
});

describe("/ressources/sitemap.xml (articles)", () => {
  beforeEach(() => {
    process.env.SITE_URL = "https://immojudis.com";
  });
  afterEach(() => {
    delete process.env.SITE_URL;
  });

  it("lists every article, and only the articles", () => {
    const entries = resourcesSitemap();
    // One entry per article file of src/content/resources/ (the README is not an article): the
    // count follows the content folder instead of a number to bump with every new article.
    const articleFiles = readdirSync(join(process.cwd(), "src/content/resources")).filter((name) =>
      name.endsWith(".json"),
    );
    expect(articleFiles.length).toBeGreaterThanOrEqual(19);
    expect(entries).toHaveLength(articleFiles.length);
    for (const entry of entries) {
      expect(entry.url).toMatch(/^https:\/\/immojudis\.com\/ressources\/[a-z0-9-]+$/);
      expect(entry.lastModified).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("dates an article by its last change (updatedAt), else by its publication", () => {
    const byUrl = new Map(resourcesSitemap().map((entry) => [entry.url, entry.lastModified]));
    // Published on 05/10, updated on 14/11 (direct answer and FAQ).
    expect(byUrl.get("https://immojudis.com/ressources/prix-plafond-encheres-immobilieres")).toBe(
      "2026-11-14",
    );
    // Published on 13/10, updated on 23/12 (base departmental rate at 3.80 %).
    expect(byUrl.get("https://immojudis.com/ressources/frais-vente-encheres-judiciaire")).toBe(
      "2026-12-23",
    );
  });
});

describe("/sales/sitemap/[id].xml (sales)", () => {
  beforeEach(() => {
    process.env.SITE_URL = "https://immojudis.com";
    mocks.loadSitemapSales.mockReset();
    mocks.loadSitemapSaleTotal.mockReset();
  });
  afterEach(() => {
    delete process.env.SITE_URL;
  });

  it("generates one file per started block of 5 000 sales, none for an empty catalogue", async () => {
    mocks.loadSitemapSaleTotal.mockResolvedValue(0);
    expect(await generateSalesSitemaps()).toEqual([]);
    mocks.loadSitemapSaleTotal.mockResolvedValue(2276);
    expect(await generateSalesSitemaps()).toEqual([{ id: 0 }]);
    mocks.loadSitemapSaleTotal.mockResolvedValue(SITEMAP_URL_LIMIT + 1);
    expect(await generateSalesSitemaps()).toEqual([{ id: 0 }, { id: 1 }]);
    mocks.loadSitemapSaleTotal.mockRejectedValue(new Error("down"));
    expect(await generateSalesSitemaps()).toEqual([]);
  });

  it("lists the sales of file 0 from the first one, with the date of their last visible change", async () => {
    mocks.loadSitemapSales.mockResolvedValue(manySales);
    const entries = await salesSitemap({ id: Promise.resolve("0") });
    expect(mocks.loadSitemapSales).toHaveBeenCalledWith(0, SITEMAP_URL_LIMIT);
    expect(entries).toHaveLength(2276);
    expect(entries[1]).toEqual({
      url: `https://immojudis.com/sales/${manySales[1].id}`,
      lastModified: manySales[1].lastModified,
    });
  });

  it("emits no lastmod for a sale without a reliable date", async () => {
    mocks.loadSitemapSales.mockResolvedValue([
      { id: "a", lastModified: null },
      { id: "b", lastModified: "2026-10-20T09:30:00.000Z" },
    ]);
    const entries = await salesSitemap({ id: Promise.resolve("0") });
    expect(entries[0]).toEqual({ url: "https://immojudis.com/sales/a" });
    expect(entries[0]).not.toHaveProperty("lastModified");
    expect(entries[1]).toEqual({
      url: "https://immojudis.com/sales/b",
      lastModified: "2026-10-20T09:30:00.000Z",
    });
  });

  it("starts file 1 where file 0 stops, and stays under 5 000 URLs per file", async () => {
    mocks.loadSitemapSales.mockResolvedValue(
      Array.from({ length: SITEMAP_URL_LIMIT }, (_, index) => ({
        id: `s-${index}`,
        lastModified: null,
      })),
    );
    const entries = await salesSitemap({ id: Promise.resolve("1") });
    expect(mocks.loadSitemapSales).toHaveBeenCalledWith(SITEMAP_URL_LIMIT, 2 * SITEMAP_URL_LIMIT);
    expect(entries.length).toBeLessThanOrEqual(SITEMAP_URL_LIMIT);
  });

  it("answers an error instead of a reduced file when the database cannot be read", async () => {
    mocks.loadSitemapSales.mockRejectedValue(new Error("down"));
    await expect(salesSitemap({ id: Promise.resolve("0") })).rejects.toThrow("down");
  });

  it("ignores an identifier that is not a file number", async () => {
    expect(await salesSitemap({ id: Promise.resolve("abc") })).toEqual([]);
    expect(await salesSitemap({ id: Promise.resolve("-1") })).toEqual([]);
    expect(mocks.loadSitemapSales).not.toHaveBeenCalled();
  });
});

describe("/tribunaux/sitemap.xml (temporaire)", () => {
  it("liste d'anciennes adresses qui redirigent, jamais une adresse lisible", () => {
    process.env.SITE_URL = "https://immojudis.com";
    const entries = formerTribunalSitemap();
    const slugs = entries.map((entry) => entry.url.replace("https://immojudis.com/tribunaux/", ""));
    expect(slugs).toHaveLength(40);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of slugs) expect(slug).toMatch(/^(?:justice-tj-1-\d+|[a-z]+)$/);
    expect(new Set(entries.map((entry) => entry.lastModified))).toEqual(new Set(["2026-11-01"]));
    delete process.env.SITE_URL;
  });
});

describe("robots.txt", () => {
  beforeEach(() => {
    process.env.SITE_URL = "https://immojudis.com";
    // The indexing switch is closed by default: these tests describe the open site.
    vi.stubEnv("SEO_INDEXING_ENABLED", "true");
    mocks.loadSitemapSaleTotal.mockReset();
  });
  afterEach(() => {
    delete process.env.SITE_URL;
    vi.unstubAllEnvs();
  });

  it("is served as text that crawlers may keep for an hour", async () => {
    mocks.loadSitemapSaleTotal.mockResolvedValue(2276);
    const response = await robotsRoute();
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=3600, s-maxage=300, stale-while-revalidate=3600",
    );
    expect(await response.text()).toBe(
      [
        "User-Agent: *",
        "Allow: /",
        "Disallow: /admin/",
        "Disallow: /api/",
        "Disallow: /publish",
        "Disallow: /reports/shared/",
        "Disallow: /sales?*comparer=",
        "Disallow: /avocats?*saleId=",
        "Disallow: /contact?*vente=",
        "",
        "Sitemap: https://immojudis.com/sitemap.xml",
        "Sitemap: https://immojudis.com/ressources/sitemap.xml",
        "Sitemap: https://immojudis.com/tribunaux/sitemap.xml",
        "Sitemap: https://immojudis.com/sales/sitemap/0.xml",
        "",
      ].join("\n"),
    );
  });

  it("writes a closed deployment as a single Disallow, without a sitemap", () => {
    expect(robotsTxt({ rules: { userAgent: "*", disallow: "/" } })).toBe(
      "User-Agent: *\nDisallow: /\n",
    );
  });

  it("lists the pages, the articles and one sales file per block of 5 000 sales", async () => {
    mocks.loadSitemapSaleTotal.mockResolvedValue(2276);
    expect((await robots()).sitemap).toEqual([
      "https://immojudis.com/sitemap.xml",
      "https://immojudis.com/ressources/sitemap.xml",
      "https://immojudis.com/tribunaux/sitemap.xml",
      "https://immojudis.com/sales/sitemap/0.xml",
    ]);

    mocks.loadSitemapSaleTotal.mockResolvedValue(SITEMAP_URL_LIMIT * 2 + 1);
    expect((await robots()).sitemap).toEqual([
      "https://immojudis.com/sitemap.xml",
      "https://immojudis.com/ressources/sitemap.xml",
      "https://immojudis.com/tribunaux/sitemap.xml",
      "https://immojudis.com/sales/sitemap/0.xml",
      "https://immojudis.com/sales/sitemap/1.xml",
      "https://immojudis.com/sales/sitemap/2.xml",
    ]);
  });

  it("lists exactly the sales files that the sales sitemap generates", async () => {
    mocks.loadSitemapSaleTotal.mockResolvedValue(12_345);
    const listed = ((await robots()).sitemap as string[]).filter((url) =>
      url.includes("/sales/sitemap/"),
    );
    const generated = (await generateSalesSitemaps()).map(
      ({ id }) => `https://immojudis.com/sales/sitemap/${id}.xml`,
    );
    expect(listed).toEqual(generated);
  });

  it("keeps working when the database is unreachable: the sales files are just not listed", async () => {
    mocks.loadSitemapSaleTotal.mockRejectedValue(new Error("down"));
    expect((await robots()).sitemap).toEqual([
      "https://immojudis.com/sitemap.xml",
      "https://immojudis.com/ressources/sitemap.xml",
      "https://immojudis.com/tribunaux/sitemap.xml",
    ]);
  });

  it("drops the obsolete host directive and lets /login be crawled (its noindex must be seen)", async () => {
    mocks.loadSitemapSaleTotal.mockResolvedValue(10);
    const result = await robots();
    expect(robotsTxt(result)).not.toMatch(/^Host:/im);
    const rules = result.rules;
    expect(rules.disallow).toEqual(
      expect.arrayContaining(["/admin/", "/api/", "/publish", "/reports/shared/"]),
    );
    expect(rules.disallow).not.toContain("/login");
  });

  describe("variantes d'une page ouvertes depuis une vente", () => {
    /** Vrai quand une règle `Disallow` couvre l'adresse : `*` vaut n'importe quelle suite. */
    const blocked = async (address: string) =>
      [(await robots()).rules.disallow].flat().some((rule) => {
        const pattern = rule
          .split("*")
          .map((part) => part.replace(/[.?+^$()[\]{}|\\]/g, "\\$&"))
          .join(".*");
        return new RegExp(`^${pattern}`).test(address);
      });
    const SALE_ID = "00000000-0000-4000-8000-000000000001";
    beforeEach(() => {
      mocks.loadSitemapSaleTotal.mockResolvedValue(10);
    });

    it.each([
      salesCompareHref("/sales", SALE_ID),
      salesCompareHref("/sales?city=Lyon&page=2", SALE_ID),
      contactReportPath(SALE_ID),
      lawyerReportPath(SALE_ID),
      `/avocats?saleId=${SALE_ID}`,
      `/avocats?bar=Lyon&saleId=${SALE_ID}`,
    ])("ferme %s", async (address) => {
      expect(await blocked(address)).toBe(true);
    });

    it.each([
      "/sales",
      "/sales?page=2",
      "/sales?department=74",
      `/sales/${SALE_ID}`,
      "/avocats",
      "/avocats?bar=Lyon",
      "/contact",
      "/contact?sujet=erreur",
      "/login?mode=investor",
    ])("laisse ouverte %s", async (address) => {
      expect(await blocked(address)).toBe(false);
    });
  });

  it.each(["preview", "development"])(
    "blocks every crawler, without sitemap, on a Vercel %s deployment",
    async (vercelEnv) => {
      vi.stubEnv("VERCEL_ENV", vercelEnv);
      try {
        expect(await robots()).toEqual({ rules: { userAgent: "*", disallow: "/" } });
        expect(mocks.loadSitemapSaleTotal).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.each(["", "false", "TRUE", "1", "yes"])(
    "advertises no sitemap and keeps the pages crawlable while SEO_INDEXING_ENABLED is %j",
    async (value) => {
      vi.stubEnv("SEO_INDEXING_ENABLED", value);
      vi.stubEnv("VERCEL_ENV", "production");
      mocks.loadSitemapSaleTotal.mockResolvedValue(10);
      const result = await robots();
      expect(result.sitemap).toBeUndefined();
      expect(mocks.loadSitemapSaleTotal).not.toHaveBeenCalled();
      const rules = Array.isArray(result.rules) ? result.rules[0] : result.rules;
      // `allow` stays: a crawler blocked by `Disallow: /` would never read the noindex header.
      expect(rules.allow).toBe("/");
      expect(rules.disallow).not.toContain("/");
    },
  );

  it("is closed by default: no sitemap when SEO_INDEXING_ENABLED is absent", async () => {
    vi.unstubAllEnvs();
    delete process.env.SEO_INDEXING_ENABLED;
    vi.stubEnv("VERCEL_ENV", "production");
    expect((await robots()).sitemap).toBeUndefined();
  });

  it("stays closed on a Vercel preview even when the switch is open", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(await robots()).toEqual({ rules: { userAgent: "*", disallow: "/" } });
  });

  it("stays open on the Vercel production deployment", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    try {
      mocks.loadSitemapSaleTotal.mockResolvedValue(10);
      const result = await robots();
      expect(Array.isArray(result.rules) ? result.rules[0].allow : result.rules.allow).toBe("/");
      expect(result.sitemap).toEqual([
        "https://immojudis.com/sitemap.xml",
        "https://immojudis.com/ressources/sitemap.xml",
        "https://immojudis.com/tribunaux/sitemap.xml",
        "https://immojudis.com/sales/sitemap/0.xml",
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
