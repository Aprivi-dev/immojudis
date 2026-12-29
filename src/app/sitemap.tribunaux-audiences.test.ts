import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aggregateDepartments } from "@/lib/department-pages";
import { mapHearingRows, type UpcomingHearingRow } from "@/lib/upcoming-hearings";

const mocks = vi.hoisted(() => ({
  loadSitemapSales: vi.fn(),
  loadTribunalActivity: vi.fn(),
  loadDepartments: vi.fn(),
  loadHearings: vi.fn(),
  loadDirectory: vi.fn(),
  loadTribunalSales: vi.fn(),
  production: vi.fn(),
  loadListingPageDates: vi.fn(),
}));

vi.mock("@/lib/listing-page-dates.server", async () => ({
  ...(await vi.importActual<typeof import("@/lib/listing-page-dates.server")>(
    "@/lib/listing-page-dates.server",
  )),
  loadListingPageDates: mocks.loadListingPageDates,
}));

vi.mock("@/lib/runtime-phase", () => ({ isProductionRuntime: mocks.production }));

vi.mock("@/lib/tribunal-pages.server", () => ({
  tryLoadTribunalSales: mocks.loadTribunalSales,
}));

vi.mock("@/lib/department-pages.server", () => ({
  tryLoadDepartmentCatalogue: mocks.loadDepartments,
}));
vi.mock("@/lib/public-tribunal-activity.server", () => ({
  loadPublicTribunalActivity: mocks.loadTribunalActivity,
}));
vi.mock("@/lib/public-tribunal-directory.server", () => ({
  tryLoadPublicTribunalDirectory: mocks.loadDirectory,
}));
// Pages par type de bien ou de vente : testées dans `sitemap.sale-landing.test.ts`.
vi.mock("@/lib/sale-landing-pages.server", () => ({
  loadIndexableSaleLandingPaths: async () => [],
}));
vi.mock("@/lib/upcoming-hearings.server", () => ({
  tryLoadUpcomingHearings: mocks.loadHearings,
}));
vi.mock("@/lib/public-sitemap.server", async () => {
  const actual = await vi.importActual<typeof import("@/lib/public-sitemap.server")>(
    "@/lib/public-sitemap.server",
  );
  return { ...actual, loadSitemapSales: mocks.loadSitemapSales };
});

import { listingPageDates } from "@/lib/listing-page-dates.server";
import sitemap from "./sitemap";

function court(searchName: string, upcomingCount: number, code = searchName.toLowerCase()) {
  return {
    code,
    name: searchName.replace(/^TJ /, ""),
    searchName,
    city: null,
    department: "93",
    upcomingCount,
    nextSaleDate: null,
    medianStartingPriceEur: null,
    houseCount: 0,
    apartmentCount: 0,
    otherCount: 0,
  };
}

/** Liste lue par la page d'un tribunal : `received` lignes, dont `listed` après les doublons. */
function tribunalSales(received: number, listed = received) {
  return {
    status: "ok",
    received,
    sales: Array.from({ length: listed }, (_, index) => ({ id: `sale-${index}` })),
  };
}

/** Des audiences à des dates proches de l'instant réel : la fenêtre est celle d'aujourd'hui. */
function soon(count: number) {
  const rows: UpcomingHearingRow[] = Array.from({ length: count }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    sale_date: new Date(Date.now() + 3 * 86_400_000 + index * 3_600_000).toISOString(),
    date_only: false,
    property_type: "house",
    city: "Bobigny",
    department: "93",
    tribunal_code: "bobigny",
    tribunal_name: "TJ Bobigny",
    tribunal_city: "Bobigny",
    starting_price_eur: 50_000 + index,
    total_count: count,
  }));
  return { status: "ok", hearings: mapHearingRows(rows), totalCount: count };
}

async function urls() {
  return (await sitemap()).map((entry) => entry.url);
}

describe("sitemap.xml : pages des tribunaux et des audiences", () => {
  beforeEach(() => {
    vi.stubEnv("SITE_URL", "https://immojudis.com");
    mocks.production.mockReturnValue(false);
    mocks.loadSitemapSales.mockResolvedValue([]);
    mocks.loadDepartments.mockResolvedValue({ status: "error" });
    mocks.loadTribunalActivity.mockResolvedValue({
      status: "ok",
      items: [
        court("TJ Bobigny", 107, "justice_tj_1_93"),
        court("TJ Nantes", 3, "justice_tj_1_114"),
        court("TJ Brest", 1, "justice_tj_1_29"),
        court("TJ Foix", 0, "justice_tj_1_09"),
      ],
    });
    mocks.loadDirectory.mockResolvedValue({ status: "error" });
    mocks.loadHearings.mockResolvedValue(soon(3));
    mocks.loadListingPageDates.mockResolvedValue(listingPageDates([]));
    // Par défaut, aucune vente en double : la page compte comme l'activité.
    mocks.loadTribunalSales.mockReset().mockImplementation(async () => tribunalSales(0));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("liste les tribunaux dès une vente à venir", async () => {
    const list = await urls();
    expect(list).toContain("https://immojudis.com/tribunaux/tribunal-judiciaire-bobigny");
    expect(list).toContain("https://immojudis.com/tribunaux/tribunal-judiciaire-nantes");
    expect(list).toContain("https://immojudis.com/tribunaux/tribunal-judiciaire-brest");
    expect(list).not.toContain("https://immojudis.com/tribunaux/tribunal-judiciaire-foix");
  });

  it("liste un tribunal sans vente dès trois ventes proches, sans lecture par tribunal", async () => {
    const foix = "https://immojudis.com/tribunaux/tribunal-judiciaire-foix";
    const nearby = (count: number) => ({
      status: "ok",
      catalogue: aggregateDepartments(
        Array.from({ length: count }, (_, index) => ({
          id: `n${index}`,
          department: index % 2 ? "31" : "09",
          city: "Pamiers",
          propertyType: "house",
          saleDate: new Date(Date.now() + (index + 2) * 86_400_000).toISOString(),
          startingPriceEur: 50_000,
          surfaceM2: null,
          venueType: "tribunal" as const,
          status: "scheduled" as const,
        })),
      ),
    });
    // Le tribunal n'est connu que du référentiel : l'activité publique ne liste que ceux à ventes.
    mocks.loadTribunalActivity.mockResolvedValue({ status: "ok", items: [] });
    mocks.loadDirectory.mockResolvedValue({
      status: "ok",
      items: [
        { code: "justice_tj_1_09", name: "Foix", searchName: "TJ Foix", department: "09" },
        { code: "justice_tj_1_59", name: "Lille", searchName: "TJ Lille", department: "59" },
      ],
    });
    mocks.loadDepartments.mockResolvedValue(nearby(3));
    const list = await urls();
    expect(list).toContain(foix);
    expect(list).not.toContain("https://immojudis.com/tribunaux/tribunal-judiciaire-lille");
    expect(mocks.loadTribunalSales).not.toHaveBeenCalled();

    mocks.loadDepartments.mockResolvedValue(nearby(2));
    expect(await urls()).not.toContain(foix);
  });

  it.each(["loadTribunalActivity", "loadDirectory", "loadDepartments"] as const)(
    "lève en production quand %s échoue, au lieu de rendre une liste amputée",
    async (reading) => {
      mocks.production.mockReturnValue(true);
      mocks.loadDepartments.mockResolvedValue({
        status: "ok",
        catalogue: aggregateDepartments([]),
      });
      mocks.loadDirectory.mockResolvedValue({ status: "ok", items: [] });
      expect(await urls()).toContain("https://immojudis.com/tribunaux/tribunal-judiciaire-bobigny");
      mocks[reading].mockResolvedValue({ status: "error" });
      await expect(sitemap()).rejects.toThrow("Lecture incomplète");
    },
  );

  it("en production, des audiences illisibles ne retirent que leur page", async () => {
    mocks.production.mockReturnValue(true);
    mocks.loadDepartments.mockResolvedValue({ status: "ok", catalogue: aggregateDepartments([]) });
    mocks.loadDirectory.mockResolvedValue({ status: "ok", items: [] });
    const audiences = "https://immojudis.com/audiences-a-venir";
    expect(await urls()).toContain(audiences);
    mocks.loadHearings.mockResolvedValue({ status: "error" });
    const list = await urls();
    expect(list).toContain("https://immojudis.com/tribunaux/tribunal-judiciaire-bobigny");
    expect(list).not.toContain(audiences);
  });

  it("garde un tribunal dont une vente est publiée par deux sources, sans relire ses ventes", async () => {
    // Nantes : trois lignes, dont deux fois la même vente. Sa page en compte deux : elle reste
    // indexable, le sitemap n'a donc pas à relire la liste pour écarter les doublons.
    mocks.loadTribunalSales.mockImplementation(async (code: string) =>
      code === "justice_tj_1_114" ? tribunalSales(3, 2) : tribunalSales(0),
    );
    expect(await urls()).toContain("https://immojudis.com/tribunaux/tribunal-judiciaire-nantes");
    expect(mocks.loadTribunalSales).not.toHaveBeenCalled();
  });

  it("garde un tribunal dont la liste n'a pu être lue, comme le fait sa page", async () => {
    mocks.loadTribunalSales.mockResolvedValue({ status: "error" });
    expect(await urls()).toContain("https://immojudis.com/tribunaux/tribunal-judiciaire-nantes");
  });

  it("n'a qu'une adresse par tribunal : l'adresse lisible, jamais celle par code", async () => {
    const list = (await urls()).filter((url) => url.includes("/tribunaux/"));
    expect(list).toEqual([
      "https://immojudis.com/tribunaux/tribunal-judiciaire-bobigny",
      "https://immojudis.com/tribunaux/tribunal-judiciaire-nantes",
      "https://immojudis.com/tribunaux/tribunal-judiciaire-brest",
    ]);
    expect(list.some((url) => url.includes("justice-tj"))).toBe(false);
  });

  it("n'écrit pas l'adresse lisible d'un nom que deux tribunaux se partagent", async () => {
    mocks.loadTribunalActivity.mockResolvedValue({
      status: "ok",
      items: [
        court("TJ Saint-Pierre", 5, "justice_tj_1_97"),
        court("TJ Nantes", 3, "justice_tj_1_114"),
      ],
    });
    // Le second « Saint-Pierre » n'a aucune vente à venir : seul le référentiel le connaît.
    mocks.loadDirectory.mockResolvedValue({
      status: "ok",
      items: [
        { code: "justice_tj_1_97", name: "Saint-Pierre", searchName: "TJ Saint-Pierre" },
        { code: "justice_tj_1_50", name: "Saint-Pierre", searchName: "TJ Saint-Pierre" },
      ],
    });
    const list = (await urls()).filter((url) => url.includes("/tribunaux/"));
    expect(list).toEqual([
      "https://immojudis.com/tribunaux/justice-tj-1-97",
      "https://immojudis.com/tribunaux/tribunal-judiciaire-nantes",
    ]);
  });

  it("liste la page des audiences à partir de trois audiences", async () => {
    expect(await urls()).toContain("https://immojudis.com/audiences-a-venir");

    mocks.loadHearings.mockResolvedValue(soon(2));
    expect(await urls()).not.toContain("https://immojudis.com/audiences-a-venir");

    mocks.loadHearings.mockResolvedValue(soon(0));
    expect(await urls()).not.toContain("https://immojudis.com/audiences-a-venir");
  });

  it("ne compte pas deux fois la même vente publiée par deux sources", async () => {
    const duplicated = soon(3);
    // Les trois lignes sont la même vente : le même groupe d'adresses sources. Le prix, le jour et le
    // tribunal ne suffisent pas à fusionner (voir le test suivant).
    duplicated.hearings = duplicated.hearings.map((hearing) => ({
      ...hearing,
      sourceGroup: "00000000-0000-4000-8000-000000000001",
    }));
    mocks.loadHearings.mockResolvedValue(duplicated);
    expect(await urls()).not.toContain("https://immojudis.com/audiences-a-venir");
  });

  it("compte deux lots distincts du même tribunal, du même jour et au même prix", async () => {
    const lots = soon(3);
    lots.hearings = lots.hearings.map((hearing) => ({
      ...hearing,
      startingPriceEur: 50_000,
      sourceGroup: null,
    }));
    mocks.loadHearings.mockResolvedValue(lots);
    expect(await urls()).toContain("https://immojudis.com/audiences-a-venir");
  });

  it("date ces pages du dernier changement de leur liste", async () => {
    mocks.loadListingPageDates.mockResolvedValue(
      listingPageDates([
        { kind: "tribunal", key: "justice_tj_1_93", changed_at: "2026-12-20T09:00:00Z" },
        { kind: "hearings", key: "", changed_at: "2026-12-26T09:00:00Z" },
      ]),
    );
    const dates = new Map((await sitemap()).map((entry) => [entry.url, entry.lastModified]));
    const date = (path: string) => dates.get(`https://immojudis.com${path}`);
    expect(date("/tribunaux/tribunal-judiciaire-bobigny")).toBe("2026-12-20T09:00:00Z");
    expect(date("/tribunaux/tribunal-judiciaire-nantes")).toBeUndefined();
    expect(date("/audiences-a-venir")).toBe("2026-12-26T09:00:00Z");
  });

  it("ne donne aucune date à une page dont le dernier changement n'est pas connu", async () => {
    const entries = await sitemap();
    for (const path of ["/tribunaux/tribunal-judiciaire-bobigny", "/audiences-a-venir"]) {
      const entry = entries.find((item) => item.url === `https://immojudis.com${path}`);
      expect(entry, path).toBeDefined();
      expect(entry).not.toHaveProperty("lastModified");
    }
  });

  it("reste disponible quand la lecture des tribunaux ou des audiences échoue", async () => {
    mocks.loadTribunalActivity.mockResolvedValue({ status: "error" });
    mocks.loadHearings.mockResolvedValue({ status: "error" });
    const list = await urls();
    expect(list).toContain("https://immojudis.com");
    expect(list.some((url) => url.includes("/tribunaux/"))).toBe(false);
    expect(list).not.toContain("https://immojudis.com/audiences-a-venir");

    // Même une lecture qui lèverait (ce qu'elle ne fait pas) ne fait pas échouer le sitemap.
    mocks.loadTribunalActivity.mockResolvedValue({ status: "ok", items: [court("TJ Bobigny", 5)] });
    mocks.loadHearings.mockRejectedValue(new Error("boom"));
    const afterThrow = await urls();
    expect(afterThrow).toContain("https://immojudis.com");
    expect(afterThrow).not.toContain("https://immojudis.com/audiences-a-venir");
  });

  it("garde la page /tribunaux elle-même et n'écrit aucune adresse en double", async () => {
    const list = await urls();
    expect(list).toContain("https://immojudis.com/tribunaux");
    expect(new Set(list).size).toBe(list.length);
  });
});
